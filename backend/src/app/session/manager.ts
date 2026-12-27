// エージェントのプロセスを持ち、起動・停止・許可確認の待ち・状態の更新を行う。
// 消えたセッションの始め直しと、送ったメッセージの控えは recover.ts に、発言の書き直しは rewrite.ts に置く。
import * as agent from "../../domain/agent/agent";
import type * as attachment from "../../domain/attachment/attachment";
import * as command from "../../domain/command/command";
import { ConflictError, NotFoundError } from "../../domain/errors";
import type { Maybe } from "../../domain/maybe";
import * as model from "../../domain/model/model";
import { compare } from "../../domain/strings";
import type * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import type * as usage from "../../domain/usage/usage";
import type { Publisher } from "../events";
import { errorText } from "../internal/errors";
import { Serial } from "../internal/serial";
import type { Adapter, Process, StartOptions } from "./cli";
import { QueuedError } from "./errors";
import * as recover from "./recover";
import type {
  AgentStore,
  AppliedStore,
  AttachmentStore,
  CommandStore,
  ContextStore,
  ModelStore,
  Outbox,
  TimelineRepository,
} from "./repository";
import * as rewriteImpl from "./rewrite";

export type { RewriteInput, Rewritten } from "./rewrite";

// stopTimeoutMs はプロセスを止めるときに、自分から終わるのを待つ上限。過ぎたら kill する。
const stopTimeoutMs = 5000;

// errRetired は閉じている途中かアーカイブしたタスクのエージェントに、送ろうとしたことを表す。
const errRetired = "削除中かアーカイブ済みのタスクです";

// errClosing は stopAll のあと(アプリを終える途中)に、起動しようとしたことを表す。
const errClosing = "アプリを終了しています";

// SpecFunc はエージェントを起動するときの指定を組む。resume と resumeAt は Manager が入れる。
// 投げたら起動せず、prepare の失敗と同じく stopped に戻して投げ直す。
export type SpecFunc = (t: task.Task, a: agent.Agent, signal?: AbortSignal) => Promise<StartOptions>;

export type Deps = {
  readonly cli: Adapter;
  readonly agents: AgentStore;
  readonly timeline: TimelineRepository;
  readonly outbox: Outbox;
  readonly publisher: Publisher;
  readonly commands: CommandStore;
  readonly models: ModelStore;
  readonly attachments: AttachmentStore;
  readonly applied: AppliedStore;
  readonly contexts: ContextStore;
  readonly spec: SpecFunc;
  readonly now: () => Date;
  // 利用者の発言に付ける ID(UUID)を採番する。
  readonly newMessageID: () => string;
  // 動いているプロセスが無いときに、使用率を取るためだけに claude を起動する指定。
  readonly probe: StartOptions;
};

// Request は待っている許可確認の、返事に要る中身。
type Request = {
  readonly toolName: string;
  readonly input: unknown;
};

// Entry はエージェント 1 体の手元の状態。パッケージの中(manager.ts・recover.ts・rewrite.ts)だけで使う。
//
// op は同じエージェントへの操作(send など)を直列にする。プロセスの起動と停止を挟んでも持ち続ける。
// mu は status・proc・done・pending・retired・commands・context と、記録とコンテキストの使用率の保存と発行を短く守る。
// プロセスの記録を読む仕事(pump)とコマンドの一覧を待つ仕事(watchCommands)は mu だけを取り、op は取らない。
// op を持ったまま停止を待っても詰まらないようにするため。
// sandbox はサンドボックスの範囲の送り直し(refreshSandbox)を直列にする。組んだ順に届けるため。中で mu を取る。
// op は取らない(リードの道具の呼び出しから呼ぶので、op を持って止めるのを待つ stop と止め合う)。
// 取る順は op → mu と sandbox → mu(op.run の中で mu.run を待ってよく、逆は書かない)。
// mu には待つ区間がある(記録の保存)ので、待たない区間でも、状態を書くものと状態を見て次にすることを決めるもの
// (advance・isRetired・waiting・retire・reinstate)は mu.run を通す。同期で書くと、待っている区間の途中に入り込む。
export class Entry {
  readonly op = new Serial();
  readonly mu = new Serial();
  readonly sandbox = new Serial();

  status: agent.Status = agent.statusStopped;
  proc: Process | undefined; // 動いていなければ undefined
  done: Promise<void> | undefined; // proc の記録を読み終えたら決まる
  readonly pending = new Map<string, Request>(); // 待っている許可確認の requestID → 届いた確認
  retired = false; // 閉じている途中。send・deliver を断り、起動しない
  commands: readonly command.Command[] = []; // 自分のプロセスが最後に知らせたコマンドの一覧。止めたあとも持ち続ける
  context: Maybe<usage.Context> = { ok: false }; // 最後に取れたコンテキストの使用率。止めたあとも持ち続ける(保存もする)

  choice: model.Choice = model.defaultChoice; // proc に効かせたモデルとエフォート。op を持って読み書きする
  started = false; // proc がセッションを始めたか(session が届いたか)
  unread: timeline.Event[] = []; // セッションが始まる前に proc に送ったメッセージ。始まれば空にする
  lost = false; // 再開するセッションの記録が消えていた。unread を新しいセッションに送り直すまで true

  // isRetired は閉じている途中かを返す。読んだ値で断るかを決めるので、mu を通す。
  isRetired(): Promise<boolean> {
    return this.mu.run(async () => this.retired);
  }

