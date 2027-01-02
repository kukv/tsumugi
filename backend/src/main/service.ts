// 画面から呼べるメソッドを持つサービス。
// メソッドは画面から来た文字列を値オブジェクトにし、app を呼び、画面向けの型に詰めるだけにする。
// エラーはそのまま投げ、code への変換は errors.ts の marshalError に任せる。
// 前の版から変えたところ:
// - 終了の片づけはサービスに置かず、shutdown.ts に置く(ws のソケットは無い)。
// - openUrl を足す(前の版は画面が直に URL を開いていた)。
// - Electrobun に触れるもの(フォルダ選びのダイアログ、URL やファイルを開くこと、クリップボード)は Deps の関数で受ける(main/ で electrobun を import してよいのは electrobun.ts と index.ts だけ)。
import type { Service as AttachmentService } from "../app/attachment/service";
import type { Watcher } from "../app/attention/watcher";
import type { Service as OrchestrationService } from "../app/orchestration/service";
import type { Service as OutcomeService } from "../app/outcome/service";
import type { Service as RemoteService } from "../app/remote/service";
import type { Manager } from "../app/session/manager";
import type { Service as SettingsService } from "../app/settings/service";
import type { RepoChoice } from "../app/task/pick";
import type { CreateInput, Service as TaskService } from "../app/task/service";
import type { Service as WorkspaceService } from "../app/workspace/service";
import * as agent from "../domain/agent/agent";
import * as attachment from "../domain/attachment/attachment";
import * as branch from "../domain/branch/branch";
import { ConflictError, errorText, quote, ValidationError } from "../domain/errors";
import * as fspath from "../domain/fspath/fspath";
import * as model from "../domain/model/model";
import * as remote from "../domain/remote/remote";
import * as repo from "../domain/repo/repo";
import * as settings from "../domain/settings/settings";
import * as task from "../domain/task/task";
import * as work from "../domain/work/work";
import * as workspace from "../domain/workspace/workspace";
import type {
  ActivityView,
  AgentRemainsView,
  AISettingsView,
  AIUseView,
  AnswerInput,
  AppliedModelView,
  AttachmentDataView,
  AttachmentView,
  BlockerView,
  ChangesView,
  ChoiceView,
  CommandView,
  ContextUsageView,
  CreateTaskInput,
  CurrentWorkView,
  GroupView,
  ItemView,
  LocationsInput,
  LocationView,
  ModelUseView,
  ModelView,
  PlanUsageView,
  PolicySavedView,
  PolicyView,
  PullRequestView,
  RemoteTimelineView,
  RemoteView,
  RemoteWorkspaceView,
  RepoInput,
  RepoOptionView,
  SettingsView,
  SpawnChoiceView,
  TaskView,
  WorkspaceClosedView,
  WorkspaceView,
} from "../rpc/views";
import {
  activityViews,
  aiSettingsView,
  answerMap,
  attachmentView,
  blockerViews,
  remainsViews,
  changesView,
  commandViews,
  contextUsageView,
  currentWorkViews,
  groupView,
  itemViews,
  modelViews,
  planUsageViews,
  pullRequestView,
  remoteTimelineView,
  remoteView,
  remoteWorkspaceViews,
  repoOptionViews,
  taskView,
  treeView,
} from "./views";

