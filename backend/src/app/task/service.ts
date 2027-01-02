// タスクのユースケース。使う境界の型は deps.ts に置く。
// Service のメソッドは、クラスが 1 つのファイルにしか書けないので 1 行で各ファイルの関数に渡し、本体は add.ts・agentclose.ts・agentdelete.ts・branch.ts・close.ts・spawn.ts に置く。
import * as agent from "../../domain/agent/agent";
import type * as branch from "../../domain/branch/branch";
import { ConflictError, errorText } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as model from "../../domain/model/model";
import * as task from "../../domain/task/task";
import * as workspace from "../../domain/workspace/workspace";
import { runAll, undoThenThrow } from "../internal/errors";
import { Serial } from "../internal/serial";
import * as addImpl from "./add";
import type { Added } from "./add";
import * as agentCloseImpl from "./agentclose";
import * as agentDeleteImpl from "./agentdelete";
import * as branchImpl from "./branch";
import * as closeImpl from "./close";
import type { Deps } from "./deps";
import { pick, type RepoChoice } from "./pick";
import * as spawnImpl from "./spawn";

export type CreateInput = {
  readonly workspace: workspace.Name;
  readonly name: task.Name;
  readonly repos: readonly RepoChoice[];
  readonly group?: workspace.GroupID | undefined;
};

// Migration は migrateSolo の結果。migrated は移して保存したタスク、failed は保存に失敗したタスクの ID とそのエラー
// (ソロのまま残るので、次の起動でもう一度試せる)。
export type Migration = {
  readonly migrated: readonly task.Task[];
  readonly failed: readonly { readonly id: task.ID; readonly error: unknown }[];
};

const taskDirTaken = "同じ名前のタスクのディレクトリがすでにあります: ";

// Service はタスクのユースケース。
export class Service {
  private readonly deps: Deps;
  // mu は spawn と cutBranch と cutLeadBranch と close と discard と archive と restore と closeAgent と reopenAgent と deleteAgents と sweepClosed(1 体ごと)と add と migrateSolo と approve と approvePendingIn を直列にする(閉じている途中に、retire していないエージェントや worktree が増えないように)。
  private readonly mu = new Serial();

  constructor(deps: Deps) {
    this.deps = deps;
  }

  list(signal?: AbortSignal): Promise<task.Task[]> {
    return this.deps.tasks.list(signal);
  }

  // approve は名前のエージェントの spec を承認済みにして保存し、TaskChanged を発行して true を返す。
  // もう承認済みなら、保存も発行もせずに false を返す。リードの名前は ConflictError、居なければ NotFoundError(task.Task.approve)。
  approve(id: task.ID, name: agent.Name, signal?: AbortSignal): Promise<boolean> {
    return this.mu.run(async () => {
      const t = await this.deps.tasks.find(id, signal);
      if (!t.awaitingApproval(name)) return false;
      await this.deps.tasks.update(id, (cur) => cur.approve(name), signal);
      this.deps.publisher.publish({ type: "TaskChanged", task: id });
      return true;
    });
  }

  // approvePendingIn は、ws が spec の承認を求めないなら、ws のタスクの承認待ちのエージェントを全部承認済みにして保存し、
  // タスクごとに TaskChanged を発行する。どのタスクを変えるかは task.approvableIn が決める(求めるなら何もしない)。
  approvePendingIn(ws: workspace.Workspace, signal?: AbortSignal): Promise<void> {
    return this.mu.run(async () => {
      for (const t of task.approvableIn(ws, await this.deps.tasks.list(signal))) {
        await this.deps.tasks.update(t.id, (cur) => cur.approveAll(), signal);
        this.deps.publisher.publish({ type: "TaskChanged", task: t.id });
      }
    });
  }

  // setSpecReview はワークスペース name の、エージェントに spec の承認を求めるかを切り替えて保存する。なければ NotFoundError を投げる。
  // 要らないにしたら、そのワークスペースの承認待ちのエージェントを承認済みにする(あとで要るに戻しても、作業の途中で止めないため)。
  // 承認済みにするのに失敗したら、切り替えは保存したまま投げる。
  async setSpecReview(name: workspace.Name, on: boolean, signal?: AbortSignal): Promise<void> {
    const ws = await this.deps.specReviews.setSpecReview(name, on, signal);
    await this.approvePendingIn(ws, signal);
  }

  // rename はタスクの表示名を title にして保存し、TaskChanged を発行する。title が undefined なら表示名を消す。
  async rename(id: task.ID, title: task.Title | undefined, signal?: AbortSignal): Promise<void> {
    await this.deps.tasks.update(id, (cur) => cur.rename(title), signal);
    this.deps.publisher.publish({ type: "TaskChanged", task: id });
  }

