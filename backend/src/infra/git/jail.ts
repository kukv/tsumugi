// 本体に書く git を、リンクを解いた実体のパスだけに書けるように包む。
// 防ぐのはリンク越しに外へ書くことだけなので、読み取り・通信・Unix ソケット・Mach は今までどおり許す。
// これで ssh・1Password・credential helper はそのまま通り、fetch も 1 本のまま包める。
// macOS=sandbox-exec、Linux=bubblewrap。掛けられない環境では包まずに流す(Jailer が決める)。
import * as proc from "../proc/proc";
import { lookPath } from "../proc/proc";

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
// 包めると分かったあとの失敗は、包まずにやり直さず、そのまま失敗として返す。
// 包めない環境(入れ子のサンドボックスなど)では、ログに残して包まずに流す。
export class Jailer {
  private decided: Promise<boolean> | undefined;

  // exec はコマンドを流す関数(テストで差し替える)。既定は proc.run。
  constructor(private readonly exec: typeof proc.run = proc.run) {}

  // works は包めるかを返す。初回だけ無害な命令で試し、結果を覚える。
  // 試しに使うのは「すべて許す」包みで /usr/bin/true を流すだけなので、エージェントが書けるもの
  // (リポの中身・.git・キャッシュ)では結果が変わらない。
  works(): Promise<boolean> {
    return (this.decided ??= this.probe());
  }

  private async probe(): Promise<boolean> {
    if (!supported()) return false;
    try {
      const [cmd, args] = probeCommand();
      const r = await this.exec(cmd, args);
      if (r.code === 0) return true;
      console.warn("本体の git を包めないので包まずに流します", { code: r.code, stderr: r.stderr.slice(0, 200) });
    } catch (e) {
      console.warn("本体の git を包めないので包まずに流します", { err: errText(e) });
    }
    return false;
  }

  // run は jail で cmd/args を包んで流す。包めなければ包まずに流す。
  run(jail: Jail, cmd: string, args: readonly string[], opts: proc.RunOptions = {}): Promise<proc.RunResult> {
    return this.works().then((ok) => {
      if (!ok) return this.exec(cmd, args, opts);
      const [file = "", ...prefix] = wrap(jail);
      return this.exec(file, [...prefix, cmd, ...args], opts);
    });
  }
}

// probeCommand は、包めるかを試すための「すべて許す」包みと、害の無い命令を返す。
function probeCommand(): readonly [string, readonly string[]] {
  if (process.platform === "darwin") return ["sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]];
  // linux: すべて読み取りで見せるだけの包みで true を流す
  return ["bwrap", ["--ro-bind", "/", "/", "--dev-bind", "/dev", "/dev", "--proc", "/proc", "--", "true"]];
}

// macProfile は sandbox-exec の profile を組む。あとの規則が勝つので、全部断ってから writable を開け、
// 最後に denied をもう一度断る(writable に commonDir を丸ごと入れても、denied のエントリは閉じる)。
// seatbelt はリンクを解いた先で判断するので、外向きのリンクも、.git の中で hooks などへ向けたリンクも、
// 実体のパスで writable の外か denied なら止まる。
function macProfile(jail: Jail): string {
  const block = (verb: string, paths: readonly string[]) =>
    paths.length === 0 ? "" : `(${verb} file-write*\n${paths.map((p) => `  (subpath ${sbpl(p)})`).join("\n")})`;
  return (
    ["(version 1)", "(allow default)", "(deny file-write*)", block("allow", jail.writable), block("deny", jail.denied)]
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
function bwrapArgs(jail: Jail): string[] {
  const base = ["--die-with-parent", "--ro-bind", "/", "/", "--dev-bind", "/dev", "/dev", "--proc", "/proc"];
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
