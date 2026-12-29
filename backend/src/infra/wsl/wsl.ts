// wsl.exe で WSL のディストリビューションを調べ、その中の画面なしの tsumugi を起動して標準入出力でつなぐ。
import type { Channel, Dialer } from "../../app/remote/channel";
import { errorText } from "../../domain/errors";
import { trimSpace } from "../../domain/strings";
import { exitStatus, type GroupProcess, run, spawnGroup, withTimeout } from "../proc/proc";
import { StreamChannel } from "../stdio/stdio";

const wslBin = "wsl.exe";
// wsl.exe の自分の文を UTF-8 で書かせる環境変数。古い版は見ずに UTF-16LE で書く。
const utf8Env = { WSL_UTF8: "1" };

// 一覧を待つ上限。WSL が入っていないと、wsl.exe はインストールするかを聞いて待つ。
const listTimeout = 10_000;
// 起動した tsumugi の準備の合図を待つ上限。止まっているディストリビューションは、起動に時間が掛かる。
const readyTimeout = 60_000;
// 閉じたあと、エージェントを止めて自分から終わるのを待つ上限。
// WSL の中の片づけの上限(10 秒)より長くし、片づけの途中で切らない。
const stopTimeout = 12_000;
// エラーに添える出力の末尾の大きさ。
const stderrTail = 8 << 10;

// decodeWsl は wsl.exe の出力を文字列にする。UTF-16LE なら、ASCII の文字に 0 のバイトが混じるので見分けられる。
export function decodeWsl(b: Buffer): string {
  const text = b.includes(0) ? b.toString("utf16le") : b.toString("utf8");
  return text.replace(/^\uFEFF/, "");
}

// parseDistros は `wsl.exe --list --verbose` の出力から、使えるディストリビューションの名前を取り出す。
// 見出しと状態は表示の言語で変わるので、行の最後の版の番号で見分ける。WSL 1 と、Docker Desktop が自分で使うものは除く。
export function parseDistros(out: string): string[] {
  return out.split("\n").flatMap((line) => {
    const m = /^\*?\s*(\S+)\s.*?(\d+)\s*$/.exec(trimSpace(line));
    const name = m?.[1] ?? "";
    return m?.[2] === "2" && !/^docker-desktop(?:-data)?$/i.test(name) ? [name] : [];
  });
}

// listDistros は使えるディストリビューションの名前を返す。Windows でないとき、WSL が無いとき、1 つも無いときは空。
// 呼び出し元の取り消しは signal.reason で投げる。
export async function listDistros(signal?: AbortSignal, runFn: typeof run = run): Promise<string[]> {
  // WSL の中からも wsl.exe を起動できるので、見つかるかでは見分けない
  if (process.platform !== "win32" && runFn === run) return [];
  try {
    const r = await runFn(wslBin, ["--list", "--verbose"], {
      env: utf8Env,
      signal: withTimeout(signal, listTimeout),
      decode: decodeWsl,
    });
    if (r.code === 0) return parseDistros(r.stdout);
    // 1 つも無いときも 0 でない終了コードになる
    console.warn("WSL のディストリビューションを調べられません", {
      err: exitStatus(r.code),
      out: trimSpace(r.stdout + r.stderr),
    });
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    console.warn("WSL のディストリビューションを調べられません", { err: errorText(e) });
  }
  return [];
}

// headlessCommand は、Windows のパスで渡した画面なしの実行ファイル exe を、ディストリビューションの中で起動するコマンドを返す。
// exe と secret(読ませない場所)は、中から見たパスに wslpath で直す。直せなければ起動しない。secret は最初の引数になる。
// wsl.exe が引数の " と \ を崩しうるので、" を使わず(IFS を空にして、空白で分けさせない)、パスの区切りは / で渡す。
export function headlessCommand(exe: string, secret: string, ...args: readonly string[]): string[] {
  const script = "IFS=; set -f; e=$(wslpath -a $1) && s=$(wslpath -a $2) && shift 2 && exec $e $s $@";
  return ["/bin/sh", "-c", script, "tsumugi", ...[exe, secret].map((p) => p.replaceAll("\\", "/")), ...args];
}

export type WslOptions = {
  readonly distro: string;
  // ディストリビューションの中で起動するコマンド(実行ファイルと引数)。シェルを通さない。
  readonly command: readonly string[];
  // テストで差し替えるもの。
  readonly spawn?: typeof spawnGroup;
  readonly readyTimeoutMs?: number;
  readonly stopTimeoutMs?: number;
};