  // 所属先があれば存在を確かめ、タスクに保存してから TaskChanged を発行する。
  async move(id: task.ID, group: workspace.GroupID | undefined, signal?: AbortSignal): Promise<void> {
    if (group !== undefined) {
      const t = await this.deps.tasks.find(id, signal);
      const ws = await this.deps.workspaces.find(t.workspace, signal);
      workspace.requireGroup(ws, group);
    }
    await this.deps.tasks.update(id, (cur) => cur.moveTo(group), signal);
    this.deps.publisher.publish({ type: "TaskChanged", task: id });
  }

  // chooseModel は id のエージェント(かリード)だけの選択を変えて保存し、TaskChanged を発行する。
  // モデルが対応しないエフォートは既定に戻す。動いていれば、次にメッセージを渡すときに効く(session.Manager)。
  // 始まった会話の AI は変えられない(ConflictError)。確かめてから保存するまでに会話が始まらないよう、送信と重ねない。
  async chooseModel(id: agent.ID, choice: model.Choice, signal?: AbortSignal): Promise<void> {
    const fitted = await this.fitChoice(choice, signal);
    const t = await this.deps.tasks.findByAgent(id, signal);
    const { talks, tasks } = this.deps;
    const save = () =>
      tasks.update(
        t.id,
        (cur) => {
          agent.requireSameAI(cur.agent(id), talks.status(id), fitted);
          return cur.choose(id, fitted);
        },
        signal,
      );
    // AI が同じなら、起動の途中でも待たせない
    await (t.agent(id).choice.ai === fitted.ai ? save() : talks.exclusively(id, save));
    this.deps.publisher.publish({ type: "TaskChanged", task: t.id });
  }

  // chooseSpawnModel はタスクの、これから作るエージェント用の選択を変えて保存し、TaskChanged を発行する。
  // モデルが対応しないエフォートは既定に戻す。今いるエージェントには効かない。
  async chooseSpawnModel(id: task.ID, choice: model.SpawnChoice, signal?: AbortSignal): Promise<void> {
    const fitted = choice === "auto" ? choice : await this.fitChoice(choice, signal);
    await this.deps.tasks.update(id, (cur) => cur.chooseSpawn(fitted), signal);
    this.deps.publisher.publish({ type: "TaskChanged", task: id });
  }

  // fitChoice は保存してよい選択にする。オフの AI は ConflictError。
  private async fitChoice(choice: model.Choice, signal?: AbortSignal): Promise<model.Choice> {
    (await this.deps.settings.load(signal)).ai.requireEnabled(choice.ai);
    return model.fit(choice, await this.deps.models.last(choice.ai, signal));
  }

  // create はタスクを作る。リポの数(0 個を含む)に関わらず、リードのいるタスクにする。
  // worktree を作り始めたあとに失敗したら、作ったものを片づけてから投げる。
  // 削除が途中で止まってディレクトリだけが無いタスクと、同じ場所にも作らない(そのタスクを消し直すと、新しいほうの中身が消えるため)。
  // 保存データが壊れて一覧に出ないタスクも、場所が分かれば同じに扱う。
  async create(input: CreateInput, signal?: AbortSignal): Promise<task.Task> {
    const ws = await this.deps.workspaces.find(input.workspace, signal);
    if (input.group !== undefined) workspace.requireGroup(ws, input.group);
    const picks = await pick(this.deps, input.repos, signal);
    const taskDir = task.dirFor(ws, input.name);
    if (await this.deps.dirs.exists(taskDir, signal)) {
      throw new ConflictError(taskDirTaken + taskDir.toString());
    }
    const listed = (await this.deps.tasks.list(signal)).map((t) => t.dir);
    const broken = (await this.deps.tasks.unreadable(signal)).map((u) => task.unreadableDir(u, ws));
    for (const dir of [...listed, ...broken]) {
      // taskDir は無いので、dir があれば別の場所
      if (dir?.mayBeSame(taskDir) && !(await this.deps.dirs.exists(dir, signal))) {
        throw new ConflictError(taskDirTaken + taskDir.toString());
      }
    }
    const cs = task.planCheckouts(taskDir, picks);
    await this.addWorktrees(cs, taskDir, signal);
    try {
      // worktree が無いとタスクのディレクトリができないが、リードの作業場所なので要る
      if (cs.length === 0) await this.deps.dirs.mkdirAll(taskDir, signal);
      return await this.createTask(ws, input, cs, signal);
    } catch (e) {
      // 片づけは取り消さない
      return undoThenThrow(e, () => this.cleanup(cs, taskDir));
    }
  }

