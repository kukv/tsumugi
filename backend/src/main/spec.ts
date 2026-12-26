// シニアかリードを起動するときの指定。
// 前の版から変えたところ:
// - 環境変数の WS_* と TSUMUGI_BIN は渡さない。道具とガードはアプリの中で動く。
// - 許可リストに ws の道具の名前を入れない。tools を渡されたアダプターが mcp__tsumugi__* を足す。
// - エージェントには guard(担当の worktree とタスクのディレクトリ)を渡す。
// - リードには許可のモードと許可・拒否の一覧を渡さず、guard(リードの worktree とシニアの worktree を、道具が呼ばれるたびに引く)で縛る。
import { type WsHandlers, wsTools } from "../app/orchestration/tools";
import type { StartOptions } from "../app/session/cli";
import * as agent from "../domain/agent/agent";
import type * as fspath from "../domain/fspath/fspath";
import type { LeadGuard } from "../domain/guard/guard";
import type * as task from "../domain/task/task";

// SpecDeps は spec が使うもの。
export type SpecDeps = {
  // 同梱のプラグインのディレクトリ(状態の置き場所の claude-plugin)。
  readonly pluginDir: fspath.Abs;
  // ws の道具のユースケース。Manager → spec → orchestration → Manager の循環を起動のときに遅れて結ぶため、関数で受け、spec を呼ぶたびに引く。
  readonly handlers: () => WsHandlers;
  // 今のタスクの引き方。リードのガードが、道具が呼ばれるたびに引く。見つからなければ NotFoundError を投げる。
  readonly tasks: { find(id: task.ID, signal?: AbortSignal): Promise<task.Task> };
};

// spec はシニアかリードを起動するときの指定を組む。resume は session の Manager が入れる。
export function spec(t: task.Task, a: agent.Agent, d: SpecDeps): StartOptions {
  // 承認が要るかはまだ引かず、ws_spec と ws_approve は渡さない
  const tools = wsTools(a.role, a.id, d.handlers(), false);
  if (agent.isOrchestrator(a.role)) {
    return {
      cwd: t.dir,
      systemPrompt: leadPrompt(t),
      model: "",
      resume: agent.zeroSessionID,
      pluginDir: d.pluginDir,
      env: [],
      permissionMode: "",
      allowedTools: [],
      disallowedTools: [],
      guard: { ok: true, value: leadGuard(t, d) },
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
    // 承認の状態はまだ引かず、常に承認済みとする
    guard: { ok: true, value: { kind: "agent", worktree: a.worktree, taskDir: t.dir, approved: async () => true } },
    tools,
  };
}

// leadGuard はリードのガードの範囲を組む。シニアを作るたびに変わるので、起動した時点のタスクを覚えず、呼ばれるたびに引き直す。
function leadGuard(t: task.Task, d: SpecDeps): LeadGuard {
  return {
    kind: "lead",
    taskDir: t.dir,
    current: async (signal) => {
      const now = await d.tasks.find(t.id, signal);
      return { own: now.leadCheckouts().map((c) => c.worktree), seniors: now.seniorWorktrees() };
    },
  };
}

// rolePrompt はシニアの役割の指示。タスクには必ずリードがいる前提で、報告の宛先を lead にする。
function rolePrompt(t: task.Task, a: agent.Agent): string {
  let p = `あなたはタスク『${t.name.toString()}』のエージェント ${a.name.toString()} です。担当は worktree \`${a.worktree.toString()}\` とブランチ \`${a.branch.toString()}\` だけです。`;
  if (a.branch.isZero()) {
    p = `あなたはタスク『${t.name.toString()}』のエージェント ${a.name.toString()} です。担当は worktree \`${a.worktree.toString()}\` だけです。ブランチはまだありません。コードを変える前に、内容に合う名前を付けて \`ws_branch\` を呼んでください。`;
  }
  p += "作業を始める前に `tsumugi:agent-rules` スキルを使ってください。";
  p += "指示はリードから届きます。報告と質問は `ws_msg`（宛先 `lead`）で送ってください。";
  return p;
}

// leadPrompt はリードの役割の指示。リポは「名前（フルパス、デフォルトブランチ <base>）」で並べる。
function leadPrompt(t: task.Task): string {
  const repos = t.checkouts.map(
    (c) => `${c.name.toString()}（${c.repo.toString()}、デフォルトブランチ ${c.base.toString()}）`,
  );
  const where =
    repos.length === 0
      ? "リポはまだありません。要るリポは `ws_add` で足します。"
      : `リポは ${repos.join("、")}で、それぞれ \`${t.dir.toString()}/<名前>\` にあります。`;
  return `あなたはタスク『${t.name.toString()}』のリードです。${where}リポは途中で \`ws_add\` で足せます。直してよいのは、どのシニアにも渡していない worktree だけです。直す前に \`ws_branch\` でブランチを切ってください。シニアは \`ws_spawn\` で作って指示し、\`ws_msg\` でやり取りします。作業を始める前に \`tsumugi:lead\` スキルを使ってください。`;
}
