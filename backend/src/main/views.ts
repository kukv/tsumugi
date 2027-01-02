// app と domain の値を画面向けの型(rpc/views.ts)に詰め替える。
// 一覧は空でも [] にする(JSON で null にならないように)。
import type { Status as RemoteStatus } from "../app/remote/service";
import type * as activity from "../domain/activity/activity";
import * as agent from "../domain/agent/agent";
import type * as attachment from "../domain/attachment/attachment";
import type * as command from "../domain/command/command";
import type * as fspath from "../domain/fspath/fspath";
import type * as model from "../domain/model/model";
import * as outcome from "../domain/outcome/outcome";
import type * as remote from "../domain/remote/remote";
import * as repo from "../domain/repo/repo";
import type * as settings from "../domain/settings/settings";
import { trimSpace } from "../domain/strings";
import * as task from "../domain/task/task";
import * as timeline from "../domain/timeline/timeline";
import type * as usage from "../domain/usage/usage";
import * as work from "../domain/work/work";
import * as workspace from "../domain/workspace/workspace";
import type {
  ActivityView,
  AgentView,
  AgentRemainsView,
  AISettingsView,
  AIUseView,
  AnswerInput,
  AttachmentView,
  BlockerView,
  ChangesView,
  ChoiceView,
  CommandView,
  ContextUsageView,
  CurrentWorkView,
  GroupView,
  ItemView,
  ModelView,
  PlanUsageView,
  PullRequestView,
  QuestionView,
  RemoteTimelineView,
  RemoteView,
  RemoteWorkspaceView,
  RepoOptionView,
  SpawnChoiceView,
  TaskView,
  ToolView,
  WindowView,
  WorkspaceView,
} from "../rpc/views";

// treeView はワークスペースごとに、そこに属するタスクを ts の順で並べる。roots はリポジトリの置き場所(見出しに使う)。
export function treeView(
  ws: readonly workspace.Workspace[],
  ts: readonly task.Task[],
  status: (id: agent.ID) => agent.Status,
  roots: readonly fspath.Abs[],
): WorkspaceView[] {
  return ws.map((w) => {
    const groups = w.groups.map(groupView);
    const ids = new Set(groups.map((g) => g.id));
    const views = (archived: boolean) =>
      ts
        .filter((t) => t.workspace.equals(w.name) && t.archived === archived)
        .map((t) => {
          const groupId = t.group?.toString() ?? "";
          return taskView(t, status, roots, ids.has(groupId) ? groupId : "");
        });
    return {
      name: w.name.toString(),
      title: workspace.displayName(w),
      dir: w.dir.toString(),
      repos: w.repos.map((r) => r.toString()),
      specReview: w.specReview,
      sandbox: w.sandbox,
      groups,
      tasks: views(false),
      archivedTasks: views(true),
    };
  });
}

export function groupView(g: workspace.Group): GroupView {
  return { id: g.id.toString(), title: g.title.toString() };
}

export function currentWorkViews(works: ReadonlyMap<string, timeline.CurrentWork>): CurrentWorkView[] {
  return Array.from(works, ([agentId, { text, detail }]) => ({ agentId, text, detail }));
}

function choiceView(c: model.Choice): ChoiceView {
  return { ai: c.ai, model: c.model?.toString() ?? "", effort: c.effort };
}

function spawnChoiceView(c: model.SpawnChoice): SpawnChoiceView {
  return c === "auto" ? { ai: "auto", model: "", effort: "" } : choiceView(c);
}

export function aiSettingsView(s: settings.AISettings): AISettingsView {
  const use = (u: settings.AIUse): AIUseView => ({
    enabled: u.enabled,
    model: u.model?.toString() ?? "",
    effort: u.effort,
    kinds: work.byKind((k) => ({ model: u.kinds[k].model?.toString() ?? "", effort: u.kinds[k].effort })),
  });
  return {
    claude: use(s.claude),
    openai: use(s.openai),
    lead: choiceView(s.lead),
    agent: spawnChoiceView(s.agent),
    preferred: s.preferred,
    threshold: s.threshold,
  };
}

