// CLI に依存しないガードの入口。
// 道具の名前と入力を guard.decide(リードは guard.decideLead)で判定する。実パスの解決と、worktree にまだブランチが無いかの判定はここで fs に触れて行う。
// CLI ごとのフック(claude なら claude/hook.ts)は、これを呼んで拒否の形に直すだけにする。
import { lstat, readFile, readlink, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import * as fspath from "../../domain/fspath/fspath";
import * as guard from "../../domain/guard/guard";

// 判定の結果。拒否のときだけ理由が入る。
export type GuardVerdict = { readonly deny: true; readonly reason: string } | { readonly deny: false };

const allow: GuardVerdict = { deny: false };

const reasonNoWorktree = "tsumugi: 担当の worktree が分かりません。";
// 入力が読めない(tool_input が object でない、パスやコマンドが文字列でない)とき。
// ガードは安全の柵なので、読めなければ通さずに拒否に倒す。
export const reasonUnreadable = "tsumugi: ツールの入力が読めません。";
// 判定の途中で投げたとき(fs の失敗・取り消しなど)。
export const reasonFailed = "tsumugi: ツールの呼び出しを確認できませんでした。";

// 鍵の置き場所のほかに、範囲の判定も受ける道具。ほかの道具は鍵の判定だけで通す。
const scopedTools: readonly string[] = [
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
  "Bash",
  "PowerShell",
  "Monitor",
  "Agent",
];

// 調べるパスの要素の数の合計の上限。実パスは要素ごとに fs を引くので、多すぎると判定が終わらない。
// 4096 文字のパスでも 2000 要素ほどで、ふつうの入力はこれに届かない。
const maxElements = 50_000;

// コマンドを流す道具。パスは取り出せないので、コマンドの字面を見る。
const shellTools: readonly string[] = ["Bash", "PowerShell", "Monitor"];

// checkTool は、エージェントかリードの道具の呼び出しが、守るフォルダに触れないか、scope の外に出ないかで判定する。
// input は CLI から届いた道具の入力(形は確かめていない)。cwd は CLI が道具を動かすディレクトリ(相対パスをつなぐのに使う)。
// リードの範囲は、呼ばれるたびに scope.current で引く。
// 何が起きても投げず、確かめられなければ拒否を返す(fail closed)。
export async function checkTool(
  scope: guard.GuardScope,
  toolName: string,
  input: unknown,
  cwd: string,
  signal?: AbortSignal,
): Promise<GuardVerdict> {
  try {
    signal?.throwIfAborted();
    if (scope.kind !== "lead" && scope.worktree.isZero()) {
      return { deny: true, reason: reasonNoWorktree };
    }
    const reason = await secretDenial(scope.secrets, toolName, input, cwd, signal);
    if (reason !== undefined) {
      return { deny: true, reason };
    }
    if (!scopedTools.includes(toolName)) {
      return allow;
    }
    if (toolName === "Agent") {
      return checkAgent(input);
    }
    const fields = readFields(input);
    if (fields === undefined) {
      return { deny: true, reason: reasonUnreadable };
    }
    const { filePath, notebookPath, command } = fields;
    const req: BaseRequest = {
      // Monitor は任意のシェルのコマンドを流すので、Bash と同じに判定する
      tool: toolName === "Monitor" ? "Bash" : toolName,
      path: filePath !== "" ? filePath : notebookPath,
      command,
      cwd,
    };
    const d =
      scope.kind === "lead" ? await decideLeadAsync(req, scope, signal) : await decideAgentAsync(req, scope, signal);
    return d.deny ? { deny: true, reason: d.reason } : allow;
  } catch {
    return { deny: true, reason: reasonFailed };
  }
}

// 道具の呼び出しが守るフォルダのどれかに触れるなら、または確かめられないなら、拒否の理由を返す。
// 守るフォルダの実パスは覚えない(あとでリンクに替えられたときに外れるため)。
async function secretDenial(
  secrets: guard.Secrets,
  toolName: string,
  input: unknown,
  cwd: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (!fspath.isAbs(cwd)) {
    return reasonUnreadable;
  }
  // 置き場所はどれも同じ OS の絶対パスなので、先頭で決める
  const style = guard.styleOf(secrets[0].toString());
  const targets = guard.secretTargets(toolName, input, cwd, homedir(), style);
  if (targets === undefined) {
    return reasonUnreadable;
  }
  // 書かれた場所と実パスの両方を守る
  const guarded = new Set<string>();
  for (const secret of secrets) {
    const real = await canonicalPath(secret.toString());
    if (real === "") {
      return reasonFailed;
    }
    guarded.add(secret.toString()).add(real);
  }
  const all = [...guarded];
  const mentions = (text: string): boolean => all.some((s) => guard.mentionsSecret(text, s, style));
  if (shellTools.includes(toolName)) {
    const command = (input as { command?: unknown } | null | undefined)?.command;
    if (typeof command === "string" && mentions(command)) {
      return guard.reasonSecret;
    }
  }

  // パスごとの covers。cwd は中にいるときだけ断る
  const paths = new Map<string, boolean>();
  for (const { path: p, covers } of [{ path: cwd, covers: false }, ...targets]) {
    // 道具が先に .. をたたむことがあるので、たたんだ形も調べる
    const forms = p.includes("..") ? [p, path.normalize(p)] : [p];
    for (const form of forms) {
      paths.set(form, covers || paths.get(form) === true);
    }
  }
  let elements = 0;
  for (const p of paths.keys()) {
    elements += p.split(/[/\\]/).length;
  }
  if (elements > maxElements) {
    return reasonUnreadable;
  }
  for (const [p, covers] of paths) {
    signal?.throwIfAborted();
    // Windows の /tmp/x や C:x のような絶対でない形は、cwd のドライブから解く
    const resolved = await canonicalPath(fspath.isAbs(p) ? p : path.resolve(cwd, p));
    if (resolved === "") {
      return reasonFailed;
    }
    if (all.some((s) => guard.touchesSecret(resolved, covers, s, style))) {
      return guard.reasonSecret;
    }
    // 共有名やデバイスのパスは、同じフォルダを指していても前方一致で分からないので、字面も見る
    if (resolved.startsWith("\\\\") && mentions(resolved)) {
      return guard.reasonSecret;
    }
  }
  return undefined;
}

type BaseRequest = Omit<guard.Request, "detached" | "unapproved">;

async function decideAgentAsync(
  req: BaseRequest,
  scope: guard.AgentGuard,
  signal?: AbortSignal,
): Promise<guard.Decision> {
  const r: guard.Request = {
    ...req,
    detached: await detached(scope.worktree, signal),
    unapproved: !(await scope.approved(signal)),
  };
  const s: guard.Scope = { worktree: scope.worktree.toString(), taskDir: scope.taskDir.toString() };
  return decideAsync((resolve) => guard.decide(r, s, resolve), signal);
}

// decideLeadAsync はリードの今の範囲を引き、リードの worktree ごとにまだブランチが無いかを見て判定する。
// r.detached と r.unapproved は decideLead が見ないので false にする。
async function decideLeadAsync(
  req: BaseRequest,
  scope: guard.LeadGuard,
  signal?: AbortSignal,
): Promise<guard.Decision> {
  const w = await scope.current(signal);
  const own: { dir: string; detached: boolean }[] = [];
  for (const dir of w.own) {
    own.push({ dir: dir.toString(), detached: await detached(dir, signal) });
  }
  const s: guard.LeadScope = { taskDir: scope.taskDir.toString(), own, agents: w.agents.map((d) => d.toString()) };
  const r: guard.Request = { ...req, detached: false, unapproved: false };
  return decideAsync((resolve) => guard.decideLead(r, s, resolve), signal);
}

// checkAgent は Agent の呼び出しを判定する。isolation: "worktree" は CLI が自分で git worktree とブランチを作るので、
// EnterWorktree と同じく拒否する。ほかの呼び出し(isolation が無い・"remote")は通す(子のエージェントの道具にもフックが掛かる)。
// 入力が object でないときと、isolation が文字列でないときは読めないとして undefined を返す。
function checkAgent(input: unknown): GuardVerdict {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { deny: true, reason: reasonUnreadable };
  }
  const isolation = (input as Record<string, unknown>)["isolation"];
  if (isolation === undefined) return allow;
  if (typeof isolation !== "string") return { deny: true, reason: reasonUnreadable };
  return isolation === "worktree" ? { deny: true, reason: guard.reasonBranch } : allow;
}

