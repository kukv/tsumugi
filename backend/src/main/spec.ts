// エージェントかオーケストレーターを起動するときの指定。
// 前の版から変えたところ:
// - 環境変数の WS_* と TSUMUGI_BIN は渡さない。道具とガードはアプリの中で動く。
// - 許可リストに ws の道具の名前を入れない。tools を渡されたアダプターが mcp__tsumugi__* を足す。
// - エージェントには guard(担当の worktree とタスクのディレクトリ)を渡す。
import { type WsHandlers, wsTools } from "../app/orchestration/tools";
import type { StartOptions } from "../app/session/cli";
import * as agent from "../domain/agent/agent";
import type * as fspath from "../domain/fspath/fspath";
import type * as task from "../domain/task/task";

// オーケストレーターの縛り(試作 docs/fixtures/orchestrator-spike の 6 と 7 で確かめた形)。
// サブコマンドの後ろに空白を置く(`git diff*` は `git difftool -x` にも当たる)。git の --output はファイルを書けるので拒否する。
// worktree の git は `git -C <名前>` で読むので、名前ごとにパターンを足す。`git -C * diff*` のように途中に * を置くと、
// * がサブコマンドまで飲み込み `git -C a commit -m diff` に当たるので使わない。
const orchestratorDisallowed = [
  "Edit",
  "Write",
  "NotebookEdit",
  "Bash(git diff *--output*)",
  "Bash(git log *--output*)",
  "Bash(git show *--output*)",
];
const orchestratorAllowed = [
  "Bash(git status *)",
  "Bash(git diff *)",
  "Bash(git log *)",
  "Bash(git show *)",
  "Bash(cat *)",
  "Bash(ls *)",
];

// SpecDeps は spec が使うもの。
export type SpecDeps = {
  // 同梱のプラグインのディレクトリ(状態の置き場所の claude-plugin)。
  readonly pluginDir: fspath.Abs;
  // ws の道具のユースケース。Manager → spec → orchestration → Manager の循環を起動のときに遅れて結ぶため、関数で受け、spec を呼ぶたびに引く。
  readonly handlers: () => WsHandlers;
};

// orchestratorTools はオーケストレーターの許可と拒否の一覧を返す。
// 起動した時点の worktree の名前(タスクのディレクトリから見た相対の名前)ごとに、git -C の許可と拒否を足す。
function orchestratorTools(t: task.Task): { allowed: string[]; disallowed: string[] } {
  const allowed = [...orchestratorAllowed];
  const disallowed = [...orchestratorDisallowed];
  for (const n of worktreeNames(t)) {
    for (const sub of ["status", "diff", "log", "show"]) {
      allowed.push(`Bash(git -C ${n} ${sub} *)`);
    }
    for (const sub of ["diff", "log", "show"]) {
      disallowed.push(`Bash(git -C ${n} ${sub} *--output*)`);
    }
  }
  return { allowed, disallowed };
}

// worktreeNames はチェックアウトの名前の順に、続けてエージェントの名前を、重ねずに返す。
// worktree のディレクトリ名はエージェントの名前と同じ。許可のパターンに検証済みの名前だけが入るよう、パスからは取らない。
function worktreeNames(t: task.Task): string[] {
  const names: string[] = [];
  const add = (n: string): void => {
    if (!names.includes(n)) names.push(n);
  };
  for (const c of t.checkouts) add(c.name.toString());
  for (const a of t.agents) add(a.name.toString());
  return names;
}

// spec はエージェントかオーケストレーターを起動するときの指定を組む。resume は session の Manager が入れる。
export function spec(t: task.Task, a: agent.Agent, d: SpecDeps): StartOptions {
  const tools = wsTools(a.role, a.id, d.handlers());
  if (agent.isOrchestrator(a.role)) {
    const { allowed, disallowed } = orchestratorTools(t);
    return {
      cwd: t.dir,
      systemPrompt: orchestratorPrompt(t),
      model: "",
      resume: agent.zeroSessionID,
      pluginDir: d.pluginDir,
      env: [],
      permissionMode: "default",
      allowedTools: allowed,
      disallowedTools: disallowed,
      // ガードはエージェントにしか掛けない
      guard: { ok: false },
      tools,
    };
  }
  return {
    cwd: a.worktree,
    systemPrompt: rolePrompt(t, a),
    model: "",
    resume: agent.zeroSessionID,
    pluginDir: d.pluginDir,
    env: [],
    permissionMode: "",
    allowedTools: [],
    disallowedTools: [],
    guard: { ok: true, value: { worktree: a.worktree, taskDir: t.dir } },
    tools,
  };
}

// rolePrompt はエージェントの役割の指示(初版)。
// オーケストレーターのいるタスクでだけ、報告の送り方を足す(ソロには ws_msg を案内しない)。
function rolePrompt(t: task.Task, a: agent.Agent): string {
  let p = `あなたはタスク『${t.name.toString()}』のエージェント ${a.name.toString()} です。担当は worktree \`${a.worktree.toString()}\` とブランチ \`${a.branch.toString()}\` だけです。`;
  if (a.branch.isZero()) {
    p = `あなたはタスク『${t.name.toString()}』のエージェント ${a.name.toString()} です。担当は worktree \`${a.worktree.toString()}\` だけです。ブランチはまだありません。コードを変える前に、内容に合う名前を付けて \`ws_branch\` を呼んでください。`;
  }
  p += "作業を始める前に `tsumugi:agent-rules` スキルを使ってください。";
  if (t.isOrchestrated()) {
    p += "指示はオーケストレーターから届きます。報告と質問は `ws_msg`（宛先 `orchestrator`）で送ってください。";
  }
  return p;
}

// orchestratorPrompt はオーケストレーターの役割の指示(初版)。リポは「名前（フルパス、デフォルトブランチ <base>）」で並べる。
function orchestratorPrompt(t: task.Task): string {
  const repos = t.checkouts.map(
    (c) => `${c.name.toString()}（${c.repo.toString()}、デフォルトブランチ ${c.base.toString()}）`,
  );
  const where =
    repos.length === 0
      ? "リポはまだありません。要るリポは `ws_add` で足します。"
      : `リポは ${repos.join("、")}で、それぞれ \`${t.dir.toString()}/<名前>\` にあります。`;
  return `あなたはタスク『${t.name.toString()}』のオーケストレーターです。${where}リポは途中で \`ws_add\` で足せます。コードは編集せず、エージェントを \`ws_spawn\` で作って指示し、\`ws_msg\` でやり取りします。作業を始める前に \`tsumugi:orchestrator\` スキルを使ってください。`;
}
