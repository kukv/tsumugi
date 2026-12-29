// サンドボックスの中の git の署名を、外で付けて返す受け手。
// エージェントが書けるのは要求の置き場(req)だけ。返事(res)・取り次ぎ(relay)・無視の一覧(ignore)は書けない。
// だれの要求かは置き場で決める。署名するのは git のコミットとタグだけで、鍵とプログラムは利用者の設定から取る。
import { constants, mkdirSync, rmSync } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { errorText } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import { excludesText, replaceFile } from "../git/excludes";
import { configEnv, expandHome, Settings } from "../git/hostplace";
import { literalKey } from "../git/signature";
import * as proc from "../proc/proc";
import { errorName, withTimeout } from "../proc/proc";
import { relayLimit, relayScript } from "./relay";

// 要求の置き場を見る間隔。fs.watch は取りこぼすことがあるので使わない。
const interval = 100;
// 返事を消すまでの間。取り次ぎは 50ms ごとに見る。
const answerLife = 5000;
const maxSize = 1 << 20;
// 見出しの 1 行の長さの上限。
const maxLine = 4096;

const hex = "(?:[0-9a-f]{40}|[0-9a-f]{64})";
const tree = new RegExp(`^tree ${hex}$`);
const parent = new RegExp(`^parent ${hex}$`);
const object = new RegExp(`^object ${hex}$`);

// signable は、署名してよい git のコミットかタグの形か。長い行で時間を使わせないよう、行に切ってから、行ごとに見る。
function signable(text: string): boolean {
  let at = 0;
  // 次の見出しの行。無いか、長すぎれば undefined
  const next = (): string | undefined => {
    const end = text.indexOf("\n", at);
    if (end < 0 || end - at > maxLine) return undefined;
    const l = text.slice(at, end);
    at = end + 1;
    return l;
  };
  let l = next() ?? "";
  if (tree.test(l)) {
    do l = next() ?? "";
    while (parent.test(l));
    return by("author", l) && by("committer", next() ?? "");
  }
  return (
    object.test(l) &&
    /^type (?:commit|tree|blob|tag)$/.test(next() ?? "") &&
    /^tag ./.test(next() ?? "") &&
    by("tagger", next() ?? "")
  );
}

// by は「<name> 名前 <メール> 秒 時差」の行か。
function by(name: string, l: string): boolean {
  return l.startsWith(`${name} `) && l.includes(" <") && /> \d{1,20} [+-]\d{4}$/.test(l);
}

// SettingsOf は、id の持ち場で効く利用者の git の設定を読む。cwd は中の git の作業の場所で、持ち場がいくつもあるときに選ぶのに使う
// (エージェントが書いた値なので、持ち場の外を指していたら使わない)。
export type SettingsOf = (id: string, cwd: string, signal?: AbortSignal) => Promise<Settings>;

// Ready は、エージェントを起動するときに渡すもの。env は claude の環境変数、requests は中から書けるようにする置き場。
export type Ready = { readonly env: readonly string[]; readonly requests: fspath.Abs };

export class Signing {
  private readonly dir: fspath.Abs;
  private readonly settingsOf: SettingsOf;
  private readonly limit: number;
  private readonly boxes = new Map<string, fspath.Abs>();
  private readonly closing = new AbortController();
  private running: Promise<void> | undefined;

  // dir は tsumugi の置き場(エージェントは書けない)。前に動いたときの要求と返事は、ここで全部消す。
  // limit は署名のプログラムを待つ上限(ミリ秒)。
  constructor(dir: fspath.Abs, settingsOf: SettingsOf, limit = relayLimit * 1000) {
    this.dir = dir;
    this.settingsOf = settingsOf;
    this.limit = limit;
    rmSync(dir.toString(), { recursive: true, force: true });
    mkdirSync(dir.toString(), { recursive: true, mode: 0o700 });
  }

  // prepare は id の置き場を用意し、要求を見始める。範囲を送り直すたびにも呼ばれるので、何度呼んでもよい。
  // 無視の一覧のために利用者の設定を読めなくても、起動は止めない(身代わりの名前だけにする)。
  async prepare(id: string, signal?: AbortSignal): Promise<Ready> {
    const box = this.dir.join(id);
    const at = (name: string) => box.join(name).toString();
    await mkdir(at("req"), { recursive: true, mode: 0o700 });
    await mkdir(at("res"), { recursive: true, mode: 0o700 });
    let settings = new Settings([]);
    try {
      settings = await this.settingsOf(id, "", signal);
    } catch (e) {
      signal?.throwIfAborted();
      console.warn("利用者の git の設定を読めません", { agent: id, err: errorText(e) });
    }
    await replaceFile(at("ignore"), await excludesText(settings), 0o600);
    await replaceFile(at("relay"), relayScript(box.toString()), 0o700);
    this.boxes.set(id, box);
    this.running ??= this.watch();
    const env = configEnv(
      [
        ["gpg.ssh.program", at("relay")],
        ["core.excludesFile", at("ignore")],
      ],
      process.env,
    );
    return { env: Object.entries(env).map(([k, v]) => `${k}=${v}`), requests: fspath.newAbs(at("req")) };
  }