// Deps はサービスが使うユースケース。
// warnings は起動時に集めた警告(画面の帯に出す)。list は集めた警告、ready は claude の版の確かめが終わると解決する(reject しない)。
// Codex が使えない理由は、ready のあとに list に足すことがある。
// 版の確かめは窓を出したあとまで続くので、list にはそのあいだも足される。
// countRepos はフォルダがあるかと、その下のリポジトリの数を返す(infra/reposcan の count)。
// suggestedRepoRoot はリポジトリの置き場所の候補として出す ghq root(分からなければ undefined)。
// pickFolder はフォルダを選ぶダイアログを出し、選んだパスを返す(取り消したら空の配列)。
// openExternal は URL を既定のブラウザで開き、開けたかを返す。
// openPath はファイルを既定のアプリで開き、開けたかを返す。
// writeClipboard は文字を OS のクリップボードに置く。
// pickSaveFolder は pickFolder と同じで、「ダウンロード」フォルダから選び始める。
// saveSvg は SVG を dir に置き、付けた名前を返す。
export type Deps = {
  readonly workspaces: WorkspaceService;
  readonly tasks: TaskService;
  readonly sessions: Manager;
  readonly orchestration: OrchestrationService;
  readonly outcomes: OutcomeService;
  readonly settings: SettingsService;
  // この OS で Codex を使えない理由。使えるなら空。
  readonly codexUnavailable: string;
  readonly remote: RemoteService;
  readonly attachments: AttachmentService;
  readonly attention: Watcher;
  readonly warnings: { readonly list: readonly string[]; readonly ready: Promise<void> };
  readonly countRepos: (root: fspath.Abs) => Promise<{ exists: boolean; repos: number }>;
  readonly suggestedRepoRoot: fspath.Abs | undefined;
  readonly pickFolder: () => Promise<string[]>;
  readonly openExternal: (url: string) => boolean;
  readonly openPath: (path: string) => boolean;
  readonly writeClipboard: (text: string) => void;
  readonly pickSaveFolder: () => Promise<string[]>;
  readonly saveSvg: (dir: fspath.Abs, text: string) => Promise<string>;
};

