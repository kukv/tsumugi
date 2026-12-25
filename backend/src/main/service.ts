// 画面から呼べるメソッドを持つサービス。
// メソッドは画面から来た文字列を値オブジェクトにし、app を呼び、画面向けの型に詰めるだけにする。
// エラーはそのまま投げ、code への変換は errors.ts の marshalError に任せる。
// 前の版から変えたところ:
// - 終了の片づけはサービスに置かず、shutdown.ts に置く(ws のソケットは無い)。
// - openUrl を足す(前の版は画面が直に URL を開いていた)。
// - Electrobun に触れるもの(フォルダ選びのダイアログと、URL を開くこと)は Deps の関数で受ける(main/ で electrobun を import してよいのは electrobun.ts と index.ts だけ)。
import type { Watcher } from "../app/attention/watcher";
import { errorText } from "../app/internal/errors";
import { HandoffError } from "../app/orchestration/handoff";
import type { Service as OrchestrationService } from "../app/orchestration/service";
import type { Service as OutcomeService } from "../app/outcome/service";
import type { Manager } from "../app/session/manager";
import type { Service as SettingsService } from "../app/settings/service";
import type { CreateInput, RepoChoice, Service as TaskService } from "../app/task/service";
import type { Service as WorkspaceService } from "../app/workspace/service";
import * as agent from "../domain/agent/agent";
import * as branch from "../domain/branch/branch";
import { findError, quote, ValidationError } from "../domain/errors";
import * as fspath from "../domain/fspath/fspath";
import * as repo from "../domain/repo/repo";
import * as settings from "../domain/settings/settings";
import { trimSpace } from "../domain/strings";
import * as task from "../domain/task/task";
import * as workspace from "../domain/workspace/workspace";
import type {
  AnswerInput,
  BlockerView,
  ChangesView,
  CommandView,
  ContextUsageView,
  CreateTaskInput,
  ItemView,
  LocationsInput,
  LocationView,
  PlanUsageView,
  PromoteResultView,
  PromoteTaskInput,
  PullRequestView,
  RepoInput,
  RepoOptionView,
  SettingsView,
  TaskView,
  WorkspaceClosedView,
  WorkspaceView,
} from "../rpc/views";
import {
  answerMap,
  blockerViews,
  changesView,
  commandViews,
  contextUsageView,
  itemViews,
  planUsageView,
  pullRequestView,
  repoOptionViews,
  taskView,
  treeView,
} from "./views";

// Deps はサービスが使うユースケース。
// warnings は起動時に集めた警告(画面の帯に出す)。list は集めた警告、ready は版の確かめが終わると解決する(reject しない)。
// 版の確かめは窓を出したあとまで続くので、list にはそのあいだも足される。
// countRepos はフォルダがあるかと、その下のリポジトリの数を返す(infra/reposcan の count)。
// suggestedRepoRoot はリポジトリの置き場所の候補として出す ghq root(分からなければ空の値)。
// pickFolder はフォルダを選ぶダイアログを出し、選んだパスを返す(取り消したら空の配列)。
// openExternal は URL を既定のブラウザで開き、開けたかを返す。
export type Deps = {
  readonly workspaces: WorkspaceService;
  readonly tasks: TaskService;
  readonly sessions: Manager;
  readonly orchestration: OrchestrationService;
  readonly outcomes: OutcomeService;
  readonly settings: SettingsService;
  readonly attention: Watcher;
  readonly warnings: { readonly list: readonly string[]; readonly ready: Promise<void> };
  readonly countRepos: (root: fspath.Abs) => Promise<{ exists: boolean; repos: number }>;
  readonly suggestedRepoRoot: fspath.Abs;
  readonly pickFolder: () => Promise<string[]>;
  readonly openExternal: (url: string) => boolean;
};

// 空の agent.ID(setViewing で「どの会話も出していない」ときに渡す。ok が false なので使われない)。
const noAgent = agent.parseID("00000000-0000-0000-0000-000000000000");

// openUrl が開いてよい URL の種類。
const openableProtocols = ["http:", "https:"];

export class Service {
  private readonly d: Deps;

  constructor(d: Deps) {
    this.d = d;
  }

  // tree はワークスペースと、その中のタスクとエージェント(いまの状態つき)を返す。
  async tree(): Promise<WorkspaceView[]> {
    const ws = await this.d.workspaces.list();
    const ts = await this.d.tasks.list();
    const roots = await this.repoRoots();
    return treeView(ws, ts, (id) => this.d.sessions.status(id), roots);
  }

