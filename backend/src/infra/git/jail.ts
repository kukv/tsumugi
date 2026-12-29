// 本体に書く git を、リンクを解いた実体のパスだけに書けるように包む。
// 防ぐのはリンク越しに外へ書くことだけなので、読み取り・通信・Unix ソケット・Mach は今までどおり許す。
// これで ssh・1Password・credential helper はそのまま通り、fetch も 1 本のまま包める。
// macOS=sandbox-exec、Linux=bubblewrap。掛けられない環境では、サンドボックスを使うワークスペースが
// あれば失敗にし、無ければ(と Windows では)包まずに流す(Jailer が決める)。
import { ConflictError } from "../../domain/errors";
import * as proc from "../proc/proc";
import { lookPath, withTimeout } from "../proc/proc";

// bubblewrap の入れ方。prepareLinuxSandbox と同じ案内。
const bwrapInstall =
  "ターミナルで `sudo apt-get install bubblewrap socat` を実行してから、やり直してください（Ubuntu と Debian の場合）。";
// probe(包めるかの試し)を待つ上限。
const probeTimeout = 5000;

// Jail は 1 回の git で開ける場所。
// writable は書ける実体のパス(リンクを解いたもの)。denied は writable の下でも書かせない実体のパス
// (本体の .git の、外で走る git に命令や指し先を読ませるエントリ)。読み取りと通信は縛らない。
export type Jail = {
  readonly writable: readonly string[];
  readonly denied: readonly string[];
};

// supported は、今の OS に包む道具が載っているかの下見(PATH に有るか)。実際に包めるかは Jailer が 1 回試して決める。
export function supported(): boolean {
  if (process.platform === "darwin") return found("sandbox-exec");
  if (process.platform === "linux") return found("bwrap");
  return false;
}

// wrap は cmd/args を包んで流すための、前に置くコマンドと引数を返す。
// 返った [file, ...prefix] のあとに cmd と args を続けて proc.run で流す。
export function wrap(jail: Jail): readonly string[] {
  if (process.platform === "darwin") return ["sandbox-exec", "-p", macProfile(jail)];
  if (process.platform === "linux") return ["bwrap", ...bwrapArgs(jail), "--"];
  throw new Error("この OS では包めません");
}

// Jailer は、包めるかを起動のあと 1 回だけ試して覚え、以後は毎回同じ判断で包む。
// 包めると決まった(true)ら覚える。包めない(code 付きで失敗)も覚える。例外や時間切れは覚えず、次に試し直す。
// 包めると分かったあとの失敗は、包まずにやり直さず、そのまま失敗として返す。
// 包めないとき、サンドボックスを使うワークスペースがあれば失敗にし、無ければ(と Windows では)ログに残して包まずに流す。
export class Jailer {
  private decided: Promise<boolean> | undefined;
  // probe が最後に失敗した理由(包めないときの失敗の文に出す)。
  private whyNot = "";

  // exec はコマンドを流す関数(テストで差し替える)。既定は proc.run。
  // jailRequired は、包めないときに失敗にすべきか(サンドボックスを使うワークスペースがあるか)。
  // 読めなければ true(fail closed)。包めないと分かったときだけ呼ぶ。
  constructor(
    private readonly exec: typeof proc.run = proc.run,
    private readonly jailRequired: () => Promise<boolean> = async () => false,
  ) {}

  // works は包めるかを返す。初回だけ無害な命令で試し、結果を覚える。
  // 試しに使うのは、本番と同じ形(Linux は --bind も付ける)の包みで /usr/bin/true を流すだけなので、
  // エージェントが書けるもの(リポの中身・.git・キャッシュ)では結果が変わらない。
  works(): Promise<boolean> {
    return (this.decided ??= this.probe());
  }

  private async probe(): Promise<boolean> {
    if (!supported()) {
      // 入れ方(bwrapInstall)は run() が Linux で末尾に 1 回足すので、ここでは入れない(文に 2 回出さない)。
      this.whyNot = process.platform === "linux" ? "bubblewrap が見つかりません" : "包む道具がありません";
      return false;
    }
    try {
      const [cmd, args] = probeCommand();
      const r = await this.exec(cmd, args, { signal: withTimeout(undefined, probeTimeout) });
      if (r.code === 0) return true;
      this.whyNot = (r.stderr.trim() || `exit ${r.code}`).slice(0, 300);
      console.warn("本体の git を包めません", { code: r.code, stderr: this.whyNot });
      return false;
    } catch (e) {
      // 例外・時間切れは覚えない。次の呼び出しで試し直せるよう、決定を捨てる。
      this.decided = undefined;
      console.warn("本体の git を包めるか試せませんでした(次に試し直します)", { err: errText(e) });
      throw e;
    }
  }