  // waiting は待っている許可確認と、返事を送るプロセスを返す。待っていない ID は NotFoundError。
  waiting(requestID: string): Promise<{ req: Request; p: Process }> {
    return this.mu.run(async () => {
      const req = this.pending.get(requestID);
      // 待ちがあるのはプロセスが動いているあいだだけ(exited が待ちを空にしてから proc を外す)
      if (req === undefined || this.proc === undefined) {
        throw new NotFoundError(`permission request ${requestID}`);
      }
      return { req, p: this.proc };
    });
  }

  // submit は ev を p に送る。本体は recover.ts。
  submit(p: Process, ev: timeline.Event, messageID = ""): Promise<void> {
    return recover.submit(this, p, ev, messageID);
  }

  // stop はプロセスを止め、pump が記録を読み終えるまで待つ。op を持って呼ぶ。
  // 待つあいだ pump は mu だけを取って読み続けるので、詰まらない。
  async stop(): Promise<void> {
    const { p, done } = await this.mu.run(async () => ({ p: this.proc, done: this.done }));
    if (p === undefined) return;
    await p.stop(stopTimeoutMs);
    await done;
  }
}

// Started は ensureStarted の結果。resumption は、この呼び出しで起動し、書き直しがまだ済んでいないときだけ ok。
type Started = {
  readonly p: Process;
  readonly resumption: Maybe<timeline.Resumption>;
};

// Internals は recover.ts と rewrite.ts が使う、Manager の中の手続き。
export type Internals = {
  readonly deps: Deps;
  find(id: agent.ID, signal?: AbortSignal): Promise<{ t: task.Task; a: agent.Agent }>;
  updateAgent(id: agent.ID, fn: (a: agent.Agent) => agent.Agent, signal?: AbortSignal): Promise<void>;
  startAndFlush(id: agent.ID, e: Entry, signal?: AbortSignal): Promise<Process>;
  requeueLost(id: agent.ID, e: Entry, signal?: AbortSignal): Promise<void>;
  ensureStarted(
    id: agent.ID,
    e: Entry,
    t: task.Task,
    a: agent.Agent,
    planned: Maybe<timeline.Resumption>,
    signal?: AbortSignal,
  ): Promise<Started>;
  advance(id: agent.ID, e: Entry): Promise<void>;
  recordAll(id: agent.ID, e: Entry, evs: readonly timeline.Event[], signal?: AbortSignal): Promise<void>;
  status(id: agent.ID): agent.Status;
  record(id: agent.ID, e: Entry, ev: timeline.Event, signal?: AbortSignal): Promise<void>;
  recordLocked(id: agent.ID, ev: timeline.Event, signal?: AbortSignal): Promise<void>;
  isClosing(): boolean;
};

// Manager はエージェントのプロセスを持ち、起動・停止・許可確認の待ち・状態の更新を行う。
// task の Stopper を満たす。
//
// Manager.mu(agents・closing・lastPlan・probing を守る)は、どの区間も待たないので Serial を使わずに同期で書く。
export class Manager {
  private readonly deps: Deps;
  private readonly agents = new Map<string, Entry>(); // キーは agent.ID の toString()
  private closing = false; // stopAll のあと。消えたセッションの始め直しで、エージェントを起こさない
  private lastPlan: Maybe<usage.Plan> = { ok: false }; // 最後に取れたプランの使用率。取れなくなっても持ち続ける
  private probing: Promise<Maybe<usage.Plan>> | undefined; // 走っている一時的な claude での問い合わせ。終われば消す
  private readonly probeAbort = new AbortController(); // stopAll と killAll で、走っている一時的な claude を取り消す
  private readonly internals: Internals;

  constructor(deps: Deps) {
    this.deps = deps;
    this.internals = {
      deps,
      find: (id, signal) => this.find(id, signal),
      updateAgent: (id, fn, signal) => this.updateAgent(id, fn, signal),
      startAndFlush: (id, e, signal) => this.startAndFlush(id, e, signal),
      requeueLost: (id, e, signal) => this.requeueLost(id, e, signal),
      record: (id, e, ev, signal) => this.record(id, e, ev, signal),
      recordLocked: (id, ev, signal) => this.recordLocked(id, ev, signal),
      isClosing: () => this.isClosing(),
      ensureStarted: (id, e, t, a, planned, signal) => this.ensureStarted(id, e, t, a, planned, signal),
      advance: (id, e) => this.advance(id, e),
      recordAll: (id, e, evs, signal) => this.recordAll(id, e, evs, signal),
      status: (id) => this.status(id),
    };
  }

  private entry(id: agent.ID): Entry {
    let e = this.agents.get(id.toString());
    if (e === undefined) {
      e = new Entry();
      this.agents.set(id.toString(), e);
    }
    return e;
  }

  // send は利用者のメッセージを保存して送る。プロセスがなければ、セッション ID があれば再開する形で起動する。
  // 起動できなければ保存しない(画面の入力欄に文が残るので、送り直すと会話に 2 つ並ぶ)。
  // 溜まっているメッセージがあれば、先に流してから送る。
  send(id: agent.ID, text: string, attachments: readonly attachment.Attachment[], signal?: AbortSignal): Promise<void> {
    const e = this.entry(id);
    return e.op.run(async () => {
      if (await e.isRetired()) throw new ConflictError(errRetired);
      (await this.find(id, signal)).t.requireActive();
      const p = await this.startAndFlush(id, e, signal);
      const ev = new timeline.Event({
        kind: timeline.kindMessage,
        at: this.deps.now(),
        role: timeline.roleUser,
        text,
        messageID: this.deps.newMessageID(),
        attachments,
      });
      await this.record(id, e, ev, signal);
      await this.advance(id, e);
      await e.submit(p, ev, ev.messageID);
    });
  }

