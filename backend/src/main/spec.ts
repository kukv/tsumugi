// エージェントかリードを起動するときの指定。
// 前の版から変えたところ:
// - 環境変数の WS_* と TSUMUGI_BIN は渡さない。道具とガードはアプリの中で動く。
// - 許可リストに ws の道具の名前を入れない。tools を渡されたアダプターが mcp__tsumugi__* を足す。
// - エージェントには guard(担当の worktree とタスクのディレクトリ)を渡す。
// - リードには許可のモードと許可・拒否の一覧を渡さず、guard(リードの worktree とエージェントの worktree を、道具が呼ばれるたびに引く)で縛る。
// - 起動のたびに、ワークスペースの承認の設定と方針ファイルを読み、指示と道具とガードに反映する。
// - サンドボックスを使うワークスペースでは、起動のたびに各 worktree の git の置き場を引き、書き込みと読み取りの範囲を組む。
import { type ExecHandlers, execTool } from "../app/exec/tools";
import { type LaunchHandlers, launchTools } from "../app/launch/tools";
import { type WsHandlers, wsTools } from "../app/orchestration/tools";
import type { StartOptions, ToolSpec } from "../app/session/cli";
import * as agent from "../domain/agent/agent";
import { errorText } from "../domain/errors";
import type * as fspath from "../domain/fspath/fspath";
import type { AgentGuard, LeadGuard, Secrets } from "../domain/guard/guard";
import type * as model from "../domain/model/model";
import * as sandbox from "../domain/sandbox/sandbox";
import * as task from "../domain/task/task";
import * as policy from "../domain/workspace/policy";
import type * as workspace from "../domain/workspace/workspace";

// keepCwd は、Bash のたびに作業場所を起動したディレクトリに戻させる Claude Code の環境変数。
// リードの作業場所が worktree の中にあるときにサンドボックスの範囲を送り直すと、Claude Code が本体の .git/worktrees を
// 書けなくし、リードの git が次の送り直しまで断られ続ける(2.1.358 で確かめた)。作業場所を worktree の中に残さないことで避ける。
const keepCwd = "CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1";

// SpecDeps は spec が使うもの。
export type SpecDeps = {
  // AI ごとの、同梱のスキルのディレクトリ。
  readonly pluginDirs: Readonly<Record<model.AI, fspath.Abs>>;
  // エージェントとリードに読ませず、書かせないフォルダ(鍵の置き場所)。
  readonly secrets: Secrets;
  // ws の道具のユースケース。Manager → spec → orchestration → Manager の循環を起動のときに遅れて結ぶため、関数で受け、spec を呼ぶたびに引く。
  readonly handlers: () => WsHandlers;
  // 動作の確認のための起動のユースケース。
  readonly launches: LaunchHandlers;
  // Codex からサンドボックスの外でコマンドを動かすユースケース。サンドボックスの無い OS では undefined で、道具を渡さない。
  readonly execs: ExecHandlers | undefined;
  // 今のタスクの引き方。ガードが、道具が呼ばれるたびに引く。見つからなければ NotFoundError を投げる。
  readonly tasks: { find(id: task.ID, signal?: AbortSignal): Promise<task.Task> };
  // タスクのワークスペースの引き方。承認の設定と方針のディレクトリを、起動のたびに読む。
  readonly workspaces: { find(name: workspace.Name, signal?: AbortSignal): Promise<workspace.Workspace> };
  // 方針ファイルの読み方。無ければ undefined。
  readonly policies: { read(dir: fspath.Abs, signal?: AbortSignal): Promise<string | undefined> };
  // エージェントの会話に添付したファイルの置き場所。確認なしで読ませる。
  readonly attachments: { dir(id: agent.ID): fspath.Abs };
  // worktree の git の置き場の引き方。サンドボックスの範囲を組むときだけ呼ぶ。
  readonly gitDirs: { of(worktree: fspath.Abs, signal?: AbortSignal): Promise<sandbox.GitDirs> };
  // エージェントに設定を読ませる写し。root は全員の写しと控えの置き場所、dir は 1 人の写し。
  readonly configRoots: { readonly root: fspath.Abs; dir(id: agent.ID): fspath.Abs };
};