  // repoRoots は今の設定のリポジトリの置き場所を返す(見出しに使う。置き場所を変えても古い見出しが残らないよう毎回読む)。
  private async repoRoots(): Promise<readonly fspath.Abs[]> {
    const st = await this.d.settings.get();
    return st.locations.repoRoots;
  }

  // rootsOrNone は repoRoots と同じだが、読めなければログに残して空を返す(見出しは絶対パスになる)。
  // 作る・昇格するのは済んだあとなので、見出しのためだけに失敗にしない(やり直すと二重に作るため)。
  private async rootsOrNone(): Promise<readonly fspath.Abs[]> {
    try {
      return await this.repoRoots();
    } catch (e) {
      console.error("見出しに使う設定を読めません", { err: errorText(e) });
      return [];
    }
  }

  // warnings は起動時に集めた警告を返す(写しを返すので、受け取った側が変えても元は変わらない)。
  // 画面は 1 回しか取りにこないので、版の確かめが終わるのを待ってから返す。
  async warnings(): Promise<string[]> {
    await this.d.warnings.ready;
    return [...this.d.warnings.list];
  }

  // repos はリポジトリの置き場所の下で見つかったリポジトリを、選べないものも理由つきで返す。置き場所が決まる前は空。
  async repos(): Promise<RepoOptionView[]> {
    const cs = await this.d.workspaces.repos();
    const roots = await this.repoRoots();
    return repoOptionViews(cs, roots);
  }

  async createWorkspace(name: string): Promise<void> {
    const n = workspace.newName(name);
    await this.d.workspaces.create(n);
  }

  // closeWorkspace はワークスペースを閉じる。中にタスクが残っていれば ConflictError(閉じない)。画面は先に、タスクごとに closeTask を呼ぶ。
  // removeDir のとき、ディレクトリの中がリンクと空の tasks/ だけなら消す。
  // ほかのファイルがあって消さなかったときは、dirKept を true にして dir にそのパスを入れる。
  async closeWorkspace(name: string, removeDir: boolean): Promise<WorkspaceClosedView> {
    const n = workspace.newName(name);
    const w = await this.d.workspaces.find(n);
    const dirKept = await this.d.workspaces.close(n, removeDir);
    return { dirKept, dir: dirKept ? w.dir.toString() : "" };
  }

  // createTask はタスクを作る。リポが 1 つならソロ、2 つ以上ならオーケストレーターのいるタスクになる。
  // 作れたら、firstMessage が空でなければ、ソロならエージェントに、そうでなければオーケストレーターに送る。
  async createTask(input: CreateTaskInput): Promise<TaskView> {
    const ci = createInput(input);
    const t = await this.d.tasks.create(ci);
    if (input.firstMessage !== "") {
      // members の先頭は、ソロならエージェント、そうでなければオーケストレーター
      const first = t.members()[0];
      if (first === undefined) throw new Error("作ったタスクにエージェントがいません");
      await this.d.sessions.send(first.id, input.firstMessage);
    }
    return taskView(t, (id) => this.d.sessions.status(id), await this.rootsOrNone());
  }

  // promoteTask はソロのタスクを、オーケストレーターのいるタスクに昇格する。足すリポは 0 個でもよい。
  // 昇格できたら、オーケストレーターに引き継ぎと最初の指示(空なら送らない)を届ける。
  // 引き継ぎを届けられなくても昇格は取り消せない(もう一度昇格できない)ので、投げずに、その旨を warning に入れて返す。
  // エラーにすると、ダイアログが開いたまま残り、もう一度押すと「もうオーケストレーターがいます」になるため。
  async promoteTask(input: PromoteTaskInput): Promise<PromoteResultView> {
    const id = task.parseID(input.taskId);
    const repos = repoChoices(input.repos);
    const t = await this.d.tasks.promote({ task: id, repos });
    let warning = "";
    try {
      await this.d.orchestration.handoff(t, trimSpace(input.firstMessage));
    } catch (e) {
      console.error("昇格したタスクに引き継げませんでした", { task: t.id.toString(), err: errorText(e) });
      warning = handoffWarning(e);
    }
    return { task: taskView(t, (aid) => this.d.sessions.status(aid), await this.rootsOrNone()), warning };
  }