  // createAndSend はタスクを作り、firstMessage が空でなければリードに送る。
  // 送れなかったら、作ったタスクは残したまま、そのエラーを投げる。
  async createAndSend(input: CreateInput, firstMessage: string, signal?: AbortSignal): Promise<task.Task> {
    const t = await this.create(input, signal);
    if (firstMessage !== "") {
      // 作ったばかりのタスクの members はリードだけ
      const lead = t.members()[0];
      if (lead === undefined) throw new Error("作ったタスクにリードがいません");
      await this.deps.sender.send(lead.id, firstMessage, [], signal);
    }
    return t;
  }

  // addWorktrees はチェックアウトごとに detached の worktree を作る。途中で失敗したら、作った分とタスクのディレクトリを消す。
  private async addWorktrees(cs: readonly task.Checkout[], taskDir: fspath.Abs, signal?: AbortSignal): Promise<void> {
    for (const [i, c] of cs.entries()) {
      try {
        await this.deps.git.addDetachedWorktree(c.repoDir, c.worktree, c.base, signal);
      } catch (e) {
        // git が親のディレクトリだけ作って失敗することがあるので、再試行できるよう消す
        return undoThenThrow(e, () => this.cleanup(cs.slice(0, i), taskDir));
      }
    }
  }

  // createTask は設定の初期値を選んだタスクを組んで保存し、TaskListChanged を発行する。リードだけを置き、エージェントはリードの依頼(spawn)で増やす。
  private async createTask(
    ws: workspace.Workspace,
    { name, group }: CreateInput,
    cs: readonly task.Checkout[],
    signal?: AbortSignal,
  ): Promise<task.Task> {
    const { ai } = await this.deps.settings.load(signal);
    const o = agent.newLead(this.deps.newAgentID(), task.dirFor(ws, name)).withChoice(ai.lead);
    const t = task.createWithLead(this.deps.newTaskID(), ws, name, o, cs).chooseSpawn(ai.agent).moveTo(group);
    await this.deps.tasks.save(t, signal);
    this.deps.publisher.publish({ type: "TaskListChanged" });
    return t;
  }

  // migrateSolo は、移す前の保存データにあるソロのタスクをそれぞれ、新しいリードを付け、
  // チェックアウトを元のエージェントの worktree だけにして保存し、TaskChanged を発行する。
  // worktree にもプロセスにも触れない(引き継ぎは orchestration.Service の queueHandoff が溜める)。
  // 1 つのタスクの保存に失敗しても、そのエラーを failed に入れて残りを続ける(途中で投げると、それより前に移したタスクの
  // 引き継ぎを呼び出し元が溜められず、次の起動ではソロとして見つからないため)。一覧を読めないときと、取り消されたときは投げる。
  migrateSolo(signal?: AbortSignal): Promise<Migration> {
    return this.mu.run(async () => {
      const migrated: task.Task[] = [];
      const failed: { id: task.ID; error: unknown }[] = [];
      for (const t of await this.deps.tasks.list(signal)) {
        if (t.mode !== "solo") continue;
        const lead = agent.newLead(this.deps.newAgentID(), t.dir);
        try {
          migrated.push(await this.deps.tasks.update(t.id, (cur) => task.migrateSolo(cur, lead), signal));
        } catch (error) {
          if (signal?.aborted) throw signal.reason;
          failed.push({ id: t.id, error });
          continue;
        }
        this.deps.publisher.publish({ type: "TaskChanged", task: t.id });
      }
      return { migrated, failed };
    });
  }

  // cleanup は作った worktree をそれぞれの本体から消し、タスクのディレクトリを消す。途中で失敗しても残りを消す。
  private cleanup(cs: readonly task.Checkout[], taskDir: fspath.Abs, signal?: AbortSignal): Promise<void> {
    return runAll([
      ...cs.map((c) => () => this.deps.git.removeWorktree(c.repoDir, c.worktree, true, signal)),
      () => this.deps.dirs.removeAll(taskDir, signal),
    ]);
  }

  // 以下、本体は add.ts・agentclose.ts・agentdelete.ts・branch.ts・close.ts・spawn.ts にある。

  // close.ts
  checkClose(id: task.ID, signal?: AbortSignal): Promise<readonly task.Blocker[]> {
    return closeImpl.checkClose(this.deps, id, signal);
  }
  close(id: task.ID, signal?: AbortSignal): Promise<void> {
    return this.mu.run(() => closeImpl.close(this.deps, id, signal));
  }
  discard(id: task.ID, signal?: AbortSignal): Promise<void> {
    return this.mu.run(() => closeImpl.discard(this.deps, id, signal));
  }
  archive(id: task.ID, signal?: AbortSignal): Promise<void> {
    return this.mu.run(() => closeImpl.archive(this.deps, id, signal));
  }
  restore(id: task.ID, signal?: AbortSignal): Promise<void> {
    return this.mu.run(() => closeImpl.restore(this.deps, id, signal));
  }