// spec はエージェントかリードを起動するときの指定を組む。resume は session の Manager が入れる。
// 承認の設定と方針とサンドボックスの範囲は起動のたびに読むので、動いているセッションには次の再開まで効かない。
// git の置き場を引けなければ投げる(縛らずに起動しない)。
export async function spec(t: task.Task, a: agent.Member, d: SpecDeps, signal?: AbortSignal): Promise<StartOptions> {
  const w = await d.workspaces.find(t.workspace, signal);
  const ai = a.choice.ai;
  const execs = ai === "openai" ? d.execs : undefined;
  const tail =
    (ai === "openai" ? agentsNote : "") +
    (execs !== undefined && w.sandbox ? execNote : "") +
    withPolicy(await readPolicy(w.dir, a.role, d, signal));
  const guard = a.role === "lead" ? leadGuard(t, d) : agentGuard(t, a, d, w.specReview);
  const tools = [
    ...roleTools(a, d.handlers(), w.specReview),
    ...launchTools(a.role, a.id, d.launches),
    ...(execs === undefined ? [] : [execTool(a.role, a.id, guard, w.sandbox, execs)]),
  ];
  if (a.role === "lead") {
    return {
      cwd: t.dir,
      systemPrompt: leadPrompt(t, ai, w.specReview) + tail,
      choice: a.choice,
      resume: undefined,
      resumeAt: "",
      configRoot: undefined,
      pluginDir: d.pluginDirs[ai],
      env: w.sandbox && ai === "claude" ? [keepCwd] : [],
      permissionMode: "",
      allowedTools: [],
      disallowedTools: [],
      readable: [d.attachments.dir(a.id)],
      hidden: d.secrets,
      guard,
      sandbox: w.sandbox ? await leadScope(t, d, signal) : undefined,
      tools,
    };
  }
  // 設定の写しは Claude Code だけが読む。Codex には、リポの設定を読ませない(起動の引数で信頼しないものとして渡す)
  const configRoot = ai === "claude" ? d.configRoots.dir(a.id) : undefined;
  return {
    cwd: a.worktree,
    systemPrompt: rolePrompt(t, a, w.specReview) + tail,
    choice: a.choice,
    resume: undefined,
    resumeAt: "",
    configRoot,
    pluginDir: d.pluginDirs[ai],
    env: [],
    permissionMode: "",
    allowedTools: [],
    disallowedTools: [],
    // 写しのスキルなどの補足のファイルは、作業フォルダにあるときと同じく確認なしで読ませる
    readable: [
      d.attachments.dir(a.id),
      ...(configRoot === undefined ? [] : ["skills", "commands", "agents"].map((n) => configRoot.join(".claude", n))),
    ],
    hidden: d.secrets,
    guard,
    sandbox: w.sandbox ? await agentScope(a, configRoot, d, signal) : undefined,
    tools,
  };
}

// agentsNote はリポの決まりを自分で読ませる指示。Codex は、信頼しないものとして渡したリポの AGENTS.md を読み込まない(0.180.0 で確かめた)。
const agentsNote =
  "\n\nリポの `AGENTS.md` は自動では読み込まれません。worktree で作業する前に、その worktree のルートと、触るファイルまでの途中のフォルダに `AGENTS.md` があれば、読んで従ってください。";

// execNote は ws_exec の使いどころの指示。道具ができる前に始めた会話には無いので、あれば使うように書く。
const execNote =
  "\n\ndocker や kubectl のようにサンドボックスの中で動かないコマンドは、`ws_exec` があれば、それで実行してください。動くのは、利用者が Claude の設定の `sandbox.excludedCommands` に入れたコマンドだけです。断られたら、書き方を変えて抜けようとせず、追加が要ることを伝えてください。";

