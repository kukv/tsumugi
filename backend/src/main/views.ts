// app と domain の値を画面向けの型(rpc/views.ts)に詰め替える(Go の internal/desktop/views.go の変換に当たる)。
// 一覧は空でも [] にする(JSON で null にならないように)。
import * as agent from "../domain/agent/agent";
import type * as command from "../domain/command/command";
import type * as fspath from "../domain/fspath/fspath";
import type { Maybe } from "../domain/maybe";
import * as outcome from "../domain/outcome/outcome";
import * as repo from "../domain/repo/repo";
import { trimSpace } from "../domain/strings";
import type * as task from "../domain/task/task";
import type * as timeline from "../domain/timeline/timeline";
import type * as workspace from "../domain/workspace/workspace";
import type {
  AnswerInput,
  BlockerView,
  ChangesView,
  CommandView,
  ItemView,
  PullRequestView,
  QuestionView,
  RepoOptionView,
  TaskView,
  WorkspaceView,
} from "../rpc/views";

// treeView はワークスペースごとに、そこに属するタスクを ts の順で並べる。roots はリポジトリの置き場所(見出しに使う)。
export function treeView(
  ws: readonly workspace.Workspace[],
  ts: readonly task.Task[],
  status: (id: agent.ID) => agent.Status,
  roots: readonly fspath.Abs[],
): WorkspaceView[] {
  return ws.map((w) => ({
    name: w.name.toString(),
    dir: w.dir.toString(),
    repos: w.repos.map((r) => r.toString()),
    tasks: ts.filter((t) => t.workspace.equals(w.name)).map((t) => taskView(t, status, roots)),
  }));
}

export function taskView(t: task.Task, status: (id: agent.ID) => agent.Status, roots: readonly fspath.Abs[]): TaskView {
  const agents = t.members().map((a) => {
    // オーケストレーターのリポは空の値なので、見出しもパスも空にする
    const isAgent = agent.isAgent(a.role);
    return {
      id: a.id.toString(),
      role: a.role,
      name: a.name.toString(),
      repo: isAgent ? repo.label(a.repo, roots) : "",
      repoPath: isAgent ? a.repo.toString() : "",
      branch: a.branch.toString(),
      worktree: a.worktree.toString(),
      status: status(a.id),
    };
  });
  return {
    id: t.id.toString(),
    name: t.name.toString(),
    title: t.displayName(),
    workspace: t.workspace.toString(),
    solo: t.isSolo(),
    agents,
  };
}

// rawJSON は JSON として読んだ値を JSON の文字列に戻す。無い(null)ときは ""(Go の空の json.RawMessage)。
function rawJSON(v: unknown): string {
  return v === null || v === undefined ? "" : JSON.stringify(v);
}

export function itemViews(items: readonly timeline.Item[]): ItemView[] {
  return items.map((it) => ({
    kind: it.kind,
    // Go の RFC3339Nano と違い、UTC でミリ秒まで書く。画面は Date で読むので、どちらでも同じ時刻になる
    at: it.at.toISOString(),
    role: it.role,
    text: it.text,
    from: it.from,
    to: it.to,
    outgoing: it.isOutgoing(),
    requestId: it.requestID,
    toolName: it.toolName,
    input: rawJSON(it.input),
    permission: it.permission,
    tools: it.tools.map((tl) => ({
      id: tl.id,
      name: tl.name,
      label: tl.label(),
      input: rawJSON(tl.input),
      output: tl.output,
      isError: tl.isError,
      done: tl.done,
      peer: tl.peer,
      text: tl.text,
    })),
    questions: questionViews(it.questions, it.answers),
    failure: it.failure,
  }));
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

export function blockerViews(bs: readonly task.Blocker[]): BlockerView[] {
  return bs.map((b) => ({
    agent: b.name.toString(),
    worktree: b.worktree.toString(),
    uncommitted: [...b.dirtiness.uncommitted],
    unpushed: b.dirtiness.unpushed,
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

// 中身の無い PR(Go の PullRequestView{})。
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
// pr は app の outcome.Service.pullRequest が返す Maybe(Go は PR が無ければゼロ値)。
export function pullRequestView(pr: Maybe<outcome.PullRequest>, presence: outcome.Presence): PullRequestView {
  if (outcome.isNotHosted(presence)) {
    return { ...noPullRequest, notHosted: true };
  }
  if (!outcome.isPresent(presence) || !pr.ok) {
    return { ...noPullRequest };
  }
  const p = pr.value;
  return {
    ...noPullRequest,
    exists: true,
    number: p.number,
    url: p.url,
    title: p.title,
    state: p.state,
    review: p.review,
    ci: p.ci,
  };
}