// WslDialer は、呼ぶたびに画面なしの tsumugi を 1 つ起動してつなぐ。
// 通信路を閉じると標準入力が閉じ、相手は自分で片づけて終わる。待っても終わらなければ止める。
export class WslDialer implements Dialer {
  readonly #opts: WslOptions;
  readonly #running = new Set<Promise<void>>();

  constructor(opts: WslOptions) {
    this.#opts = opts;
  }

  // ended は、起動したものが全部終わるのを待つ。
  async ended(): Promise<void> {
    await Promise.all(this.#running);
  }

  // dial は相手の準備の合図まで待つ。合図の前に終わったか、待つ上限を過ぎたら、出力の末尾を添えて投げる。
  // 取り消しは、起動したものを止めて signal.reason で投げる。つながったあとの取り消しは何もしない。
  async dial(signal?: AbortSignal): Promise<Channel> {
    signal?.throwIfAborted();
    const {
      distro,
      command,
      spawn = spawnGroup,
      readyTimeoutMs = readyTimeout,
      stopTimeoutMs = stopTimeout,
    } = this.#opts;
    const failed = (why: string, cause?: unknown) =>
      new Error(`WSL（${distro}）の tsumugi を起動できません: ${why}`, { cause });
    let p: GroupProcess;
    try {
      p = spawn(wslBin, ["-d", distro, "--cd", "~", "--exec", ...command], { env: { ...process.env, ...utf8Env } });
    } catch (e) {
      throw failed(errorText(e), e);
    }
    const running = new Promise<void>((resolve) => {
      p.on("exit", () => resolve());
      p.on("error", () => resolve());
    });
    this.#running.add(running);
    void running.then(() => this.#running.delete(running));
    // 読まないと相手が書けずに止まるので、読み続けて末尾だけを残す
    let tail = Buffer.alloc(0);
    p.stderr.on("data", (b: Buffer) => {
      tail = Buffer.concat([tail, b]).subarray(-stderrTail);
    });

    let ch: StreamChannel | undefined;
    // 合図の前に終わったら理由を返す。合図が届いたら undefined
    const early = await new Promise<Error | undefined>((resolve) => {
      const output = () =>
        trimSpace([ch?.preamble() ?? Buffer.alloc(0), tail].map((b) => trimSpace(decodeWsl(b))).join("\n"));
      const deadline = withTimeout(signal, readyTimeoutMs);
      deadline.addEventListener(
        "abort",
        () => resolve(failed(`${readyTimeoutMs / 1000} 秒待っても準備ができません ${output()}`)),
        { once: true },
      );
      p.on("error", (e) => resolve(failed(e.message, e)));
      p.on("exit", (code) => resolve(failed(`${exitStatus(code ?? -1)} ${output()}`)));
      ch = new StreamChannel(p.stdout, p.stdin, { onReady: () => resolve(undefined) });
    });
    if (early !== undefined || ch === undefined) {
      p.kill("SIGKILL");
      if (signal?.aborted) throw signal.reason;
      throw early ?? failed("");
    }
    return supervise(ch, p, distro, stopTimeoutMs, () => trimSpace(decodeWsl(tail)));
  }
}

// supervise は、ch が閉じたら p が終わるのを待ち、終わらなければ止める通信路を返す。
function supervise(ch: StreamChannel, p: GroupProcess, distro: string, ms: number, tail: () => string): Channel {
  let closed = false;
  let notify: (() => void) | undefined;
  p.on("exit", (code) => {
    if (code !== 0) console.warn("WSL の tsumugi が異常終了しました", { distro, code, err: tail() });
  });
  ch.onClose(() => {
    closed = true;
    const timer = setTimeout(() => {
      console.warn("WSL の tsumugi が終わらないので止めます", { distro });
      p.kill("SIGKILL");
    }, ms);
    p.on("exit", () => clearTimeout(timer));
    if (p.exitCode !== null || p.signalCode !== null) clearTimeout(timer);
    notify?.();
  });
  return {
    send: (text) => ch.send(text),
    onMessage: (cb) => ch.onMessage(cb),
    onClose: (cb) => {
      if (closed) cb();
      else notify = cb;
    },
    close: () => ch.close(),
  };
}