export function taskView(
  t: task.Task,
  status: (id: agent.ID) => agent.Status,
  roots: readonly fspath.Abs[],
  groupId = t.group?.toString() ?? "",
): TaskView {
  const agents = t.members().map((a): AgentView => {
    // リードはリポとブランチを持たないので、空にする
    const isAgent = a.role === "agent";
    return {
      id: a.id.toString(),
      role: a.role,
      name: a.name.toString(),
      title: a.displayName(),
      repo: isAgent ? repo.label(a.repo, roots) : "",
      repoPath: isAgent ? a.repo.toString() : "",
      branch: isAgent ? (a.branch?.toString() ?? "") : "",
      worktree: a.worktree.toString(),
      status: status(a.id),
      closed: isAgent && a.closed,
      started: agent.isStarted(a, status(a.id)),
      choice: choiceView(a.choice),
    };
  });
  return {
    id: t.id.toString(),
    name: t.name.toString(),
    title: t.displayName(),
    workspace: t.workspace.toString(),
    groupId,
    spawnChoice: spawnChoiceView(t.spawnChoice),
    agents,
    outcomes: task.branchedWorktrees(t).map((w) => ({
      agentId: w.owner.id.toString(),
      worktree: w.name.toString(),
      branch: w.branch.toString(),
      lead: w.owner.role === "lead",
      closed: w.owner.role === "agent" && w.owner.closed,
    })),
  };
}

// rawJSON は JSON として読んだ値を JSON の文字列に戻す。無い(null)ときは ""。
function rawJSON(v: unknown): string {
  return v === null || v === undefined ? "" : JSON.stringify(v);
}

export function itemViews(items: readonly timeline.Item[]): ItemView[] {
  return items.map(itemView);
}

// blankItem は、どの項目も空の ItemView。
function blankItem(kind: ItemView["kind"], at: Date): ItemView {
  return {
    kind,
    // UTC でミリ秒まで書く。画面は Date で読む
    at: at.toISOString(),
    role: "",
    text: "",
    from: "",
    to: "",
    outgoing: false,
    requestId: "",
    toolName: "",
    input: "",
    permission: "",
    tools: [],
    questions: [],
    failure: "",
    messageId: "",
    rewritable: false,
    via: "",
    attachments: [],
  };
}

// itemView は項目を画面の形にする。その種類に無い項目は、空の値で埋める。
function itemView(it: timeline.Item): ItemView {
  const blank = blankItem(it.kind, it.at);
  switch (it.kind) {
    case "message":
      return {
        ...blank,
        role: it.role ?? "",
        text: it.text,
        from: it.from ?? "",
        to: it.to ?? "",
        outgoing: timeline.isOutgoing(it),
        failure: it.failure ?? "",
        messageId: it.messageID ?? "",
        rewritable: it.rewritable,
        via: it.via ?? "",
        attachments: (it.attachments ?? []).map(attachmentView),
      };
    case "work":
      return { ...blank, tools: it.tools.map(toolView) };
    case "permission":
      return { ...blank, ...requestView(it) };
    case "question":
      return { ...blank, ...requestView(it), questions: questionViews(it.questions, it.answers ?? new Map()) };
    case "error":
      return { ...blank, text: it.text };
    case "compacted":
    case "cleared":
      return blank;
    default:
      return it satisfies never;
  }
}

function requestView(
  it: timeline.PermissionItem | timeline.QuestionItem,
): Pick<ItemView, "requestId" | "toolName" | "input" | "permission"> {
  return { requestId: it.requestID, toolName: it.toolName, input: rawJSON(it.input), permission: it.permission };
}

function toolView(tl: timeline.Tool): ToolView {
  return {
    id: tl.id,
    name: tl.name,
    label: tl.label(),
    input: rawJSON(tl.input),
    output: tl.output,
    isError: tl.isError,
    done: tl.done,
    peer: tl.peer,
    text: tl.text,
  };
}

export function attachmentView(f: attachment.Attachment): AttachmentView {
  return { id: f.id.toString(), name: f.name.toString(), size: f.size, image: f.isImage() };
}

export function modelViews(ms: readonly model.Option[]): ModelView[] {
  return ms.map((m) => ({ id: m.id?.toString() ?? "", name: m.name, efforts: [...m.efforts] }));
}