  // rewrite は利用者の発言を書き直し、その発言の直前までの記憶でやり直す。本体は rewrite.ts。
  rewrite(id: agent.ID, input: rewriteImpl.RewriteInput, signal?: AbortSignal): Promise<rewriteImpl.Rewritten> {
    return rewriteImpl.rewrite(this.internals, id, this.entry(id), input, signal);
  }

  // deliver は利用者以外(リードや別のエージェント)からのメッセージを id の時系列に記録し、溜め置きに積む。
  // 読まれたかを応答から見分けられるよう、記録に ID を付ける。アプリからの文には付けない(ID があると、会話に出ない知らせになる)。
  // 動いていなければ再開する形で起動し、溜まっている分を先頭から流す。
  // 閉じている途中なら、記録も溜め置きもせずに断る。溜めたあとで起動か送信に失敗したら、QueuedError で包んで投げる(溜めた分は次に起動したときに流れるので、送った側は送り直さない)。
  deliver(id: agent.ID, ev: timeline.Event, signal?: AbortSignal): Promise<void> {
    const e = this.entry(id);
    const sent = timeline.isReceived(ev) ? new timeline.Event({ ...ev, messageID: this.deps.newMessageID() }) : ev;
    return e.op.run(async () => {
      if (await e.isRetired()) throw new ConflictError(errRetired);
      // タスクにいないエージェントと、アーカイブしたタスクの記録を作らないよう、宛先を確かめる
      (await this.find(id, signal)).t.requireActive();
      await this.record(id, e, sent, signal);
      await this.deps.outbox.push(id, sent, signal);
      try {
        await this.startAndFlush(id, e, signal);
      } catch (err) {
        throw new QueuedError({ cause: err });
      }
    });
  }

  // enqueue は deliver と同じく ev を id の時系列に記録して溜め置きに積むが、起動も送信もしない
  // (停止中のエージェントを起こさずに知らせを残すため)。溜めた分は、次に起動したとき、それまでに溜まっていた分に続けて、
  // 新しく送るメッセージより先に流れる。閉じている途中なら、記録も溜め置きもせずに断る。
  // 止まっている相手にだけ使う。動いている相手だと、記録した位置と届いた時点がずれ、発言の書き直しで読まれたと誤って判定される。
  enqueue(id: agent.ID, ev: timeline.Event, signal?: AbortSignal): Promise<void> {
    const e = this.entry(id);
    return e.op.run(async () => {
      if (await e.isRetired()) throw new ConflictError(errRetired);
      // タスクにいないエージェントと、アーカイブしたタスクの記録を作らないよう、宛先を確かめる
      (await this.find(id, signal)).t.requireActive();
      await this.record(id, e, ev, signal);
      await this.deps.outbox.push(id, ev, signal);
    });
  }

  // startAndFlush は動いていなければ起動し、溜まっている分を先頭から流して 1 件ごとに溜め置きから外す。op を持って呼ぶ
  // (op.run は呼ばず、中で rewrite.ts の send を通して mu を取る)。
  // 起動したときに書き直しがまだ済んでいなければ、溜め置きより先に、取り消しの知らせと残っている発言を送る(rewrite.ts)。
  // 送れなかったら、残りを溜めたまま投げる。セッションの記録が消えていたと分かっていれば、先に始め直す用意をする。
  private async startAndFlush(id: agent.ID, e: Entry, signal?: AbortSignal): Promise<Process> {
    await this.requeueLost(id, e, signal);
    const { t, a } = await this.find(id, signal);
    const { p, resumption } = await this.ensureStarted(id, e, t, a, { ok: false }, signal);
    if (resumption.ok) await rewriteImpl.resume(this.internals, id, e, p, resumption.value, "", signal);
    const queued = await this.deps.outbox.list(id, signal);
    for (const ev of queued) {
      await rewriteImpl.send(this.internals, id, e, p, ev);
      await this.deps.outbox.drop(id, 1, signal);
    }
    return p;
  }

  // advance はメッセージを送る前に状態を進める。送った直後に届く turn_end の idle を、あとから上書きしないため。
  // 許可確認を待っているあいだは waiting のままにする(画面の返事待ちを消さないため)。
  private advance(id: agent.ID, e: Entry): Promise<void> {
    return e.mu.run(async () => {
      this.setStatusLocked(id, e, agent.next(e.status, timeline.kindMessage, e.pending.size > 0));
    });
  }

