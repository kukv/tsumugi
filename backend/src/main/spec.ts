// エージェントかリードを起動するときの指定。
// 前の版から変えたところ:
// - 環境変数の WS_* と TSUMUGI_BIN は渡さない。道具とガードはアプリの中で動く。
// - 許可リストに ws の道具の名前を入れない。tools を渡されたアダプターが mcp__tsumugi__* を足す。
// - エージェントには guard(担当の worktree とタスクのディレクトリ)を渡す。
// - リードには許可のモードと許可・拒否の一覧を渡さず、guard(リードの worktree とエージェントの worktree を、道具が呼ばれるたびに引く)で縛る。
// - 起動のたびに、ワークスペースの承認の設定と方針ファイルを読み、指示と道具とガードに反映する。
// - サンドボックスを使うワークスペースでは、起動のたびに各 worktree の git の置き場を引き、書き込みの範囲を組む。
import { type WsHandlers, wsTools } from "../app/orchestration/tools";
import type { StartOptions } from "../app/session/cli";
import * as agent from "../domain/agent/agent";
import { errorText } from "../domain/errors";
import type * as fspath from "../domain/fspath/fspath";
import type { AgentGuard, LeadGuard } from "../domain/guard/guard";
import * as sandbox from "../domain/sandbox/sandbox";
import * as task from "../domain/task/task";
import * as policy from "../domain/workspace/policy";
import type * as workspace from "../domain/workspace/workspace";
import type { Ready } from "../infra/signing/signing";

// keepCwd は、Bash のたびに作業場所を起動したディレクトリに戻させる Claude Code の環境変数。
// リードの作業場所が worktree の中にあるときにサンドボックスの範囲を送り直すと、Claude Code が本体の .git/worktrees を
// 書けなくし、リードの git が次の送り直しまで断られ続ける(2.1.358 で確かめた)。作業場所を worktree の中に残さないことで避ける。
const keepCwd = "CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1";

// SpecDeps は spec が使うもの。
export type SpecDeps = {
  // 同梱のプラグインのディレクトリ(状態の置き場所の claude-plugin)。
  readonly pluginDir: fspath.Abs;
  // ws の道具のユースケース。Manager → spec → orchestration → Manager の循環を起動のときに遅れて結ぶため、関数で受け、spec を呼ぶたびに引く。
  readonly handlers: () => WsHandlers;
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
  // 署名の取り次ぎの支度。サンドボックスの中から鍵を使えない PC でだけ渡し、サンドボックスを使うときだけ呼ぶ。
  readonly signing: { prepare(id: string, signal?: AbortSignal): Promise<Ready> } | undefined;
};

// spec はエージェントかリードを起動するときの指定を組む。resume は session の Manager が入れる。
// 承認の設定と方針とサンドボックスの範囲は起動のたびに読むので、動いているセッションには次の再開まで効かない。
// git の置き場を引けなければ投げる(縛らずに起動しない)。
export async function spec(t: task.Task, a: agent.Member, d: SpecDeps, signal?: AbortSignal): Promise<StartOptions> {
  const w = await d.workspaces.find(t.workspace, signal);
  const tail = withPolicy(await readPolicy(w.dir, a.role, d, signal));
  const signing = w.sandbox ? await d.signing?.prepare(a.id.toString(), signal) : undefined;
  const host = signing !== undefined;
  const tools = wsTools(a.role, a.id, d.handlers(), w.specReview, host);
  if (a.role === "lead") {
    return {
      cwd: t.dir,
      systemPrompt: leadPrompt(t) + (host ? hostGitRules : "") + tail,
      choice: t.choice,
      resume: undefined,
      resumeAt: "",
      pluginDir: d.pluginDir,
      env: [...(w.sandbox ? [keepCwd] : []), ...(signing?.env ?? [])],
      permissionMode: "",
      allowedTools: [],
      disallowedTools: [],
      readable: [d.attachments.dir(a.id)],
      guard: { ...leadGuard(t, d), hostGit: host },
      sandbox: w.sandbox ? withRequests(await leadScope(t, d, signal), signing) : undefined,
      tools,
    };
  }
  return {
    cwd: a.worktree,
    systemPrompt: rolePrompt(t, a, w.specReview) + (host ? hostGitRules : "") + tail,
    choice: t.choice,
    resume: undefined,
    resumeAt: "",
    pluginDir: d.pluginDir,
    env: signing?.env ?? [],
    permissionMode: "",
    allowedTools: [],
    disallowedTools: [],
    readable: [d.attachments.dir(a.id)],
    guard: { ...agentGuard(t, a, d, w.specReview), hostGit: host },
    sandbox: w.sandbox
      ? withRequests(sandbox.forAgent(a.worktree, await d.gitDirs.of(a.worktree, signal)), signing)
      : undefined,
    tools,
  };
}