type Fields = { readonly filePath: string; readonly notebookPath: string; readonly command: string };

// 入力から、判定に使う項目を取り出す。無い項目は ""。
// 項目があるのに文字列でない(数・null・配列・object)ときと、入力が object でないときは読めないとして undefined を返す。
// 文字列でない値を "" にそろえるだけだと、command が "" の Bash を decide が許してしまうため。
function readFields(input: unknown): Fields | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return undefined;
  }
  const rec = input as Record<string, unknown>;
  const out = { filePath: "", notebookPath: "", command: "" };
  for (const [key, field] of [
    ["file_path", "filePath"],
    ["notebook_path", "notebookPath"],
    ["command", "command"],
  ] as const) {
    const v = rec[key];
    if (v === undefined) continue;
    if (typeof v !== "string") return undefined;
    out[field] = v;
  }
  return out;
}

// 判定(guard.decide と guard.decideLead)の resolve は同期の関数なので、fs を同期で歩かないよう 2 回に分けて呼ぶ。
// 1 回目は resolve に渡されたパスを集めるだけにし、それらを非同期で解いてから、2 回目で解いた結果を引く。
// 判定は純粋なので、2 回目も同じパスを求める。万一 1 回目に無かったパスを求められたら ""(拒否)を返す。
async function decideAsync(
  decide: (resolve: (p: string) => string) => guard.Decision,
  signal?: AbortSignal,
): Promise<guard.Decision> {
  const wanted = new Set<string>();
  decide((p) => {
    wanted.add(p);
    return p;
  });
  const resolved = new Map<string, string>();
  for (const p of wanted) {
    signal?.throwIfAborted();
    resolved.set(p, await resolveRealPath(p));
  }
  return decide((p) => resolved.get(p) ?? "");
}