  // ensureStarted は動いているプロセスを返す。なければ起動し、記録を読む仕事を立てる。op を持って呼ぶ。
  // planned はこれから記録する書き直しの再開。無ければ記録から決める(書き直しが済まないうちは、同じ戻り先で起動する)。
  private async ensureStarted(
    id: agent.ID,
    e: Entry,
    t: task.Task,
    a: agent.Agent,
    planned: Maybe<timeline.Resumption>,
    signal?: AbortSignal,
  ): Promise<Started> {
    await this.switchChoice(id, e, t.choice);
    const running = await e.mu.run(async () => {
      if (e.proc !== undefined) return e.proc;
      // stopAll のあとは起動しない。道具はアプリの中で動くので、ここで断る(stop のうしろに積まれた send も、道具の deliver も)
      if (this.closing) throw new ConflictError(errClosing);
      this.setStatusLocked(id, e, agent.statusStarting);
      return undefined;
    });
    if (running !== undefined) return { p: running, resumption: { ok: false } };

    // 起動は mu を外して待つ(op は持ったまま)
    let started: { ok: true; p: Process } | { ok: false; err: unknown };
    let resumption = planned;
    try {
      if (!resumption.ok) resumption = timeline.resumption(await this.deps.timeline.list(id, signal));
      const opts = await this.deps.cli.prepare(await this.spec(t, a, resumption, signal), signal);
      started = { ok: true, p: await this.deps.cli.start(opts, signal) };
    } catch (err) {
      started = { ok: false, err };
    }
    return e.mu.run(async () => {
      if (!started.ok) {
        this.setStatusLocked(id, e, agent.statusStopped);
        throw started.err;
      }
      const p = started.p;
      const done = Promise.withResolvers<void>();
      e.proc = p;
      e.done = done.promise;
      e.choice = t.choice;
      e.started = false;
      e.unread = [];
      // エージェントは呼び出しより長く動くので、呼び出しの signal を引き継がない
      void this.pump(id, e, p, done.resolve).catch((err: unknown) =>
        console.error("エージェントの記録を読めません", { agent: id.toString(), err: errorText(err) }),
      );
      void this.watchCommands(id, e, p).catch((err: unknown) =>
        console.error("コマンドの一覧を保存できません", { agent: id.toString(), err: errorText(err) }),
      );
      void this.watchModels(p).catch((err: unknown) =>
        console.error("モデルの一覧を保存できません", { agent: id.toString(), err: errorText(err) }),
      );
      void this.watchApplied(id, e, p);
      return { p, resumption };
    });
  }

  // switchChoice は手の空いているプロセスに、タスクで選んだモデルとエフォートを効かせる。op を持って呼ぶ。
  // 返事の途中(作業中と返事待ち)では変えず、手が空いてから渡すメッセージで効かせる。
  // 既定に戻すときは、動いているプロセスに戻す手段が無いので止める(呼び出し元が、続きから起動し直す)。
  private async switchChoice(id: agent.ID, e: Entry, want: model.Choice): Promise<void> {
    const p = await e.mu.run(async () => (agent.isIdle(e.status) ? e.proc : undefined));
    if (p === undefined || e.choice.equals(want)) return;
    if (e.choice.resets(want)) {
      await e.stop();
      return;
    }
    await p.applyChoice(want);
    e.choice = want;
    void this.watchApplied(id, e, p);
  }

  // watchApplied は p が実際に使うモデルとエフォートを問い合わせ、効かせた選択と一緒に保存する。
  // 取れないときと、待つあいだに選択かプロセスが替わったときは保存しない。保存の失敗はログに残すだけで、投げない。
  // op は取らない(送信を待たせないため)。choice と proc は読んで比べるだけなので同期で読む。
  private async watchApplied(id: agent.ID, e: Entry, p: Process): Promise<void> {
    const choice = e.choice;
    const got = await p.applied();
    if (!got.ok || e.proc !== p || !e.choice.equals(choice)) return;
    try {
      await this.deps.applied.save({ agent: id, choice, applied: got.value });
    } catch (err) {
      console.error("実際のモデルとエフォートを保存できません", { agent: id.toString(), err: errorText(err) });
    }
  }

  // appliedModel は、id がいまのタスクの選択で実際に使うモデルとエフォートを返す。動いていれば取り直してから、
  // 記録の中から選ぶ(model.appliedOf)。記録が無いか読めないとき、タスクを閉じて id が消えたときは ok が false。
  async appliedModel(id: agent.ID, signal?: AbortSignal): Promise<Maybe<model.Applied>> {
    let t: task.Task;
    try {
      ({ t } = await this.find(id, signal));
    } catch (err) {
      if (err instanceof NotFoundError) return { ok: false };
      throw err;
    }
    const e = this.entry(id);
    const p = await e.mu.run(async () => e.proc);
    if (p !== undefined) await this.watchApplied(id, e, p);
    try {
      return model.appliedOf(await this.deps.applied.list(signal), id, t.choice);
    } catch (err) {
      console.warn("実際のモデルとエフォートの記録を読めません", { agent: id.toString(), err: errorText(err) });
      return { ok: false };
    }
  }

  // watchModels はプロセスが知らせるモデルの一覧を、最後の一覧として保存する。取れないままプロセスが終わったら何もしない。
  private async watchModels(p: Process): Promise<void> {
    const got = await p.models();
    if (got.ok) await this.deps.models.saveLast(got.value);
  }

  // models は画面で選ぶモデルの一覧(先頭は既定)を返す。最後の一覧を読めないときはログに残し、既定だけを返す。
  async models(signal?: AbortSignal): Promise<readonly model.Model[]> {
    let last: readonly model.Model[] = [];
    try {
      last = await this.deps.models.last(signal);
    } catch (err) {
      console.warn("最後のモデルの一覧を読めません", { err: errorText(err) });
    }
    return model.options(last);
  }

  // watchCommands はプロセスが知らせるコマンドの一覧を受け取り、手元に持って最後の一覧として保存する。
  // 一覧が取れないままプロセスが終わったら、何もせずに終わる。保存に失敗してもログに残すだけにする。
  private async watchCommands(id: agent.ID, e: Entry, p: Process): Promise<void> {
    const cmds = await p.commands();
    if (!cmds.ok) return;
    const stale = await e.mu.run(async () => {
      // 新しいプロセスがもう動いていたら、古いプロセスの一覧で上書きしない(終わった直後で proc が無ければ受け取る)
      const stale = e.proc !== undefined && e.proc !== p;
      if (!stale) e.commands = cmds.value;
      return stale;
    });
    if (stale) return;
    try {
      await this.deps.commands.saveLast(cmds.value);
    } catch (err) {
      console.error("コマンドの一覧を保存できません", { agent: id.toString(), err: errorText(err) });
    }
  }