// readPolicy は役割の方針の本文を返す。読めなければ(取り消しは除く)ログに残し、雛形の節にする(方針のために起動を止めない)。
async function readPolicy(dir: fspath.Abs, role: agent.Role, d: SpecDeps, signal?: AbortSignal): Promise<string> {
  let file: string | undefined;
  try {
    file = await d.policies.read(dir, signal);
  } catch (err) {
    if (signal?.aborted) throw signal.reason;
    console.warn("方針ファイルを読めません", { dir: dir.toString(), err: errorText(err) });
    file = undefined;
  }
  return policy.section(file, role);
}

// withPolicy は役割の指示の後ろに足す方針の節。本文が空なら何も足さない。
function withPolicy(body: string): string {
  return body === "" ? "" : `\n\n## ワークスペースの方針\n${body}`;
}

// agentGuard はエージェントのガードの範囲を組む。承認を求めるワークスペースでは、道具が呼ばれるたびにタスクを引き直して
// 自分の承認の状態を見る(ガードは道具のたびに引くので、fs や git には触れない)。タスクから消えていれば NotFoundError を投げ、ガードが拒否する。
function agentGuard(t: task.Task, a: agent.Agent, d: SpecDeps, review: boolean): AgentGuard {
  const approved = review
    ? async (signal?: AbortSignal) => {
        const now = (await d.tasks.find(t.id, signal)).agent(a.id);
        return now.role === "agent" && now.approval === "approved";
      }
    : async () => true;
  return { kind: "agent", worktree: a.worktree, taskDir: t.dir, approved, secrets: d.secrets };
}

// leadGuard はリードのガードの範囲を組む。エージェントを作るたびに変わるので、起動した時点のタスクを覚えず、呼ばれるたびに引き直す。
function leadGuard(t: task.Task, d: SpecDeps): LeadGuard {
  return {
    kind: "lead",
    taskDir: t.dir,
    secrets: d.secrets,
    current: async (signal) => {
      const now = await d.tasks.find(t.id, signal);
      return { own: task.leadCheckouts(now).map((c) => c.worktree), agents: now.agentWorktrees() };
    },
  };
}

// roleTools は役割の ws_* の道具を返す。
// Codex は、会話の始まりに渡した道具を再開で変えられない。あとで承認の設定が変わっても使えるよう、役割の道具を全部渡し、
// 今の設定で使わないものは呼ばれたときに断る。
function roleTools(a: agent.Member, h: WsHandlers, review: boolean): ToolSpec[] {
  const usable = wsTools(a.role, a.id, h, review);
  switch (a.choice.ai) {
    case "claude":
      return usable;
    case "openai":
      return wsTools(a.role, a.id, h, true).map(
        (t) => usable.find((u) => u.name === t.name) ?? { ...t, handle: async () => noReview },
      );
    default:
      return a.choice.ai satisfies never;
  }
}

// 承認の要らないワークスペースで ws_spec か ws_approve を呼ばれたときの答え。
const noReview = {
  text: "このワークスペースでは spec の承認は要りません。そのまま進めてください",
  isError: true,
} as const;

// unusedReview は、渡してあるが使わない承認の道具を、使わせないための指示。道具を絞って渡す Claude には要らない。
function unusedReview(ai: model.AI, review: boolean, tool: string): string {
  return ai === "openai" && !review ? `spec の承認は要らないので、\`${tool}\` は使わないでください。` : "";
}

// skill は同梱のスキルの、AI ごとの呼び名。
function skill(ai: model.AI, name: string): string {
  switch (ai) {
    case "claude":
      return `tsumugi:${name}`;
    case "openai":
      return `$${name}`;
    default:
      return ai satisfies never;
  }
}

// agentScope はエージェントのサンドボックスの範囲を組む。写し(configRoot)は起動の前に用意してあるので、git の置き場を引ける。
async function agentScope(
  a: agent.Agent,
  configRoot: fspath.Abs | undefined,
  d: SpecDeps,
  signal?: AbortSignal,
): Promise<sandbox.Scope> {
  const own = await d.gitDirs.of(a.worktree, signal);
  const copy = configRoot === undefined ? undefined : await d.gitDirs.of(configRoot, signal);
  return sandbox.forAgent({
    worktree: a.worktree,
    own,
    repoDir: a.repoDir,
    copies: d.configRoots.root,
    copyGitDir: copy?.gitDir,
    secrets: d.secrets,
  });
}