// 空の agent.ID(setViewing で「どの会話も出していない」ときに渡す。undefined なので使われない)。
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

  // 起動中・作業中・対応待ちの手元のセッションを要約して返す。
  currentWorks(): CurrentWorkView[] {
    return currentWorkViews(this.d.sessions.currentWorks());
  }

  // repoRoots は今の設定のリポジトリの置き場所を返す(見出しに使う。置き場所を変えても古い見出しが残らないよう毎回読む)。
  private async repoRoots(): Promise<readonly fspath.Abs[]> {
    const st = await this.d.settings.get();
    return st.locations?.repoRoots ?? [];
  }

  // rootsOrNone は repoRoots と同じだが、読めなければログに残して空を返す(見出しは絶対パスになる)。
  // 作るのは済んだあとなので、見出しのためだけに失敗にしない(やり直すと二重に作るため)。
  private async rootsOrNone(): Promise<readonly fspath.Abs[]> {
    try {
      return await this.repoRoots();
    } catch (e) {
      console.error("見出しに使う設定を読めません", { err: errorText(e) });
      return [];
    }
  }

  // warnings は起動時に集めた警告を返す(写しを返すので、受け取った側が変えても元は変わらない)。
  // claude の版の確かめが終わるのを待ってから返す。Codex の確かめは待たない(画面が、起動のあとしばらく取り直す)。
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
  // removeDir のとき、ディレクトリの中がリンクと空の tasks/ と方針ファイルだけなら消す。
  // ほかのファイルがあって消さなかったときは、dirKept を true にして dir にそのパスを入れる。
  async closeWorkspace(name: string, removeDir: boolean): Promise<WorkspaceClosedView> {
    const n = workspace.newName(name);
    const w = await this.d.workspaces.find(n);
    const dirKept = await this.d.workspaces.close(n, removeDir);
    return { dirKept, dir: dirKept ? w.dir.toString() : "" };
  }

  // openPolicy はワークスペースの方針ファイルを既定のアプリで開く。ファイルが無ければ雛形を書いてから開く。
  // 開けなければ ConflictError。
  async openPolicy(name: string): Promise<void> {
    const n = workspace.newName(name);
    const p = await this.d.workspaces.preparePolicy(n);
    if (!this.d.openPath(p.toString())) throw new ConflictError("方針ファイルを開けません");
  }

  // policy は編集するワークスペースの方針を返す。ファイルが無ければ雛形を返し、ファイルは作らない。
  async policy(name: string): Promise<PolicyView> {
    const { text, exists } = await this.d.workspaces.policy(workspace.newName(name));
    return { text, exists };
  }

  // savePolicy はワークスペースの方針を text にする。base は編集を始めたときの方針の text。
  // 今の方針が base と違えば(ほかで変更されていれば)書かずに、saved を false にして今の方針を返す。
  // 動いているリードとエージェントには、それぞれの次の起動か再開まで効かない。
  async savePolicy(name: string, text: string, base: string): Promise<PolicySavedView> {
    const { saved, current } = await this.d.workspaces.savePolicy(workspace.newName(name), text, base);
    return { saved, current: { text: current.text, exists: current.exists } };
  }

  // setSpecReview はワークスペースの、エージェントに spec の承認を求めるかを切り替える。
  // 要らないにしたら、そのワークスペースの承認待ちのエージェントを承認済みにする(あとで要るに戻しても、作業の途中で止めないため)。
  // 動いているエージェントには次の再開まで効かない。ワークスペースの切り替えは画面へ知らせないので、画面は呼んだあとにツリーを取り直す。
  async setSpecReview(name: string, on: boolean): Promise<void> {
    const n = workspace.newName(name);
    await this.d.tasks.setSpecReview(n, on);
  }

  // setSandbox はワークスペースの、サンドボックスを使うかを切り替える。
  // 動いているリードとエージェントには、それぞれの次の起動か再開まで効かない。ワークスペースの切り替えは画面へ知らせないので、画面は呼んだあとにツリーを取り直す。
  async setSandbox(name: string, on: boolean): Promise<void> {
    await this.d.workspaces.setSandbox(workspace.newName(name), on);
  }

  // renameWorkspace はワークスペースの表示名を変える(name は作ったときの名前で、ディレクトリとともに変わらない)。前後の空白は落とす。
  // 空と制御文字と長すぎる名前は ValidationError、ほかのワークスペースと同じ名前は ConflictError。
  // 変更は画面へ知らせないので、画面は呼んだあとにツリーを取り直す。
  async renameWorkspace(name: string, title: string): Promise<void> {
    await this.d.workspaces.rename(workspace.newName(name), workspace.newTitle(title));
  }

  // グループを作って返す。作成・名前の変更・解除のあと、画面はツリーを取り直す。
  async createGroup(name: string, title: string): Promise<GroupView> {
    return groupView(await this.d.workspaces.createGroup(workspace.newName(name), workspace.newGroupTitle(title)));
  }

  async renameGroup(name: string, groupId: string, title: string): Promise<void> {
    await this.d.workspaces.renameGroup(
      workspace.newName(name),
      workspace.parseGroupID(groupId),
      workspace.newGroupTitle(title),
    );
  }

  async removeGroup(name: string, groupId: string): Promise<void> {
    await this.d.workspaces.removeGroup(workspace.newName(name), workspace.parseGroupID(groupId));
  }

  // createTask はタスクを作る。リポの数(0 個を含む)に関わらず、リードのいるタスクになる。
  // 作れたら、firstMessage が空でなければリードに送る。
  async createTask(input: CreateTaskInput): Promise<TaskView> {
    const t = await this.d.tasks.createAndSend(createInput(input), input.firstMessage);
    return taskView(t, (id) => this.d.sessions.status(id), await this.rootsOrNone());
  }

  // renameTask はタスクの表示名を変える(ブランチ名と作業ディレクトリは変えない)。前後の空白は落とす。
  // 空(空白だけ)なら表示名を消し、作ったときのタスク名の表示に戻す。制御文字と長すぎる名前は ValidationError。
  // 保存のあと taskChanged を送る。
  async renameTask(taskId: string, title: string): Promise<void> {
    const id = task.parseID(taskId);
    const t = task.parseTitle(title);
    await this.d.tasks.rename(id, t);
  }

  // タスクの所属を変える。groupId が空なら未分類に戻し、保存のあと taskChanged を送る。
  async moveTask(taskId: string, groupId: string): Promise<void> {
    await this.d.tasks.move(task.parseID(taskId), parseOptionalGroupID(groupId));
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

  // planUsage は AI ごとのプランの使用率を返す。取り直せなければ最後に取れた値。一度も取れていない AI は入れない。
  async planUsage(): Promise<PlanUsageView[]> {
    return planUsageViews(await this.d.sessions.planUsage());
  }

  // activities はエージェント(かリード)がいま動かしているサブエージェントとプロセスを返す。止まっていれば空。
  async activities(agentId: string): Promise<ActivityView[]> {
    return activityViews(this.d.sessions.activities(agent.parseID(agentId)));
  }

  // contextUsage はエージェント(かリード)のコンテキストの使用率を返す。
  // 止まっていれば最後に取れた値、一度も取れていなければ known が false。
  async contextUsage(agentId: string): Promise<ContextUsageView> {
    const id = agent.parseID(agentId);
    return contextUsageView(await this.d.sessions.contextUsage(id));
  }

  // models は ai の、選べるモデルを返す。先頭は「既定」(id が空)。一度も一覧を取れていなければ「既定」だけ。
  async models(ai: string): Promise<ModelView[]> {
    return modelViews(await this.d.sessions.models(model.parseAI(ai)));
  }

  // appliedModel は、choice で動くときに実際に使うモデルとエフォートを返す。分からなければ空。
  // choice は今の選択でなくてよい(タスクの、これから作るエージェント用の選択でも聞ける)。agentId の会話で使った値を優先する。
  async appliedModel(agentId: string, choice: ChoiceView): Promise<AppliedModelView> {
    const got = await this.d.sessions.appliedModel(agent.parseID(agentId), parseChoice(choice));
    return got !== undefined ? { model: got.name, effort: got.effort } : { model: "", effort: "" };
  }

  // setModel は、エージェント(かリード)だけの AI とモデルとエフォートを変える(モデルとエフォートの空は既定)。
  // モデルが対応しないエフォートは既定に戻る。その会話が次にメッセージを受け取ったときから効く。
  // 始まった会話(AgentView の started)の AI を変えるのと、オフの AI を選ぶのは ConflictError。
  async setModel(agentId: string, choice: ChoiceView): Promise<void> {
    await this.d.tasks.chooseModel(agent.parseID(agentId), parseChoice(choice));
  }

  // setSpawnModel は、タスクのこれから作るエージェント用の選択を変える。今いるエージェントには効かない。
  async setSpawnModel(taskId: string, choice: SpawnChoiceView): Promise<void> {
    await this.d.tasks.chooseSpawnModel(task.parseID(taskId), parseSpawnChoice(choice));
  }

  // addAttachment は送る前の添付のコピーを置く。data は base64。名前は使える形に整えるので、返した名前が元と違うことがある。
  async addAttachment(agentId: string, name: string, data: string): Promise<AttachmentView> {
    const id = agent.parseID(agentId);
    const f = await this.d.attachments.add(id, attachment.newName(name), Buffer.from(data, "base64"));
    return attachmentView(f);
  }

  // removeAttachment は送る前に外した添付のコピーを消す。もう無くてもエラーにしない。
  async removeAttachment(agentId: string, attachmentId: string): Promise<void> {
    await this.d.attachments.remove(agent.parseID(agentId), attachment.parseID(attachmentId));
  }

  // attachmentData は添付の中身を返す。コピーが無くなっていれば NotFoundError。
  async attachmentData(agentId: string, attachmentId: string): Promise<AttachmentDataView> {
    const { file, data } = await this.d.attachments.read(agent.parseID(agentId), attachment.parseID(attachmentId));
    return { media: file.media, data: Buffer.from(data).toString("base64") };
  }

  // send は利用者が書いたメッセージをエージェント(かリード)に送る。
  // リードのいるタスクのエージェントに送ったときは、リードにも知らせる。
  // attachments は addAttachment で置いた添付の ID。
  async send(agentId: string, text: string, attachments: readonly string[]): Promise<void> {
    const id = agent.parseID(agentId);
    const files = await this.d.attachments.pick(id, attachments.map(attachment.parseID));
    await this.d.orchestration.sendFromUser(id, text, files);
  }

  // rewrite は利用者が書いた発言 messageId を text に書き直し、その発言の直前までの記憶でやり直す。動いていれば止める。
  // 書き直せない発言(ItemView の rewritable が偽)なら ConflictError。リードへの知らせは send と同じ。
  async rewrite(agentId: string, messageId: string, text: string): Promise<void> {
    const id = agent.parseID(agentId);
    await this.d.orchestration.rewriteFromUser(id, messageId, text);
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

  // changes / pullRequest / requestPullRequest は成果欄のメソッド。
  // agentId のエージェントかリードが作業する、名前が worktree のものを調べる(TaskView の outcomes の組)。
  // その worktree が無ければ NotFoundError、まだブランチが無ければ ConflictError。

  // changes はブランチの、origin/<base> からのコミット済みの差分の量と、未コミットのファイルの数を返す(fetch はしない)。
  async changes(agentId: string, worktree: string): Promise<ChangesView> {
    const id = agent.parseID(agentId);
    return changesView(await this.d.outcomes.changes(id, agent.newName(worktree)));
  }

  // pullRequest はブランチの PR と、レビューと CI の状況を返す。無ければエラーにせず exists が false。
  // エージェントを作るかリードが付くより前の PR は無いものとして扱う(domain の outcome.pick が選ぶ)。
  // GitHub のリポジトリでなければ、エラーにせず notHosted が true(exists は false)。
  async pullRequest(agentId: string, worktree: string): Promise<PullRequestView> {
    const id = agent.parseID(agentId);
    const { pr, presence } = await this.d.outcomes.pullRequest(id, agent.newName(worktree));
    return pullRequestView(pr, presence);
  }

  // requestPullRequest はそのエージェントかリードに PR を作るよう頼む(送り手はアプリ)。PR は頼まれた側が作る。
  // 進んだコミットが無い、PR がもうある(マージ済みと閉じたものも含む)、GitHub のリポジトリでない、のどれかなら頼まずに ConflictError。
  async requestPullRequest(agentId: string, worktree: string): Promise<void> {
    const id = agent.parseID(agentId);
    await this.d.outcomes.requestPullRequest(id, agent.newName(worktree));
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

  // discardTask は未コミット・未 push の変更とローカルブランチごとタスクを閉じる。
  async discardTask(taskId: string): Promise<void> {
    const id = task.parseID(taskId);
    await this.d.tasks.discard(id);
  }

  // archiveTask はエージェントを止め、何も消さずにタスクを一覧から外す。
  async archiveTask(taskId: string): Promise<void> {
    const id = task.parseID(taskId);
    await this.d.tasks.archive(id);
  }

  // restoreTask はアーカイブしたタスクを一覧に戻す。
  async restoreTask(taskId: string): Promise<void> {
    const id = task.parseID(taskId);
    await this.d.tasks.restore(id);
  }

  // closeAgent は作業中でもエージェントを止めて閉じる(止まることは画面が確かめる)。何も消さない。
  async closeAgent(agentId: string): Promise<void> {
    await this.d.tasks.closeAgent(agent.parseID(agentId), true);
  }

  // reopenAgent は閉じたエージェントを開き直す。次に送ったときに、続きから起動する。
  async reopenAgent(agentId: string): Promise<void> {
    await this.d.tasks.reopenAgent(agent.parseID(agentId));
  }

  // checkDeleteAgents は閉じたエージェントを消す前に、worktree に残る変更を返す。
  async checkDeleteAgents(agentIds: string[]): Promise<AgentRemainsView[]> {
    return remainsViews(await this.d.tasks.checkDelete(agentIds.map(agent.parseID)));
  }

  // deleteAgents は閉じたエージェントを、worktree も会話も消す。失うものがあって消さなかったものを返す。
  // discard なら、変更とローカルブランチごと全部消す。
  async deleteAgents(agentIds: string[], discard: boolean): Promise<AgentRemainsView[]> {
    return remainsViews(await this.d.tasks.deleteAgents(agentIds.map(agent.parseID), discard));
  }

  async settings(): Promise<SettingsView> {
    const st = await this.d.settings.get();
    return {
      repoRoots: st.locations?.repoRoots.map((r) => r.toString()) ?? [],
      workspaceRoot: st.locations?.workspaceRoot.toString() ?? "",
      ready: st.ready(),
      ai: aiSettingsView(st.ai),
      keepClosed: st.keepClosed,
      remote: this.d.settings.remoteOn(),
      codexUnavailable: this.d.codexUnavailable,
    };
  }

  // saveLocations はワークスペースの置き場所を作ってから、リポジトリとワークスペースの置き場所を保存し、まだなら既存のワークスペースを取り込む。
  // 取り込みは .git のあるフォルダをワークスペースにしない(infra/workspacedir)。
  // ワークスペースの置き場所の中にリポジトリがあるかは画面だけが確かめ、ここでは見ない。
  async saveLocations(input: LocationsInput): Promise<void> {
    const roots = input.repoRoots.map((raw) => fspath.newAbs(raw));
    // 空なら undefined(newLocations が入力の誤りにする)
    const wsRoot = input.workspaceRoot === "" ? undefined : fspath.newAbs(input.workspaceRoot);
    const l = settings.newLocations(roots, wsRoot);
    await this.d.settings.saveLocations(l);
  }

  // saveKeepClosed は閉じたエージェントをタスクごとに残す数を保存し、はみ出した古いものを裏で消す。
  async saveKeepClosed(count: number): Promise<void> {
    await this.d.settings.saveKeepClosed(settings.newKeepClosed(count));
  }

  // saveAISettings は AI の設定を保存する。オフにした AI の動いている会話は止める(止まることは画面が確かめる)。
  // 両方オフと、範囲の外の閾値は ValidationError、新しくオンにした AI が使えなければ ConflictError(どれも保存しない)。
  async saveAISettings(input: AISettingsView): Promise<void> {
    await this.d.settings.saveAI(
      settings.newAISettings({
        claude: parseAIUse(input.claude),
        openai: parseAIUse(input.openai),
        lead: parseChoice(input.lead),
        agent: parseSpawnChoice(input.agent),
        preferred: model.parseAI(input.preferred),
        threshold: input.threshold,
      }),
    );
  }

  async setRemote(on: boolean): Promise<void> {
    await this.d.settings.setRemote(on);
  }

  remoteStatus(): RemoteView {
    return remoteView(this.d.remote.status());
  }

  // issueRemoteCode は新しい接続コードで待ち受ける。コードは remoteStatus で読む。
  async issueRemoteCode(): Promise<void> {
    await this.d.remote.issueCode();
  }

  // connectRemote は相手の PC につなぎ、相手の PC で許可されるまで待つ。
  async connectRemote(address: string, code: string): Promise<void> {
    await this.d.remote.connect(remote.newAddress(address), remote.parseCode(code));
  }

  // approveRemote は許可を待つ相手を通して、つなぐ。
  async approveRemote(id: string): Promise<void> {
    await this.d.remote.approve(id);
  }

  // rejectRemote は許可を待つ相手を断る。
  async rejectRemote(id: string): Promise<void> {
    this.d.remote.reject(id);
  }

  // revokeRemote は覚えた相手を取り消す。id は一覧の相手の id。
  async revokeRemote(id: string): Promise<void> {
    await this.d.remote.revoke(remote.newFingerprint(id));
  }

  // changeRemoteAddress は覚えた相手のアドレスだけを直す。id は一覧の相手の id。
  async changeRemoteAddress(id: string, address: string): Promise<void> {
    await this.d.remote.changeAddress(remote.newFingerprint(id), remote.newAddress(address));
  }

  // renewRemoteKey はこの PC の鍵と覚えた相手を消す。新しい鍵は、次に接続コードを作るか入れるときにできる。
  async renewRemoteKey(): Promise<void> {
    await this.d.remote.renewKey();
  }

  // remoteTasks はつないだ相手のタスクの一覧を相手に頼んで返す。peerId は remoteStatus の peers の id。
  async remoteTasks(peerId: string): Promise<RemoteWorkspaceView[]> {
    return remoteWorkspaceViews(await this.d.remote.tasks(remote.newFingerprint(peerId)));
  }

  // remoteTimeline はつないだ相手の会話を相手に頼んで返す。agentId は remoteTasks が返した相手の PC のエージェントの ID。
  async remoteTimeline(peerId: string, agentId: string): Promise<RemoteTimelineView> {
    return remoteTimelineView(await this.d.remote.timeline(remote.newFingerprint(peerId), agentId));
  }

  // sendRemote はつないだ相手のエージェントに 1 通送る。unknown は届いたか分からない。sendId は画面が 1 通ごとに作る ID。
  async sendRemote(peerId: string, agentId: string, text: string, sendId: string): Promise<"sent" | "unknown"> {
    return this.d.remote.send(remote.newFingerprint(peerId), agentId, text, sendId);
  }

  // setRemoteSend は相手からの送信の許可を変える。id は一覧の相手の id。
  async setRemoteSend(id: string, allow: boolean): Promise<void> {
    await this.d.remote.setSend(remote.newFingerprint(id), allow);
  }

  // checkLocation は置き場所の候補のフォルダがあるかと、その下のリポジトリの数を返す。無いフォルダは投げない。
  async checkLocation(path: string): Promise<LocationView> {
    const root = fspath.newAbs(path);
    const { exists, repos } = await this.d.countRepos(root);
    return { exists, repos };
  }

  // suggestedRepoRoot はリポジトリの置き場所の候補(ghq root)を返す。分からなければ空。
  suggestedRepoRoot(): string {
    return this.d.suggestedRepoRoot?.toString() ?? "";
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
      // この文はログに出る。URL は相手の PC から届いた会話のものかもしれないので入れない
      throw new Error("URL を開けませんでした");
    }
  }

  // copyText は text を OS のクリップボードに置く。
  // 画面の navigator.clipboard は views:// で使えるかが WebView しだいなので、bun の側で置く。
  async copyText(text: string): Promise<void> {
    this.d.writeClipboard(text);
  }

  // saveSvg は保存先のフォルダを選ばせて SVG を置き、付けた名前を返す。取り消したら空。
  async saveSvg(text: string): Promise<string> {
    const [dir] = await this.d.pickSaveFolder();
    return dir === undefined ? "" : await this.d.saveSvg(fspath.newAbs(dir), text);
  }
}

// createInput は画面の入力を値オブジェクトにする。base が空なら undefined(デフォルトブランチを使う)にする。
export function createInput(input: CreateTaskInput): CreateInput {
  const ws = workspace.newName(input.workspace);
  const name = task.newName(input.name);
  const repos = repoChoices(input.repos);
  return { workspace: ws, name, repos, group: parseOptionalGroupID(input.groupId) };
}

function parseOptionalGroupID(raw: string): workspace.GroupID | undefined {
  return raw === "" ? undefined : workspace.parseGroupID(raw);
}

function parseSpawnChoice({ ai, model: id, effort }: SpawnChoiceView): model.SpawnChoice {
  return ai === "auto" ? "auto" : parseChoice({ ai, model: id, effort });
}

function parseChoice(c: ChoiceView): model.Choice {
  return new model.Choice({
    ai: model.parseAI(c.ai),
    model: model.parseID(c.model),
    effort: model.parseEffort(c.effort),
  });
}

function parseAIUse(u: AIUseView): settings.AIUse {
  const use = (v: ModelUseView): settings.ModelUse => ({
    model: model.parseID(v.model),
    effort: model.parseEffort(v.effort),
  });
  return { enabled: u.enabled, ...use(u), kinds: work.byKind((k) => use(u.kinds[k])) };
}

// repoChoices は画面で選んだリポを値オブジェクトにする。base が空なら undefined(デフォルトブランチを使う)にする。
function repoChoices(input: readonly RepoInput[]): RepoChoice[] {
  return input.map((ri) => ({
    repo: repo.newPath(ri.repo),
    base: ri.base === "" ? undefined : branch.newName(ri.base),
  }));
}