  // commands は入力欄の「/」の候補にするコマンドの一覧を返す。自分のプロセスから届いた一覧があればそれを、
  // 無ければ最後に取れた一覧を、使えるものだけにして返す。最後の一覧を読めないときはログに残して空として扱う。
  async commands(id: agent.ID, signal?: AbortSignal): Promise<readonly command.Command[]> {
    // 読んで返すだけなので mu を通さない(最後に確定した一覧が見える)
    const own = this.entry(id).commands;
    let last: readonly command.Command[] = [];
    try {
      last = await this.deps.commands.last(signal);
    } catch (err) {
      console.warn("最後のコマンドの一覧を読めません", { agent: id.toString(), err: errorText(err) });
    }
    return command.usable(command.prefer(own, last));
  }

  // planUsage はプランの使用率を返す。動いているプロセスに登録順に 1 つずつ問い合わせ、最初に取れた値を返す。
  // 動いているものが 1 つも無ければ、使用率を取るためだけに claude を一時的に起動して問い合わせる。
  // 動いているものが全部断ったときは起こさない(API キーの契約などで、一時的な claude に聞いても同じ答えになる)。
  // 覚えるのは、覚えている値より新しく取った値だけ(並べて呼んだとき、遅れて返った古い値で上書きしない)。
  // 取れなければ、最後に取れた値を返す。一度も取れていなければ ok が false。
  // 問い合わせは mu の外で待つ(ターンの途中の記録の保存と取り合わないように)。
  async planUsage(signal?: AbortSignal): Promise<Maybe<usage.Plan>> {
    let asked = false;
    // oxlint-disable-next-line unicorn/no-useless-spread -- 待つ間に agents が変わっても、始めたときの一覧で回す
    for (const e of [...this.agents.values()]) {
      signal?.throwIfAborted();
      const p = await e.mu.run(async () => e.proc);
      if (p === undefined) continue;
      asked = true;
      const got = await p.planUsage();
      if (got.ok) return this.rememberPlan(got.value);
    }
    if (asked) return this.lastPlan;
    signal?.throwIfAborted();
    const got = await this.probePlan();
    if (got.ok) return this.rememberPlan(got.value);
    return this.lastPlan;
  }

  // rememberPlan は取れた値が覚えている値より新しいときだけ覚え、取れた値を返す。
  private rememberPlan(plan: usage.Plan): Maybe<usage.Plan> {
    const got: Maybe<usage.Plan> = { ok: true, value: plan };
    if (!this.lastPlan.ok || plan.isNewerThan(this.lastPlan.value)) this.lastPlan = got;
    return got;
  }

  // probePlan は一時的な claude で使用率を問い合わせる。走っている問い合わせがあれば、その結果を分け合う(claude は 1 つだけ)。
  // 問い合わせは呼び出し元の間で分け合うので、ひとりの取り消しを伝えない。渡すのは stopAll と killAll で取り消す probeAbort だけ。
  // 終える途中(stopAll のあと)は claude を起こさず、ok が false。取り消した問い合わせも投げずに ok が false。
  private probePlan(): Promise<Maybe<usage.Plan>> {
    if (this.closing) return Promise.resolve({ ok: false });
    if (this.probing === undefined) {
      const signal = this.probeAbort.signal;
      this.probing = this.deps.cli
        .planUsage(this.deps.probe, signal)
        .catch((err: unknown): Maybe<usage.Plan> => {
          if (signal.aborted) return { ok: false };
          throw err;
        })
        .finally(() => {
          this.probing = undefined;
        });
    }
    return this.probing;
  }

  // contextUsage は id のコンテキストの使用率を返す。動いていれば問い合わせ、取れたら覚えて保存し、返す。
  // 動いていないか取れなければ、最後に取れた値を返す。手元に無ければ(起動し直した直後)、保存した値を読んで覚える。
  // 一度も取れていなければ ok が false。閉じている途中(retire のあと)に取れた値は覚えも保存もしない。
  // 保存に失敗しても取れた値を返し、保存した値を読めなければ ok が false にする
  // (どちらもログに残す。使用率のために画面を止めない)。
  // 問い合わせは mu の外で待つ。覚えるのと保存は mu の中で並べる(保存の順が覚えた順とずれないように)。
  async contextUsage(id: agent.ID, signal?: AbortSignal): Promise<Maybe<usage.Context>> {
    const e = this.entry(id);
    const p = await e.mu.run(async () => e.proc);
    const got: Maybe<usage.Context> = p === undefined ? { ok: false } : await p.contextUsage();
    return e.mu.run(async () => {
      // 閉じている途中なら、消したあとにファイルを作り直さないよう、覚えも保存もしない
      if (got.ok && !e.retired) {
        e.context = got;
        await this.saveContextLocked(id, got.value);
      } else if (!e.context.ok) {
        e.context = await this.lastContextLocked(id, signal);
      }
      return e.context;
    });
  }

  // refreshSandbox は動いている id のプロセスに、いまのタスクで組み直したサンドボックスの範囲を送る(エージェントやリポが増えたとき)。
  // プロセスが無いか閉じている途中か、範囲が無ければ何もしない。組めないか送れないときはログに残すだけで、投げない
  // (範囲のために、呼び出し元の道具の結果を変えない)。
  // 並べて呼んでも、あとから組んだ範囲があとに届くよう sandbox で並べる。プロセスは mu で取り、組むのと送るのは mu の外で待つ。
  refreshSandbox(id: agent.ID, signal?: AbortSignal): Promise<void> {
    const e = this.entry(id);
    return e.sandbox.run(async () => {
      const p = await e.mu.run(async () => (e.retired ? undefined : e.proc));
      if (p === undefined) return;
      try {
        const { t, a } = await this.find(id, signal);
        const opts = await this.deps.spec(t, a, signal);
        if (!opts.sandbox.ok) return;
        await p.applySandbox(opts.sandbox.value);
      } catch (err) {
        console.error("サンドボックスの範囲を送り直せません", { agent: id.toString(), err: errorText(err) });
      }
    });
  }