// leadScope はリードのサンドボックスの範囲を組む。ガードと違い、起動した時点のタスクの worktree で決める。
// git の置き場を引くのはリードの worktree だけ(エージェントの worktree はパスだけで塞ぐ)。
async function leadScope(t: task.Task, d: SpecDeps, signal?: AbortSignal): Promise<sandbox.Scope> {
  const own = await Promise.all(
    task.leadCheckouts(t).map(async (c) => ({
      worktree: c.worktree,
      repoDir: c.repoDir,
      dirs: await d.gitDirs.of(c.worktree, signal),
    })),
  );
  return sandbox.forLead({
    own,
    agents: t.agentWorktrees(),
    taskDir: t.dir,
    copies: d.configRoots.root,
    secrets: d.secrets,
  });
}

// rolePrompt はエージェントの役割の指示。タスクには必ずリードがいる前提で、報告の宛先を lead にする。
// 承認を求めるワークスペース(review)で承認待ちなら、実装の前に spec を送るよう足す。
function rolePrompt(t: task.Task, a: agent.Agent, review: boolean): string {
  let p: string;
  if (a.branch !== undefined) {
    p = `あなたはタスク『${t.name.toString()}』のエージェント ${a.name.toString()} です。担当は worktree \`${a.worktree.toString()}\` とブランチ \`${a.branch.toString()}\` だけです。`;
  } else {
    p = `あなたはタスク『${t.name.toString()}』のエージェント ${a.name.toString()} です。担当は worktree \`${a.worktree.toString()}\` だけです。ブランチはまだありません。コードを変える前に、内容に合う名前を付けて \`ws_branch\` を呼んでください。`;
  }
  const { ai } = a.choice;
  p += `作業を始める前に \`${skill(ai, "agent-rules")}\` スキルを使ってください。`;
  p += "指示はリードから届きます。報告と質問は `ws_msg`（宛先 `lead`）で送ってください。";
  if (review && a.approval !== "approved") {
    p += "実装に入る前に spec を `ws_spec` でリードに送り、承認を待ってください。";
  }
  p += unusedReview(ai, review, "ws_spec");
  return p;
}

// leadRules はリードに必ず守らせること。スキルは読んだあと会話が長くなると効きが薄れるので、常に届く役割の指示に置く。
const leadRules = `

## 必ず守ること
- エージェントの報告は、利用者に転送せず、まず自分で判断してください。自分で決められることは決めて、エージェントに指示してください。
- 利用者に詳しく伝えるのは、利用者の判断か作業が要るとき、頼まれたことが終わったか進められなくなったとき、前に伝えたことが変わったか間違っていたときだけです。それ以外は 1 行で終えてください。聞かれたことには、いつでも答えてください。
- 利用者に伝え済みのこと、利用者がエージェントとの会話で知っていること、返事を待っている質問は、繰り返さないでください。
- 利用者が決めた優先順位や範囲は、利用者に聞かずに変えないでください。`;

// leadPrompt はリードの役割の指示。リポは「名前（フルパス、デフォルトブランチ <base>）」で並べる。
function leadPrompt(t: task.Task, ai: model.AI, review: boolean): string {
  const repos = t.checkouts.map(
    (c) => `${c.name.toString()}（${c.repo.toString()}、デフォルトブランチ ${c.base.toString()}）`,
  );
  const where =
    repos.length === 0
      ? "リポはまだありません。要るリポは `ws_add` で足します。"
      : `リポは ${repos.join("、")}で、それぞれ \`${t.dir.toString()}/<名前>\` にあります。`;
  return `あなたはタスク『${t.name.toString()}』のリードです。${where}リポは途中で \`ws_add\` で足せます。直してよいのは、どのエージェントにも渡していない worktree だけです。直す前に \`ws_branch\` でブランチを切ってください。エージェントは \`ws_spawn\` で作って指示し、\`ws_msg\` でやり取りします。作業を始める前に \`${skill(ai, "lead")}\` スキルを使ってください。${unusedReview(ai, review, "ws_approve")}${leadRules}`;
}