export function commandViews(cmds: readonly command.Command[]): CommandView[] {
  return cmds.map((c) => ({ name: c.name, description: c.description, argumentHint: c.argumentHint }));
}

function questionViews(qs: readonly timeline.Question[], answers: ReadonlyMap<string, string>): QuestionView[] {
  return qs.map((q) => ({
    text: q.text,
    header: q.header,
    multiSelect: q.multiSelect,
    options: q.options.map((o) => ({ label: o.label, description: o.description })),
    answer: answers.get(q.text) ?? "",
  }));
}

// answerMap は画面の答えを、CLI に返す形(質問の文 → 答え)にする。
// 選んだ選択肢は ", " でつなぎ、「その他」に書いた文があれば後ろに足す(選択肢を選んでいなければその文だけ)。
export function answerMap(input: readonly AnswerInput[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const a of input) {
    const parts = [...a.labels];
    const other = trimSpace(a.other);
    if (other !== "") parts.push(other);
    out.set(a.question, parts.join(", "));
  }
  return out;
}

export function remainsViews(rs: readonly task.Remains[]): AgentRemainsView[] {
  return rs.map((r) => ({
    agentId: r.agent.id.toString(),
    uncommitted: [...r.dirtiness.uncommitted],
    unpushed: r.dirtiness.unpushed,
    submodules: r.dirtiness.submodules,
    disposable: task.isDisposable(r),
  }));
}

export function blockerViews(bs: readonly task.Blocker[]): BlockerView[] {
  return bs.map((b) => ({
    agent: b.name.toString(),
    worktree: b.worktree.toString(),
    uncommitted: [...b.dirtiness.uncommitted],
    unpushed: b.dirtiness.unpushed,
    submodules: b.dirtiness.submodules,
  }));
}

export function repoOptionViews(cs: readonly repo.Candidate[], roots: readonly fspath.Abs[]): RepoOptionView[] {
  return cs.map((c) => ({
    path: c.dir.toString(),
    name: c.dir.base(),
    label: c.label(roots),
    problem: repo.message(c.problem),
  }));
}

export function changesView(c: outcome.Changes): ChangesView {
  return {
    files: c.files,
    added: c.added,
    deleted: c.deleted,
    uncommitted: c.uncommitted,
    canOpenPullRequest: c.canOpenPullRequest(),
  };
}

// 中身の無い PR。
const noPullRequest: PullRequestView = {
  exists: false,
  notHosted: false,
  number: 0,
  url: "",
  title: "",
  state: "",
  review: "",
  ci: "",
};

// pullRequestView は PR があるときだけ中身を詰める。GitHub のリポジトリでなければ notHosted を立てる。
// pr は app の outcome.Service.pullRequest が返す PR。無ければ undefined。
export function pullRequestView(pr: outcome.PullRequest | undefined, presence: outcome.Presence): PullRequestView {
  if (presence === "not_hosted") {
    return { ...noPullRequest, notHosted: true };
  }
  if (presence !== "present" || pr === undefined) {
    return { ...noPullRequest };
  }
  return {
    ...noPullRequest,
    exists: true,
    number: pr.number,
    url: pr.url,
    title: pr.title,
    state: pr.state,
    review: pr.review,
    ci: pr.ci,
  };
}

// 使用率を並べる順。
const planOrder: readonly model.AI[] = ["claude", "openai"];

// planUsageViews は AI ごとのプランの使用率を、決まった順で画面向けにする。枠が無い AI は入れない。
export function planUsageViews(ps: usage.Plans): PlanUsageView[] {
  return planOrder.flatMap((ai) => {
    const p = ps.get(ai);
    if (p === undefined || p.windows.length === 0) return [];
    return [{ ai, windows: p.windows.map(windowView), takenAt: p.takenAt.toISOString() }];
  });
}

function windowView(w: usage.Window): WindowView {
  return { name: w.name(), percent: w.percent, resetsAt: w.resetsAt?.toISOString() ?? "" };
}

// activityViews は動かしているものを画面向けにする。
export function activityViews(as: readonly activity.Activity[]): ActivityView[] {
  return as.map((a) => ({ ...a, detail: a.detail ?? "" }));
}