  // saveContextLocked は取れた値を保存する。失敗はログに残すだけにする。mu を持って呼ぶ。
  private async saveContextLocked(id: agent.ID, c: usage.Context): Promise<void> {
    try {
      await this.deps.contexts.save(id, c);
    } catch (err) {
      console.error("コンテキストの使用率を保存できません", { agent: id.toString(), err: errorText(err) });
    }
  }

  // lastContextLocked は保存した値を読む。読めなければログに残して ok が false。mu を持って呼ぶ。
  private async lastContextLocked(id: agent.ID, signal?: AbortSignal): Promise<Maybe<usage.Context>> {
    try {
      return await this.deps.contexts.last(id, signal);
    } catch (err) {
      console.warn("保存したコンテキストの使用率を読めません", { agent: id.toString(), err: errorText(err) });
      return { ok: false };
    }
  }

  // spec は起動の指定を組み、セッション ID があれば resume に入れる。
  // 書き直しが済んでいなければ、戻り先も入れる(戻り先が無ければ再開せず、新しいセッションで始める)。
  private async spec(
    t: task.Task,
    a: agent.Agent,
    resumption: Maybe<timeline.Resumption>,
    signal?: AbortSignal,
  ): Promise<StartOptions> {
    const opts = await this.deps.spec(t, a, signal);
    const s = a.session();
    const resume = s.ok ? s.value : agent.zeroSessionID;
    if (!resumption.ok || !resumption.value.rewound) return { ...opts, resume, resumeAt: "" };
    const resumeAt = resumption.value.resumeAt;
    return { ...opts, resume: resumeAt === "" ? agent.zeroSessionID : resume, resumeAt };
  }

  // interrupt は今のターンを中断する。プロセスがなければ何もしない。
  interrupt(id: agent.ID, _signal?: AbortSignal): Promise<void> {
    const e = this.entry(id);
    return e.op.run(async () => {
      const p = await e.mu.run(async () => e.proc);
      if (p === undefined) return;
      await p.interrupt();
    });
  }

  // respondPermission は待っている許可確認に返事をし、その結果を保存する。待っていない ID は NotFoundError。
  respondPermission(id: agent.ID, requestID: string, allow: boolean, signal?: AbortSignal): Promise<void> {
    const e = this.entry(id);
    return e.op.run(async () => {
      const { req, p } = await e.waiting(requestID);
      await p.respondPermission(requestID, allow, req.input, timeline.denyMessage(req.toolName));
      const outcome = allow ? timeline.outcomeAllow : timeline.outcomeDeny;
      await this.resolve(
        id,
        e,
        new timeline.Event({
          kind: timeline.kindPermissionResolved,
          at: this.deps.now(),
          requestID,
          outcome,
        }),
        signal,
      );
    });
  }

  // answerQuestion は待っている質問(AskUserQuestion)に答える。answers は質問の文 → 答え。
  // 元の入力に answers を足して許可として返し、答えと一緒に保存する。
  // 待っていない ID は NotFoundError、質問でない確認や答えの足りないときは ValidationError(どちらも何も送らない)。
  answerQuestion(
    id: agent.ID,
    requestID: string,
    answers: ReadonlyMap<string, string>,
    signal?: AbortSignal,
  ): Promise<void> {
    const e = this.entry(id);
    return e.op.run(async () => {
      const { req, p } = await e.waiting(requestID);
      const input = timeline.answeredInput(req.toolName, req.input, answers);
      await p.respondPermission(requestID, true, input, "");
      await this.resolve(
        id,
        e,
        new timeline.Event({
          kind: timeline.kindPermissionResolved,
          at: this.deps.now(),
          requestID,
          outcome: timeline.outcomeAllow,
          answers: new Map(answers),
        }),
        signal,
      );
    });
  }

  // resolve は返事を送った許可確認を待ちから外し、結果を保存して状態を進める。op を持って呼ぶ。
  private resolve(id: agent.ID, e: Entry, ev: timeline.Event, signal?: AbortSignal): Promise<void> {
    return e.mu.run(async () => {
      // 返事のあいだにプロセスが終わったか確認が取り下げられたときは、無効として記録済み。二重に記録しない。
      if (!e.pending.has(ev.requestID)) return;
      e.pending.delete(ev.requestID);
      await this.recordLocked(id, ev, signal);
      this.setStatusLocked(id, e, agent.next(e.status, ev.kind, e.pending.size > 0));
    });
  }

  // stop はプロセスを止め、記録を読み終えるまで待つ。プロセスがなければ何もしない。
  stop(id: agent.ID, _signal?: AbortSignal): Promise<void> {
    const e = this.entry(id);
    return e.op.run(() => e.stop());
  }

  // retire はプロセスを止め、以後の send・deliver を ConflictError で断る(タスクを閉じる途中に、起こさないため)。
  // 止めるのに失敗しても断ったままにする。閉じるのをやめるときは reinstate で戻す。
  retire(id: agent.ID, _signal?: AbortSignal): Promise<void> {
    const e = this.entry(id);
    return e.op.run(async () => {
      await e.mu.run(async () => {
        e.retired = true;
      });
      await e.stop();
    });
  }