  // renameTask はタスクの表示名を変える(ブランチ名と作業ディレクトリは変えない)。前後の空白は落とす。
  // 空(空白だけ)なら表示名を消し、作ったときのタスク名の表示に戻す。制御文字と長すぎる名前は ValidationError。
  // 保存のあと taskChanged を送る。
  async renameTask(taskId: string, title: string): Promise<void> {
    const id = task.parseID(taskId);
    const t = task.newTitle(title);
    await this.d.tasks.rename(id, t);
  }

  // timeline はエージェントの時系列を画面の項目に組んで返す。
  async timeline(agentId: string): Promise<ItemView[]> {
    const id = agent.parseID(agentId);
    return itemViews(await this.d.sessions.timeline(id));
  }

  // commands はエージェントで使えるスラッシュコマンドとスキルを返す。自分の一覧が無ければ最後に取れた一覧、それも無ければ空。
  // エラーになるのは ID の形が悪いときだけ。
  async commands(agentId: string): Promise<CommandView[]> {
    const id = agent.parseID(agentId);
    return commandViews(await this.d.sessions.commands(id));
  }

  // planUsage はプランの使用率を返す。取り直せなければ最後に取れた値、一度も取れていなければ known が false。
  async planUsage(): Promise<PlanUsageView> {
    return planUsageView(await this.d.sessions.planUsage());
  }

  // contextUsage はエージェント(かオーケストレーター)のコンテキストの使用率を返す。
  // 止まっていれば最後に取れた値、一度も取れていなければ known が false。
  async contextUsage(agentId: string): Promise<ContextUsageView> {
    const id = agent.parseID(agentId);
    return contextUsageView(await this.d.sessions.contextUsage(id));
  }

  // send は利用者が書いたメッセージをエージェント(かオーケストレーター)に送る。
  // オーケストレーターのいるタスクのエージェントに送ったときは、オーケストレーターにも知らせる。
  async send(agentId: string, text: string): Promise<void> {
    const id = agent.parseID(agentId);
    await this.d.orchestration.sendFromUser(id, text);
  }

  async interrupt(agentId: string): Promise<void> {
    const id = agent.parseID(agentId);
    await this.d.sessions.interrupt(id);
  }

  async respondPermission(agentId: string, requestId: string, allow: boolean): Promise<void> {
    const id = agent.parseID(agentId);
    await this.d.sessions.respondPermission(id, requestId, allow);
  }

  // answerQuestion は待っている質問(AskUserQuestion)に答える。答えないときは respondPermission で拒否する。
  async answerQuestion(agentId: string, requestId: string, answers: readonly AnswerInput[]): Promise<void> {
    const id = agent.parseID(agentId);
    await this.d.sessions.answerQuestion(id, requestId, answerMap(answers));
  }

  // setViewing は画面が出している会話を伝える。空なら、どの会話も出していない。見ている会話の返事待ちは通知しない。
  async setViewing(agentId: string): Promise<void> {
    if (agentId === "") {
      this.d.attention.setViewing(noAgent, false);
      return;
    }
    const id = agent.parseID(agentId);
    this.d.attention.setViewing(id, true);
  }

  // changes / pullRequest / createPullRequest は成果欄のメソッド。
  // どれも、オーケストレーターの ID か、まだブランチの無いエージェントの ID なら ConflictError。

  // changes はエージェントのブランチの、origin/<base> からのコミット済みの差分の量と、未コミットのファイルの数を返す(fetch はしない)。
  async changes(agentId: string): Promise<ChangesView> {
    const id = agent.parseID(agentId);
    return changesView(await this.d.outcomes.changes(id));
  }

  // pullRequest はエージェントのブランチの PR と、レビューと CI の状況を返す。無ければエラーにせず exists が false。
  // エージェントを作るより前の PR は無いものとして扱う(domain の outcome.pick が選ぶ)。
  // GitHub のリポジトリでなければ、エラーにせず notHosted が true(exists は false)。
  async pullRequest(agentId: string): Promise<PullRequestView> {
    const id = agent.parseID(agentId);
    const { pr, presence } = await this.d.outcomes.pullRequest(id);
    return pullRequestView(pr, presence);
  }