// contextUsageView はコンテキストの使用率を画面向けにする。値が無ければ known が false。
export function contextUsageView(c: usage.Context | undefined): ContextUsageView {
  if (c === undefined) return { known: false, percent: 0, tokens: 0, maxTokens: 0, high: false };
  return { known: true, percent: c.percent, tokens: c.tokens, maxTokens: c.maxTokens, high: c.isHigh() };
}

// remoteView はリモート接続の状態を画面向けにする。コードが無ければ "" に、
// アドレス、要求、確認番号、理由が無ければ null にする。
export function remoteView(s: RemoteStatus): RemoteView {
  return {
    code: s.code ?? "",
    addresses: s.addresses.map(({ name, address }) => ({ name, address })),
    peers: s.peers.map((p) => ({
      id: p.fingerprint,
      name: p.name,
      number: p.number,
      address: p.address ?? null,
      connected: p.connected,
      problem: p.problem ?? null,
      canListTasks: p.canListTasks,
      canReadTimeline: p.canReadTimeline,
      canSend: p.canSend,
      acceptsSend: p.acceptsSend,
    })),
    request: s.request === undefined ? null : { ...s.request },
    waitingNumber: s.waitingNumber ?? null,
    blocked: s.blocked ?? null,
    listenError: s.listenError ?? null,
    canRenewKey: s.canRenewKey,
  };
}

// remoteWorkspaceViews はつないだ相手のタスクの一覧を画面向けにする。
// 相手から届いた値なので、項目は 1 つずつ選んで詰める。
export function remoteWorkspaceViews(ws: readonly remote.SharedWorkspace[]): RemoteWorkspaceView[] {
  return ws.map((w) => ({
    title: w.title,
    tasks: w.tasks.map((t) => ({
      id: t.id,
      title: t.title,
      agents: t.agents.map((a) => ({
        id: a.id,
        role: a.role,
        status: a.status,
        closed: a.closed,
        name: a.name ?? "",
        title: a.title ?? "",
      })),
    })),
  }));
}

// remoteTimelineView はつないだ相手の会話を画面向けにする。相手から届いた値なので、項目は 1 つずつ選んで詰める。
export function remoteTimelineView(t: remote.SharedTimeline): RemoteTimelineView {
  return { omitted: t.omitted, items: t.items.map(sharedItemView) };
}

function sharedItemView(it: remote.SharedItem): ItemView {
  const blank = blankItem(it.kind, it.at);
  switch (it.kind) {
    case "message":
      return {
        ...blank,
        role: it.role ?? "",
        text: it.text,
        from: it.from ?? "",
        to: it.to ?? "",
        // 手元の会話と同じ決め方にする
        outgoing: timeline.isOutgoing({
          kind: "message",
          at: it.at,
          role: it.role,
          text: it.text,
          rewritable: false,
          ...(it.from !== undefined && { from: it.from }),
        }),
        failure: it.failure ?? "",
        // 名前は相手が渡さないので、決まった文にする
        via: it.via === true ? "別の PC" : "",
        attachments: it.attachments.map((name) => ({ id: "", name, size: 0, image: false })),
      };
    case "work":
      return {
        ...blank,
        // id は画面の一覧の key に使うので、並びの番号にする
        tools: it.tools.map((t, i) => ({
          id: String(i),
          name: t.name,
          label: t.label,
          input: t.input,
          output: t.output,
          isError: t.isError,
          done: t.done,
          peer: t.peer,
          text: t.text,
        })),
      };
    case "permission":
      return { ...blank, toolName: it.toolName, input: it.input, permission: it.status };
    case "question":
      return {
        ...blank,
        permission: it.status,
        questions: it.questions.map((q) => ({
          text: q.text,
          header: q.header,
          multiSelect: q.multiSelect,
          options: q.options.map((o) => ({ label: o.label, description: o.description })),
          answer: q.answer ?? "",
        })),
      };
    case "error":
      return { ...blank, text: it.text };
    case "compacted":
    case "cleared":
    case "unsupported":
      return blank;
    default:
      return it satisfies never;
  }
}