  // reinstate は retire で断っていたのをやめる。失敗しない(reject しない)。
  // op は起動と停止を挟んで持たれるので、空くのを待つ Promise を返す。
  reinstate(id: agent.ID): Promise<void> {
    const e = this.entry(id);
    return e.op.run(() =>
      e.mu.run(async () => {
        e.retired = false;
      }),
    );
  }

  // stopAll は全部のプロセスを並行して止め、全部終わるまで待つ。止められなかったものはログに残すだけで、reject しない。
  async stopAll(): Promise<void> {
    this.closing = true;
    // 走っている一時的な claude も取り消し、止め終わるまで待つ(アプリが終わったあとに残さない)
    this.probeAbort.abort();
    const probing = this.probing;
    const agents = [...this.agents.entries()];
    await Promise.all([
      ...agents.map(([key, e]) =>
        e.op
          .run(() => e.stop())
          .catch((err: unknown) => console.error("エージェントを止められません", { agent: key, err: errorText(err) })),
      ),
      probing?.catch((err: unknown) =>
        console.error("使用率を取るための claude を止められません", { err: errorText(err) }),
      ),
    ]);
  }

  // killAll は動いているプロセスを全部、子孫ごとすぐに止める。同期で、止まるのを待たない。
  // 片づけ(stopAll)が上限の時間に当たったときに呼ぶ。そのときは op が詰まっている(stop が終わらない)前提なので、
  // Serial の決まりの例外として op も mu も取らずに proc を読む。同期で読むだけなので、最後に確定した proc が見える。
  // 起動の途中で proc がまだ入っていないものは止められない(起動はあとで stopAll が止める。アプリはもう終える)。
  killAll(): void {
    // closing は立てない。killAll は stopAll の片づけが上限に当たったときにだけ呼ぶので、closing はもう立っている
    // (一時的な claude も新しくは起こさない)。ここで立てると、止めたあとに起動し直す使い方を断ってしまう。
    // 走っている一時的な claude は、取り消すと adapter が同期で子孫ごと止める(止まるのは待たない)
    this.probeAbort.abort();
    // kill は投げない決まりだが、1 つが投げても残りを止める
    for (const [key, e] of this.agents) {
      try {
        e.proc?.kill();
      } catch (err) {
        console.error("エージェントを止められません", { agent: key, err: errorText(err) });
      }
    }
  }

  // status は手元の状態を返す。知らない ID は stopped。読んで返すだけなので同期のまま(最後に確定した値が見える)。
  status(id: agent.ID): agent.Status {
    return this.entry(id).status;
  }

  // timeline は記録を画面の項目に組む。いま待っている許可確認は pending、それ以外の未解決は expired になる。
  // リードの会話は、エージェントとのやり取りを作業の行にして組む(timeline.buildLead)。
  // タスクを閉じて消えたエージェントは、記録も消えているので空を返す(閉じた直後の取り直しでエラーを出さない)。
  async timeline(id: agent.ID, signal?: AbortSignal): Promise<readonly timeline.Item[]> {
    let a: agent.Agent;
    try {
      ({ a } = await this.find(id, signal));
    } catch (err) {
      if (err instanceof NotFoundError) return [];
      throw err;
    }
    const build = agent.isLead(a.role) ? timeline.buildLead : timeline.build;
    const s = a.session();
    const e = this.entry(id);
    // 記録と待ちの一覧を同じ時点で見る(mu の中で保存と待ちの出し入れをしているので)
    return e.mu.run(async () => {
      const evs = await this.deps.timeline.list(id, signal);
      const points = timeline.rewritable(evs, s.ok ? s.value.toString() : "");
      return build(evs, (requestID) => e.pending.has(requestID), new Set(points.keys()));
    });
  }

  // pump はプロセスの記録を events が閉じるまで読み続け、終わったら exited で片づける。mu だけを取り、op は取らない
  // (stop が op を持ったまま done を待つため)。events の読み手はここだけ。
  // 途中でやめると CLI のプロセス側の送り手が詰まるので、保存に失敗しても読み続ける。
  private async pump(id: agent.ID, e: Entry, p: Process, done: () => void): Promise<void> {
    try {
      try {
        for await (const ev of p.events()) {
          await this.handle(id, e, ev);
        }
      } finally {
        // 読むのが投げて終わっても、待ちと状態を片づけ、次の send が起動できるようにする
        await this.exited(id, e);
      }
    } finally {
      done();
    }
  }

  // handle はプロセスから届いた記録を 1 件扱う。保存 → 発行 → 状態の更新の順。保存に失敗したら何も発行せず、待ちも変えない。
  private async handle(id: agent.ID, e: Entry, ev: timeline.Event): Promise<void> {
    const session = await e.mu.run(async () => {
      // セッションが無かったことは、終わったあとに始め直して利用者に知らせる。続く「終了しました」のエラーも出さない
      if (timeline.isSessionLost(ev.kind) || (e.lost && timeline.isError(ev.kind))) {
        e.lost = true;
        return false;
      }
      if (timeline.isSession(ev.kind)) {
        e.started = true;
        e.unread = [];
      }
      // 答えたのとすれ違って取り下げが届いたときは、答えた結果を記録済み。二重に記録しない。
      if (timeline.isPermissionResolved(ev.kind) && !e.pending.has(ev.requestID)) return false;
      try {
        await this.deps.timeline.append(id, ev);
      } catch (err) {
        console.error("エージェントの記録を保存できません", {
          agent: id.toString(),
          kind: ev.kind,
          err: errorText(err),
        });
        return false;
      }
      // 発行より先に待ちを出し入れする。発行を受けて画面が timeline を取り直したとき、記録と待ちが食い違わないように。
      if (timeline.isPermission(ev.kind)) {
        e.pending.set(ev.requestID, { toolName: ev.toolName, input: ev.input });
      }
      if (timeline.isPermissionResolved(ev.kind)) {
        e.pending.delete(ev.requestID);
      }
      this.deps.publisher.publish({ type: "AgentEventAppended", agent: id, event: ev });
      this.setStatusLocked(id, e, agent.next(e.status, ev.kind, e.pending.size > 0));
      return timeline.isSession(ev.kind);
    });

    if (session) {
      try {
        await this.saveSession(id, ev.sessionID);
      } catch (err) {
        console.error("セッション ID を保存できません", { agent: id.toString(), err: errorText(err) });
      }
    }
  }