// detached は worktree にまだブランチが無いかを、git のファイルだけを見て返す。
// フックはエージェントの道具の呼び出しごとに動くので、git を起動しない。
// 読めないときは「ある」とみなし、止めない。
export async function detached(worktree: fspath.Abs, signal?: AbortSignal): Promise<boolean> {
  let dotGit: string;
  try {
    dotGit = await readFile(path.join(worktree.toString(), ".git"), { encoding: "utf8", signal });
  } catch {
    // 取り消しは false(通す)にせず投げる。checkTool が拒否にする
    signal?.throwIfAborted();
    return false;
  }
  const line = dotGit.replace(/[\r\n]+$/, "");
  if (!line.startsWith("gitdir: ")) {
    return false;
  }
  let gitDir = line.slice("gitdir: ".length);
  if (!fspath.isAbs(gitDir)) {
    gitDir = path.join(worktree.toString(), gitDir);
  }
  let head: string;
  try {
    head = await readFile(path.join(gitDir, "HEAD"), { encoding: "utf8", signal });
  } catch {
    signal?.throwIfAborted();
    return false;
  }
  if (head.startsWith("ref: ")) {
    return false;
  }
  // rebase・am・bisect の途中も HEAD はブランチを指さないが、作業の途中なので止めない
  for (const name of ["rebase-merge", "rebase-apply", "BISECT_LOG"]) {
    try {
      await stat(path.join(gitDir, name));
      return false;
    } catch (e) {
      // 無いこと以外の失敗(権限など)は「ある」とみなす
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
  }
  return true;
}

// maxLinks はたどるシンボリックリンクの上限。リンクの輪で止まらなくならないようにする(OS の ELOOP と同じ程度)。
const maxLinks = 40;

// パスの先頭のボリューム名。POSIX は ""、Windows は C: や \\srv\share。
function volumeName(p: string): string {
  if (process.platform !== "win32") return "";
  return path.win32.parse(p).root.replace(/[\\/]$/, "");
}

// resolveRealPath は p を先頭から 1 要素ずつたどり、シンボリックリンクを解いた実パスを返す。
// .. はそこまでのリンクを解いてからたどる。リンクの先が無くても(切れたリンクでも)指す先のパスをたどり、
// まだ無い要素は字面のままつなぐ。まだ無いファイルへの書き込みでも、リンク越しに worktree の外へ出ないかを見られる。
// Windows ではボリューム(C: や \\srv\share)から始め、/ で区切った書き方も受ける。
// リンクの先を読めないときと、たどるリンクが maxLinks を超えたときは、どの worktree とも一致しない "" を返す(拒否に倒す)。
// (node はジャンクションもシンボリックリンクとして返すので分けない)
export async function resolveRealPath(p: string): Promise<string> {
  if (!fspath.isAbs(p)) {
    return path.normalize(p);
  }
  const sep = path.sep;
  if (process.platform === "win32") p = p.replaceAll("/", sep);
  const vol = volumeName(p);
  let resolved = vol + sep;
  let todo = p.slice(vol.length).split(sep);
  let links = 0;
  while (todo.length > 0) {
    const elem = todo[0] ?? "";
    todo = todo.slice(1);
    if (elem === "" || elem === ".") continue;
    if (elem === "..") {
      resolved = path.dirname(resolved);
      continue;
    }
    const next = path.join(resolved, elem);
    let isLink = false;
    try {
      isLink = (await lstat(next)).isSymbolicLink();
    } catch {
      // 無い要素はそのままつなぐ
    }
    if (!isLink) {
      resolved = next;
      continue;
    }
    links++;
    let target: string;
    try {
      target = await readlink(next);
    } catch {
      return "";
    }
    if (links > maxLinks) {
      return "";
    }
    if (process.platform === "win32") target = target.replaceAll("/", sep);
    const tvol = volumeName(target);
    if (fspath.isAbs(target)) {
      // 絶対のリンク先は、そのボリュームから始め直す
      resolved = tvol + sep;
      target = target.slice(tvol.length);
    } else if (tvol !== "") {
      // ドライブの相対(C:x)は分からない形なので、たどるのをやめて、worktree の外とみなされる形(C:x\...)で返す
      return path.join(target, ...todo);
    } else if (target.startsWith(sep)) {
      // 根からの相対(\foo)は、今のボリュームの根から始め直す(filepath.EvalSymlinks と同じ)
      resolved = volumeName(resolved) + sep;
    }
    // 相対のリンクはリンクのある場所(resolved)から解く
    todo = [...target.split(sep), ...todo];
  }
  return resolved;
}

// canonicalPath は p をファイルシステムが同じものとみなす 1 つの書き方にする。
// ある所は OS の realpath で解く(大文字と小文字、macOS の /.vol/<dev>/<ino>、Windows の短い名前もそろう)。
// 無い所は resolveRealPath で切れたリンクと .. をたどる。解けなければ ""。
export async function canonicalPath(p: string): Promise<string> {
  // Windows の \\?\C:\ は C:\ と同じ
  if (process.platform === "win32") p = p.replace(/^[\\/]{2}[?.][\\/](?=[A-Za-z]:)/, "");
  const [real, rest] = await deepestReal(p);
  if (rest.length === 0) {
    return real;
  }
  // rest の .. は path.join でたたまず、resolveRealPath にたどらせる
  const resolved = await resolveRealPath([real, ...rest].join(path.sep));
  if (resolved === "") {
    return "";
  }
  // 切れたリンクの指す先も、ある所までそろえる
  const [head, tail] = await deepestReal(resolved);
  return path.join(head, ...tail);
}

// p の、realpath できる一番深い所の実パスと、残りの要素を返す。
// 無いほか、長すぎる名前や権限で解けない所も、上に上がって字面で残す。
async function deepestReal(p: string): Promise<[string, string[]]> {
  const rest: string[] = [];
  let head = p;
  for (;;) {
    try {
      return [await realpath(head), rest];
    } catch {
      const parent = path.dirname(head);
      if (parent === head) {
        return [head, rest];
      }
      rest.unshift(path.basename(head));
      head = parent;
    }
  }
}