  // close は見るのをやめ、流している署名のプログラムを止める。reject しない。
  async close(): Promise<void> {
    this.closing.abort(new Error("tsumugi を終えます"));
    await this.running;
  }

  // watch は要求を 1 つずつ片づける。承認の画面をいくつも出さないよう、並べて署名しない。
  // 1 つの置き場にたくさん置かれても、ほかの置き場を待たせないよう、置き場ごとに 1 つずつ順に回す。
  private async watch(): Promise<void> {
    while (!this.closing.signal.aborted) {
      let more = false;
      for (const [id, box] of this.boxes) {
        try {
          more = (await this.scan(id, box)) || more;
        } catch (e) {
          if (!this.closing.signal.aborted) console.error("署名の要求を見られません", { agent: id, err: errorText(e) });
        }
      }
      if (!more) await Bun.sleep(interval);
    }
  }

  // scan は box の要求を 1 つ片づける。片づけるものがあれば true。
  private async scan(id: string, box: fspath.Abs): Promise<boolean> {
    for (const name of await readdir(box.join("req").toString())) {
      const m = /^([A-Za-z0-9]{10})\.req$/.exec(name);
      if (m?.[1] === undefined || this.closing.signal.aborted) continue;
      const file = box.join("req", name).toString();
      let ext = "sig";
      let text: string;
      try {
        const body = await readRequest(file);
        // 待っているあいだに git が止まった
        if (body === undefined) continue;
        text = await this.sign(id, body);
      } catch (e) {
        ext = "err";
        text = `tsumugi: 署名できません: ${errorText(e)}\n`;
        // 理由は鍵の名前や利用者のパスを含みうるので、ログに残さず、中の git にだけ返す
        console.warn("署名できません", { agent: id });
      }
      await rm(file, { recursive: true, force: true });
      const out = box.join("res", `${m[1]}.${ext}`).toString();
      const tmp = box.join(`${m[1]}.${ext}`).toString();
      await writeFile(tmp, text);
      await rename(tmp, out);
      setTimeout(() => {
        rm(out, { force: true }).catch((e) => console.warn("署名の返事を消せません", { err: errorText(e) }));
      }, answerLife).unref();
      return true;
    }
    return false;
  }

  private async sign(id: string, body: Buffer): Promise<string> {
    const nl = body.indexOf(0x0a);
    const payload = body.subarray(nl + 1);
    const text = payload.toString("latin1");
    if (nl < 0 || !signable(text)) throw new Error("git のコミットでもタグでもありません");
    const s = await this.settingsOf(id, body.subarray(0, nl).toString("utf8"), this.closing.signal);
    if (s.get("gpg.format") !== "ssh") throw new Error("ssh のほかの署名（gpg.format）には対応していません");
    const key = s.get("user.signingkey") ?? "";
    if (key === "") throw new Error("署名の鍵（user.signingkey）が設定されていません");
    // git と同じく、鍵そのものが書いてあればファイルに移して -U を付ける
    const literal = literalKey(key);
    const work = this.dir.join(`work-${crypto.randomUUID()}`);
    await mkdir(work.toString(), { mode: 0o700 });
    try {
      const file = work.join("payload").toString();
      await writeFile(file, payload);
      const keyFile = literal === undefined ? expandHome(key) : work.join("key.pub").toString();
      if (literal !== undefined) await writeFile(keyFile, `${literal}\n`, { mode: 0o600 });
      const args = ["-Y", "sign", "-n", "git", "-f", keyFile, ...(literal === undefined ? [] : ["-U"]), file];
      const r = await this.run(expandHome(s.get("gpg.ssh.program") ?? "ssh-keygen"), args, work.toString());
      if (r.code !== 0) throw new Error(r.stderr.trimEnd() || `署名のプログラムが ${r.code} で終わりました`);
      return await readFile(`${file}.sig`, "utf8");
    } finally {
      await rm(work.toString(), { recursive: true, force: true });
    }
  }

  private async run(program: string, args: readonly string[], cwd: string): Promise<proc.RunResult> {
    try {
      return await proc.run(program, args, { cwd, signal: withTimeout(this.closing.signal, this.limit) });
    } catch (e) {
      if (errorName(e) === "TimeoutError") throw new Error("承認を待つ上限を過ぎました", { cause: e });
      throw e;
    }
  }
}

// readRequest は要求の中身を読む。もう無ければ undefined。リンク・FIFO・大きすぎるものは断る。
async function readRequest(file: string): Promise<Buffer | undefined> {
  let h;
  try {
    h = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("要求が普通のファイルではありません", { cause: e });
  }
  try {
    const st = await h.stat();
    if (!st.isFile()) throw new Error("要求が普通のファイルではありません");
    if (st.size > maxSize) throw new Error("要求が大きすぎます");
    const buf = Buffer.alloc(st.size);
    let n = 0;
    while (n < buf.length) {
      const { bytesRead } = await h.read(buf, n, buf.length - n, n);
      if (bytesRead === 0) break;
      n += bytesRead;
    }
    return buf.subarray(0, n);
  } finally {
    await h.close();
  }
}