  // saveSession はエージェントのセッション ID をタスクに保存する。
  private async saveSession(id: agent.ID, raw: string): Promise<void> {
    const sid = agent.newSessionID(raw);
    await this.updateAgent(id, (a) => a.withSession(sid));
  }

  // updateAgent は保存してあるエージェントを読み直し、fn を当てて書き込む。
  // 同じタスクの別のエージェントの pump や ws_spawn も同時にタスクを書くので、読み直しと書き込みを update の中で行う。
  private async updateAgent(id: agent.ID, fn: (a: agent.Agent) => agent.Agent, signal?: AbortSignal): Promise<void> {
    const t = await this.deps.agents.findByAgent(id, signal);
    await this.deps.agents.update(t.id, (cur) => cur.replaceAgent(fn(cur.agent(id))), signal);
  }

  // exited はプロセスが終わったあとの片づけ。待っていた許可確認を無効として記録し、stopped にする。
  // 次の send が新しいプロセスを起動できるよう、proc を外すのと状態を変えるのを同じ区間で行う。
  private exited(id: agent.ID, e: Entry): Promise<void> {
    return e.mu.run(async () => {
      for (const requestID of [...e.pending.keys()].sort(compare)) {
        e.pending.delete(requestID);
        const ev = new timeline.Event({
          kind: timeline.kindPermissionResolved,
          at: this.deps.now(),
          requestID,
          outcome: timeline.outcomeExpired,
        });
        try {
          await this.recordLocked(id, ev);
        } catch (err) {
          console.error("許可確認の無効を保存できません", { agent: id.toString(), err: errorText(err) });
        }
      }
      e.proc = undefined;
      e.done = undefined;
      this.setStatusLocked(id, e, agent.statusStopped);
      if (e.lost) {
        // 溜め置きは op を持って触るので、pump の外でする(op を持ったまま pump の終わりを待つ stop と詰まらないように)
        void this.restartLost(id, e).catch((err: unknown) =>
          console.error("消えたセッションを始め直せません", { agent: id.toString(), err: errorText(err) }),
        );
      }
    });
  }

  // restartLost は、セッションの記録が消えていて終わったエージェントを、新しいセッションで始め直す。本体は recover.ts。
  private restartLost(id: agent.ID, e: Entry): Promise<void> {
    return recover.restartLost(this.internals, id, e);
  }

  // requeueLost は、セッションの記録が消えていたなら、始め直す用意をする。op を持って呼ぶ。本体は recover.ts。
  private requeueLost(id: agent.ID, e: Entry, signal?: AbortSignal): Promise<void> {
    return recover.requeueLost(this.internals, id, e, signal);
  }

  private async find(id: agent.ID, signal?: AbortSignal): Promise<{ t: task.Task; a: agent.Agent }> {
    const t = await this.deps.agents.findByAgent(id, signal);
    return { t, a: t.agent(id) };
  }

  // record は e.mu を取って recordLocked を呼ぶ。op を持って呼ぶ(send・deliver・enqueue と、recover.ts と rewrite.ts)。
  private record(id: agent.ID, e: Entry, ev: timeline.Event, signal?: AbortSignal): Promise<void> {
    return e.mu.run(() => this.recordLocked(id, ev, signal));
  }

  // recordLocked は記録を保存し、成功したら発行する。e.mu を持って呼ぶ(mu.run は呼ばない)。
  private async recordLocked(id: agent.ID, ev: timeline.Event, signal?: AbortSignal): Promise<void> {
    await this.deps.timeline.append(id, ev, signal);
    this.deps.publisher.publish({ type: "AgentEventAppended", agent: id, event: ev });
  }

  // recordAll は e.mu を取り、evs を 1 回の書き込みで保存し、成功したら順に発行する。op を持って呼ぶ(rewrite.ts)。
  private recordAll(id: agent.ID, e: Entry, evs: readonly timeline.Event[], signal?: AbortSignal): Promise<void> {
    return e.mu.run(async () => {
      await this.deps.timeline.appendAll(id, evs, signal);
      for (const event of evs) this.deps.publisher.publish({ type: "AgentEventAppended", agent: id, event });
    });
  }

  // setStatusLocked は状態を変え、変わったら発行する。e.mu を持って呼ぶ(発行の順を状態の順とそろえるため。mu.run は呼ばない)。
  private setStatusLocked(id: agent.ID, e: Entry, st: agent.Status): void {
    if (st === e.status) return;
    e.status = st;
    this.deps.publisher.publish({ type: "AgentStatusChanged", agent: id, status: st });
  }

  private isClosing(): boolean {
    return this.closing;
  }
}