  // agentclose.ts
  // 閉じたら、はみ出した古いものを裏で消す(worktree を消し終えるまで待たせない)。
  async closeAgent(id: agent.ID, busyToo: boolean, signal?: AbortSignal): Promise<boolean> {
    const closed = await this.mu.run(() => agentCloseImpl.closeAgent(this.deps, id, busyToo, signal));
    if (closed) void this.sweepClosed();
    return closed;
  }
  reopenAgent(id: agent.ID, signal?: AbortSignal): Promise<boolean> {
    return this.mu.run(() => agentCloseImpl.reopenAgent(this.deps, id, signal));
  }

  // agentdelete.ts

  // checkDelete は ids の閉じたエージェントを消す前に、残る変更を調べて同じ順で返す。
  async checkDelete(ids: readonly agent.ID[], signal?: AbortSignal): Promise<task.Remains[]> {
    const found: task.Remains[] = [];
    for (const id of ids) {
      const a = (await this.deps.tasks.findByAgent(id, signal)).agents.find((x) => x.id.equals(id));
      if (a !== undefined) found.push(await agentDeleteImpl.inspect(this.deps, a, signal));
    }
    return found;
  }

  // deleteAgents は ids の閉じたエージェントを順に消し、失うものがあって消さなかったものを返す。discard なら変更ごと全部消す。
  // 1 体で失敗しても残りを続け、最後に束ねて投げる。
  async deleteAgents(ids: readonly agent.ID[], discard: boolean, signal?: AbortSignal): Promise<task.Remains[]> {
    const kept: task.Remains[] = [];
    await runAll(
      ids.map((id) => async () => {
        const r = await this.mu.run(() => agentDeleteImpl.deleteAgent(this.deps, id, discard, signal));
        if (r !== undefined) kept.push(r);
      }),
    );
    return kept;
  }

  // sweepClosed はタスクごとに、閉じたエージェントを設定の数だけ新しい順に残し、はみ出したものを消す。
  // 失うものがあるものと、起動したアプリが動いているもの(利用者が触っている)は残し、次のときにまた確かめる。
  // 裏で流すので投げない。失敗はログに残し、残りを続ける。
  async sweepClosed(): Promise<void> {
    try {
      const { keepClosed } = await this.deps.settings.load();
      for (const t of await this.deps.tasks.list()) {
        for (const a of task.overflowing(t, keepClosed)) await this.sweep(t.id, a.id);
      }
    } catch (e) {
      console.error("クローズ済みのエージェントを片づけられません", { err: errorText(e) });
    }
  }

  // sweep は id のエージェントが、mu を取った今もはみ出していれば消す(待つ間に、開き直したか、設定が変わったかもしれない)。投げない。
  private async sweep(taskID: task.ID, id: agent.ID): Promise<void> {
    try {
      await this.mu.run(async () => {
        const { keepClosed } = await this.deps.settings.load();
        const t = await this.deps.tasks.find(taskID);
        const a = task.overflowing(t, keepClosed).find((x) => x.id.equals(id));
        if (a === undefined || this.deps.launches.isRunning(a.worktree)) return;
        await agentDeleteImpl.deleteAgent(this.deps, id, false);
      });
    } catch (e) {
      console.error("クローズ済みのエージェントを削除できません", { agent: id.toString(), err: errorText(e) });
    }
  }

  // branch.ts
  cutBranch(id: task.ID, caller: agent.ID, proposed: branch.Name, signal?: AbortSignal): Promise<branch.Name> {
    return this.mu.run(() => branchImpl.cutBranch(this.deps, id, caller, proposed, signal));
  }
  cutLeadBranch(id: task.ID, worktree: agent.Name, proposed: branch.Name, signal?: AbortSignal): Promise<branch.Name> {
    return this.mu.run(() => branchImpl.cutLeadBranch(this.deps, id, worktree, proposed, signal));
  }

  // add.ts(mu は fetch のあとで本体が取る)
  add(id: task.ID, ref: string, base: branch.Name | undefined, signal?: AbortSignal): Promise<Added> {
    return addImpl.add(this.deps, this.mu, id, ref, base, signal);
  }

  // spawn.ts
  requireSpawnable(id: task.ID, ref: string, proposed: branch.Name | undefined, signal?: AbortSignal): Promise<void> {
    return spawnImpl.requireSpawnable(this.deps, id, ref, proposed, signal);
  }
  spawn(
    id: task.ID,
    ref: string,
    proposed: branch.Name | undefined,
    title: agent.Title,
    choice: model.Choice,
    review: boolean,
    signal?: AbortSignal,
  ): Promise<agent.Agent> {
    return this.mu.run(() => spawnImpl.spawn(this.deps, id, ref, proposed, title, choice, review, signal));
  }
}