  // createPullRequest はエージェントのブランチを push して PR を作る。
  // 進んだコミットが無い、PR がもうある(マージ済みと閉じたものも含む)、GitHub のリポジトリでない、のどれかなら push せずに ConflictError。
  // 確かめたあとにコミットが消えたときも ConflictError だが、ブランチは push 済みのまま残る。
  // イベントは出さないので、画面が取り直す。
  async createPullRequest(agentId: string): Promise<void> {
    const id = agent.parseID(agentId);
    await this.d.outcomes.createPullRequest(id);
  }

  // checkClose はタスクを閉じるのを妨げる worktree(未コミット・未 push があるもの)を返す。
  async checkClose(taskId: string): Promise<BlockerView[]> {
    const id = task.parseID(taskId);
    return blockerViews(await this.d.tasks.checkClose(id));
  }

  async closeTask(taskId: string): Promise<void> {
    const id = task.parseID(taskId);
    await this.d.tasks.close(id);
  }

  async settings(): Promise<SettingsView> {
    const st = await this.d.settings.get();
    return {
      repoRoots: st.locations.repoRoots.map((r) => r.toString()),
      workspaceRoot: st.locations.workspaceRoot.toString(),
      ready: st.ready(),
    };
  }

  // saveLocations はワークスペースの置き場所を作ってから、リポジトリとワークスペースの置き場所を保存し、まだなら既存のワークスペースを取り込む。
  // 取り込みは .git のあるフォルダをワークスペースにしない(infra/workspacedir)。
  // ワークスペースの置き場所の中にリポジトリがあるかは画面だけが確かめ、ここでは見ない。
  async saveLocations(input: LocationsInput): Promise<void> {
    const roots = input.repoRoots.map((raw) => fspath.newAbs(raw));
    // 空ならゼロ値のまま(newLocations が入力の誤りにする)
    const wsRoot = input.workspaceRoot === "" ? fspath.zeroAbs : fspath.newAbs(input.workspaceRoot);
    const l = settings.newLocations(roots, wsRoot);
    await this.d.settings.saveLocations(l);
    await this.d.workspaces.importOnce();
  }

  // checkLocation は置き場所の候補のフォルダがあるかと、その下のリポジトリの数を返す。無いフォルダは投げない。
  async checkLocation(path: string): Promise<LocationView> {
    const root = fspath.newAbs(path);
    const { exists, repos } = await this.d.countRepos(root);
    return { exists, repos };
  }

  // suggestedRepoRoot はリポジトリの置き場所の候補(ghq root)を返す。分からなければ空。
  suggestedRepoRoot(): string {
    return this.d.suggestedRepoRoot.toString();
  }

  // pickFolder はフォルダを選ぶダイアログを出し、選んだフォルダの絶対パスを返す。取り消したら空。
  async pickFolder(): Promise<string> {
    const picked = await this.d.pickFolder();
    return picked[0] ?? "";
  }

  // openUrl は url を既定のブラウザで開く。http と https のほかは、ほかのアプリやファイルを開けるので断る。
  async openUrl(url: string): Promise<void> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch (cause) {
      throw new ValidationError(`URL ${quote(url)} が正しくありません`, { cause });
    }
    if (!openableProtocols.includes(parsed.protocol)) {
      throw new ValidationError(`URL ${quote(url)} は開けません。http か https だけを開けます`);
    }
    // 確かめた URL と開く URL を同じにするため、読んだ結果を渡す
    if (!this.d.openExternal(parsed.href)) {
      throw new Error(`URL ${quote(url)} を開けませんでした`);
    }
  }
}

// createInput は画面の入力を値オブジェクトにする。base が空なら空の値(デフォルトブランチを使う)のまま。
export function createInput(input: CreateTaskInput): CreateInput {
  const ws = workspace.newName(input.workspace);
  const name = task.newName(input.name);
  const repos = repoChoices(input.repos);
  return { workspace: ws, name, repos };
}

// repoChoices は画面で選んだリポを値オブジェクトにする。base が空なら空の値(デフォルトブランチを使う)のまま。
function repoChoices(input: readonly RepoInput[]): RepoChoice[] {
  return input.map((ri) => ({
    repo: repo.newPath(ri.repo),
    base: ri.base === "" ? branch.zeroName : branch.newName(ri.base),
  }));
}

// handoffWarning は引き継ぎの失敗を、利用者に見せる文にする(原因はログだけに残す)。
function handoffWarning(e: unknown): string {
  const he = findError(e, HandoffError);
  if (he.ok) return he.value.userMessage();
  return new HandoffError("引き継ぎ", undefined).userMessage();
}