  // run は jail で cmd/args を包んで流す。包めないとき、サンドボックスが要るなら失敗、要らなければ包まずに流す。
  // Windows には包む仕組みが無い(sandbox-exec も bubblewrap も無い)ので、サンドボックスを使うワークスペースが
  // あっても失敗にはできない。ここは包まずに流し、本体 git の守りはガード(字面)に委ねる(backend-external の方針)。
  async run(jail: Jail, cmd: string, args: readonly string[], opts: proc.RunOptions = {}): Promise<proc.RunResult> {
    if (await this.works()) {
      const [file = "", ...prefix] = wrap(jail);
      return this.exec(file, [...prefix, cmd, ...args], opts);
    }
    if (process.platform !== "darwin" && process.platform !== "linux") return this.exec(cmd, args, opts);
    if (await this.required()) {
      const tail = process.platform === "linux" ? ` ${bwrapInstall}` : "";
      throw new ConflictError(`本体の git をサンドボックスで包めないため、実行できません: ${this.whyNot}${tail}`);
    }
    return this.exec(cmd, args, opts);
  }

  private async required(): Promise<boolean> {
    try {
      return await this.jailRequired();
    } catch {
      return true; // ワークスペースの一覧を読めなければ、安全側に倒して失敗にする
    }
  }
}

// probeCommand は、包めるかを試すための包みと、害の無い命令を返す。本番と同じ形にする。
function probeCommand(): readonly [string, readonly string[]] {
  if (process.platform === "darwin") {
    return ["sandbox-exec", ["-p", macProfile({ writable: [], denied: [] }), "/usr/bin/true"]];
  }
  // linux: 本番と同じく --bind を付けた形で true を流す($TMPDIR を書けるようにして試す)
  const tmp = process.env["TMPDIR"] ?? "/tmp";
  return ["bwrap", [...bwrapArgs({ writable: [tmp], denied: [] }), "--", "true"]];
}

// macProfile は sandbox-exec の profile を組む。あとの規則が勝つので、全部断ってから、まず要る device を開け、
// 次に writable を開け、最後に denied をもう一度断る(writable に commonDir を丸ごと入れても、denied のエントリは閉じる)。
// seatbelt はリンクを解いた先で判断するので、外向きのリンクも、.git の中で hooks などへ向けたリンクも、
// 実体のパスで writable の外か denied なら止まる。
// devWritable: git と ssh などが書く device。これを開けないと、全部断ったあとに /dev/null への書き込みまで落ちて git が動かない。
const devWritable = ["/dev/null", "/dev/tty", "/dev/stdout", "/dev/stderr", "/dev/dtracehelper", "/dev/fd"];
function macProfile(jail: Jail): string {
  const subpaths = (verb: string, paths: readonly string[]) =>
    paths.length === 0 ? "" : `(${verb} file-write*\n${paths.map((p) => `  (subpath ${sbpl(p)})`).join("\n")})`;
  const devs = `(allow file-write*\n${devWritable.map((p) => `  (literal ${sbpl(p)})`).join("\n")})`;
  return (
    [
      "(version 1)",
      "(allow default)",
      "(deny file-write*)",
      devs,
      subpaths("allow", jail.writable),
      subpaths("deny", jail.denied),
    ]
      .filter((s) => s !== "")
      .join("\n") + "\n"
  );
}

// sbpl は SBPL の文字列リテラルにする(日本語や空白のパスでも壊れないよう、\ と " を逃がす)。
function sbpl(p: string): string {
  return `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

// bwrapArgs は bubblewrap の引数を組む。全体を読み取り専用で見せ、writable だけ書けるようにし、
// denied は読み取り専用で上書きして閉じる。通信は切らない(鍵や credential helper を通すため)。
// --ro-bind-try は、まだ無いパスは飛ばす(ある denied だけ閉じる)。なので、まだ無い config.worktree や modules は
// Linux では閉じきれない。中身を自由に書ける道は見つかっていないので、今は閉じたことにしない(macOS の deny subpath は無くても閉じる)。
// /dev は --dev で作り直す(null・zero・tty・fd・stdout/stderr などは入る)。--dev-bind で本物の /dev を
// 見せると、書ける /dev/shm 越しに refs や logs の途中のリンク先へ書かれる余地が残るため。
// --unshare-pid で pid の名前空間を分け、--proc で新しい名前空間の /proc を見せる。これで、途中のフォルダを
// /proc/<外のプロセス>/root/… へのリンクにして外へ書く手が塞がる。bwrap が新しい名前空間の pid 1 になるので、
// 取り消しや時間切れで bwrap を SIGKILL すると、中の git や ssh も名前空間ごと kernel に巻き取られて残らない。
function bwrapArgs(jail: Jail): string[] {
  const base = ["--die-with-parent", "--unshare-pid", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"];
  const open = jail.writable.flatMap((p) => ["--bind", p, p]);
  const closed = jail.denied.flatMap((p) => ["--ro-bind-try", p, p]);
  return [...base, ...open, ...closed];
}

function found(cmd: string): boolean {
  try {
    lookPath(cmd);
    return true;
  } catch {
    return false;
  }
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