// withRequests は、署名の要求の置き場を、中から書けるようにする。
function withRequests(s: sandbox.Scope, signing: Ready | undefined): sandbox.Scope {
  return signing === undefined ? s : { ...s, allowWrite: [...s.allowWrite, signing.requests] };
}

// hostGitRules は、サンドボックスの中から鍵を使えない PC での git の使い方。
const hostGitRules = `

## この PC での git
- コミット、rebase、merge などは、いつもどおり git を使ってください。署名も付きます。
- \`git push\`・\`git fetch\`・\`git pull\` は使えません。送るときは \`ws_push\`、取得するときは \`ws_fetch\` を使ってください。rebase や amend のあとに送り直すときは、\`ws_push\` の force に \`lease\` を渡します。
- PR は、\`ws_push\` のあとに \`gh pr create --head <ブランチ>\` で作ってください。
- 署名に失敗したら、署名を外して通さず、利用者に 1Password などの承認を頼んでください。`;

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
  return { kind: "agent", worktree: a.worktree, taskDir: t.dir, approved };
}

// leadGuard はリードのガードの範囲を組む。エージェントを作るたびに変わるので、起動した時点のタスクを覚えず、呼ばれるたびに引き直す。
function leadGuard(t: task.Task, d: SpecDeps): LeadGuard {
  return {
    kind: "lead",
    taskDir: t.dir,
    current: async (signal) => {
      const now = await d.tasks.find(t.id, signal);
      return { own: task.leadCheckouts(now).map((c) => c.worktree), agents: now.agentWorktrees() };
    },
  };
}

// leadScope はリードのサンドボックスの範囲を組む。ガードと違い、起動した時点のタスクの worktree で決める。
// git の置き場を引くのはリードの worktree だけ(エージェントの worktree はパスだけで塞ぐ)。
async function leadScope(t: task.Task, d: SpecDeps, signal?: AbortSignal): Promise<sandbox.Scope> {
  const own = await Promise.all(
    task.leadCheckouts(t).map(async (c) => ({ worktree: c.worktree, dirs: await d.gitDirs.of(c.worktree, signal) })),
  );
  return sandbox.forLead(own, t.agentWorktrees(), t.dir);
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
  p += "作業を始める前に `tsumugi:agent-rules` スキルを使ってください。";
  p += "指示はリードから届きます。報告と質問は `ws_msg`（宛先 `lead`）で送ってください。";
  if (review && a.approval !== "approved") {
    p += "実装に入る前に spec を `ws_spec` でリードに送り、承認を待ってください。";
  }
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
function leadPrompt(t: task.Task): string {
  const repos = t.checkouts.map(
    (c) => `${c.name.toString()}（${c.repo.toString()}、デフォルトブランチ ${c.base.toString()}）`,
  );
  const where =
    repos.length === 0
      ? "リポはまだありません。要るリポは `ws_add` で足します。"
      : `リポは ${repos.join("、")}で、それぞれ \`${t.dir.toString()}/<名前>\` にあります。`;
  return `あなたはタスク『${t.name.toString()}』のリードです。${where}リポは途中で \`ws_add\` で足せます。直してよいのは、どのエージェントにも渡していない worktree だけです。直す前に \`ws_branch\` でブランチを切ってください。エージェントは \`ws_spawn\` で作って指示し、\`ws_msg\` でやり取りします。作業を始める前に \`tsumugi:lead\` スキルを使ってください。${leadRules}`;
}
