// app/session のテスト用のフェイク。
// テストを持たない補助。テストのファイルからだけ import する。発行先のフェイクは apptest の Recorder を使う。
// Manager は投げっぱなしの仕事(pump など)からも呼ぶので、フェイクは書き換えるたびに Watch に知らせ、
// テストは Watch.until で「条件が成り立つまで」待つ(固定の sleep で待たない)。
import type * as activity from "../../../domain/activity/activity";
import type * as agent from "../../../domain/agent/agent";
import type * as attachment from "../../../domain/attachment/attachment";
import type * as command from "../../../domain/command/command";
import { NotFoundError } from "../../../domain/errors";
import * as model from "../../../domain/model/model";
import type * as sandbox from "../../../domain/sandbox/sandbox";
import type * as task from "../../../domain/task/task";
import type * as timeline from "../../../domain/timeline/timeline";
import type * as usage from "../../../domain/usage/usage";
import type { Adapter as SessionAdapter, Catalog, Process as SessionProcess, StartOptions } from "../cli";
import type { ConfigRoots as SessionConfigRoots } from "../deps";
import type {
  AgentStore as SessionAgentStore,
  AppliedStore as SessionAppliedStore,
  CommandStore as SessionCommandStore,
  ContextStore as SessionContextStore,
  ModelStore as SessionModelStore,
  Outbox as SessionOutbox,
  TimelineRepository,
} from "../repository";

// Watch はフェイクの書き換えを知らせ、条件が成り立つのを待つ。
export class Watch {
  private readonly listeners = new Set<() => void>();

  // notify はフェイクが書き換わったことを知らせる。
  notify(): void {
    // oxlint-disable-next-line unicorn/no-useless-spread -- 呼ぶ間に受け手が増減しても、始めたときの一覧で回す
    for (const l of [...this.listeners]) {
      l();
    }
  }

  // until は cond が true になるまで待つ。cond は今と、知らせが来るたびに見直す。
  // timeoutMs までに成り立たなければ、what を添えて投げる。
  async until(what: string, cond: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
    let dirty = true;
    let timedOut = false;
    let wake: (() => void) | undefined;
    const listener = (): void => {
      dirty = true;
      wake?.();
    };
    this.listeners.add(listener);
    const timer = setTimeout(() => {
      timedOut = true;
      wake?.();
    }, timeoutMs);
    try {
      for (;;) {
        if (dirty) {
          dirty = false;
          if (await cond()) return;
          continue;
        }
        if (timedOut) throw new Error(`${what} を ${timeoutMs} ミリ秒待っても、成り立ちませんでした`);
        await new Promise<void>((r) => {
          wake = r;
        });
        wake = undefined;
      }
    } finally {
      clearTimeout(timer);
      this.listeners.delete(listener);
    }
  }
}

// ConfigRoots は ConfigRoots のフェイク。calls に、用意した相手を順に残す(テストは起動の指定を組んだ順もここに足す)。
export class ConfigRoots implements SessionConfigRoots {
  readonly calls: string[] = [];
  err: unknown;

  async prepare(a: agent.Agent): Promise<void> {
    this.calls.push(`prepare ${a.id.toString()}`);
    if (this.err !== undefined) throw this.err;
  }
}

// Adapter は session の Adapter のフェイク。start のたびに新しい Process を作り、指定と一緒に記録する。
export class Adapter implements SessionAdapter {
  private readonly watch: Watch;
  private readonly ai: model.AI; // 起動するプロセスの AI
  private readonly opts: StartOptions[] = [];
  private readonly procs: Process[] = [];
  private err: unknown;
  private prepareErr: unknown;
  private prepareEnv: readonly string[] = [];
  private gate: Promise<void> | undefined;
  private plan: usage.Plan | undefined;
  private readonly planOpts: StartOptions[] = [];
  private readonly planSignals: (AbortSignal | undefined)[] = [];
  private planGate: Promise<void> | undefined;
  private nextSend: { readonly after: number; readonly err: unknown } | undefined;

  constructor(watch: Watch, ai: model.AI = "claude") {
    this.watch = watch;
    this.ai = ai;
  }

  // failPrepare は以後の prepare が err を投げるようにする。undefined で元に戻す。
  failPrepare(err: unknown): void {
    this.prepareErr = err;
  }

  // addOnPrepare は以後の prepare が、指定の env の末尾に env を足して返すようにする。
  addOnPrepare(...env: string[]): void {
    this.prepareEnv = [...env];
  }

  // prepare は failPrepare のエラーを投げるか、addOnPrepare の env を足した指定を返す。元の指定は変えない。
  async prepare(opts: StartOptions): Promise<StartOptions> {
    if (this.prepareErr !== undefined) throw this.prepareErr;
    if (this.prepareEnv.length > 0) {
      return { ...opts, env: [...opts.env, ...this.prepareEnv] };
    }
    return opts;
  }

  // failStart は以後の start が err を投げるようにする。undefined で元に戻す。
  failStart(err: unknown): void {
    this.err = err;
  }

  // holdStart は以後の start を、返した関数が呼ばれるまで待たせる(起動の途中に割り込むテストのため)。
  holdStart(): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.gate = promise;
    return () => {
      this.gate = undefined;
      resolve();
    };
  }

  // failNextSend は、次に起動するプロセスだけ、sendUser を after 回通したあとに err を投げるようにする。
  failNextSend(after: number, err: unknown): void {
    this.nextSend = { after, err };
  }

  async start(opts: StartOptions): Promise<Process> {
    // 待たされていることをテストから見られるよう、待つ前に知らせる
    this.watch.notify();
    if (this.gate !== undefined) await this.gate;
    if (this.err !== undefined) throw this.err;
    const p = new Process(this.watch);
    p.ai = this.ai;
    if (this.nextSend !== undefined) p.failSend(this.nextSend.after, this.nextSend.err);
    this.nextSend = undefined;
    this.opts.push(opts);
    this.procs.push(p);
    this.watch.notify();
    return p;
  }

  // catalog は使わない(Manager は呼ばない)。取れなかったことにする。
  async catalog(): Promise<Catalog | undefined> {
    return undefined;
  }

  // setPlanUsage は以後の planUsage(一時的な claude での問い合わせ)が返す値を決める(既定は undefined)。
  setPlanUsage(v: usage.Plan | undefined): void {
    this.plan = v;
  }

  // holdPlanUsage は以後の planUsage を、返した関数が呼ばれるまで待たせる(問い合わせの途中に割り込むテストのため)。
  // 待っているあいだに取り消されても、返した関数が呼ばれるまで終わらない(本物が claude を止め終わるのを待つのに当たる)。
  holdPlanUsage(): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.planGate = promise;
    return () => {
      this.planGate = undefined;
      resolve();
    };
  }

  // planUsage は呼ばれた指定と signal を記録し、setPlanUsage の値を返す。取り消されていたら signal.reason を投げる。
  async planUsage(opts: StartOptions, signal?: AbortSignal): Promise<usage.Plan | undefined> {
    this.planOpts.push(opts);
    this.planSignals.push(signal);
    this.watch.notify();
    if (this.planGate !== undefined) await this.planGate;
    if (signal?.aborted) throw signal.reason;
    return this.plan;
  }

  // planProbeSignals は planUsage に渡された signal を順に返す。
  planProbeSignals(): (AbortSignal | undefined)[] {
    return [...this.planSignals];
  }

  // planProbes は planUsage に渡された指定を順に返す。
  planProbes(): StartOptions[] {
    return [...this.planOpts];
  }

  // starts は start に渡された指定を順に返す。
  starts(): StartOptions[] {
    return [...this.opts];
  }

  // processes は起動した Process を起動した順に返す。
  processes(): Process[] {
    return [...this.procs];
  }

  // last は最後に起動した Process を返す。まだ無ければ投げる(テストの前提が崩れている)。
  last(): Process {
    const p = this.procs.at(-1);
    if (p === undefined) throw new Error("まだ起動していません");
    return p;
  }
}

// Response は respondPermission への 1 回の呼び出し。
export type Response = {
  readonly requestID: string;
  readonly allow: boolean;
  readonly input: unknown;
  readonly denyMessage: string;
};

// Process は session の Process のフェイク。emit で記録を、emitCommands で一覧を流し込み、close か stop で終わらせる。
// events() は本物と同じく読み手 1 人だけで、2 回目の呼び出しは投げる。
export class Process implements SessionProcess {
  private readonly watch: Watch;
  private readonly buffered: timeline.Event[] = [];
  private closed = false;
  private reading = false;
  private wake: (() => void) | undefined;
  private commandsSent = false;
  private readonly commandList = Promise.withResolvers<command.Command[] | undefined>();

  private readonly modelList = Promise.withResolvers<model.Model[] | undefined>();
  private readonly choiceList: model.Choice[] = [];
  private choiceErr: unknown;

  private sendErr: unknown;
  private sendOK = 0; // sendErr があるとき、まだ通す回数
  private readonly sentTexts: string[] = [];
  private readonly sentIDs: string[] = [];
  private readonly sentRecordIDList: string[] = [];
  private readonly sentImageList: attachment.Attachment[][] = [];
  private interruptCount = 0;
  private readonly responseList: Response[] = [];
  private stopCount = 0;
  private stopGate: Promise<void> | undefined;
  private killCount = 0;
  private killErr: unknown;
  ai: model.AI = "claude";
  private plan: usage.Plan | undefined;
  private context: usage.Context | undefined;
  private appliedValue: model.Applied | undefined;
  private activityList: readonly activity.Activity[] = [];
  private activityListener: () => void = () => {};
  private contextGate: Promise<void> | undefined;
  private contextAskCount = 0;
  private readonly sandboxList: sandbox.Scope[] = [];
  private sandboxErr: unknown;
  private sandboxGate: Promise<void> | undefined;

  constructor(watch: Watch) {
    this.watch = watch;
  }

  events(): AsyncIterable<timeline.Event> {
    if (this.reading) throw new Error("events の読み手は 1 人だけです");
    this.reading = true;
    return this.iterate();
  }

  private async *iterate(): AsyncGenerator<timeline.Event> {
    for (;;) {
      const ev = this.buffered.shift();
      if (ev !== undefined) {
        yield ev;
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((r) => {
        this.wake = r;
      });
      this.wake = undefined;
    }
  }

  commands(): Promise<command.Command[] | undefined> {
    return this.commandList.promise;
  }

  models(): Promise<model.Model[] | undefined> {
    return this.modelList.promise;
  }

  // emitModels はモデルの一覧を流す。
  emitModels(models: model.Model[]): void {
    this.modelList.resolve(models);
  }

  // failApplyChoice は以後の applyChoice が、何も受け取らずに err を投げるようにする。
  failApplyChoice(err: unknown): void {
    this.choiceErr = err;
  }

  async applyChoice(choice: model.Choice): Promise<void> {
    if (this.choiceErr !== undefined) throw this.choiceErr;
    this.choiceList.push(choice);
    this.watch.notify();
  }

  // choices は applyChoice が受け取った値を順に返す。
  choices(): model.Choice[] {
    return [...this.choiceList];
  }

  // emit は記録を 1 件流す。閉じたあとは捨てる。
  emit(ev: timeline.Event): void {
    if (this.closed) return;
    this.buffered.push(ev);
    this.wake?.();
  }

  // emitCommands はコマンドの一覧を流す。本物と同じく最初の 1 回だけ流し、2 回目以降と閉じたあとは捨てる。
  emitCommands(cmds: command.Command[]): void {
    if (this.closed || this.commandsSent) return;
    this.commandsSent = true;
    this.commandList.resolve(cmds);
  }

  // close はプロセスが終わったことにして events と commands を閉じる。何度呼んでもよい。
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.commandList.resolve(undefined);
    this.modelList.resolve(undefined);
    this.wake?.();
  }

  // setPlanUsage は以後の planUsage が返す値を決める(既定は undefined)。
  setPlanUsage(v: usage.Plan | undefined): void {
    this.plan = v;
    this.watch.notify();
  }

  async planUsage(): Promise<usage.Plan | undefined> {
    return this.plan;
  }

  // setApplied は以後の applied が返す値を決める(既定は undefined)。
  setApplied(v: model.Applied): void {
    this.appliedValue = v;
  }

  async applied(): Promise<model.Applied | undefined> {
    return this.appliedValue;
  }

  // setActivities は activities が返す値を替え、変わったことを知らせる。
  setActivities(v: readonly activity.Activity[]): void {
    this.activityList = v;
    this.activityListener();
  }

  activities(): readonly activity.Activity[] {
    return this.activityList;
  }

  onActivities(listener: () => void): void {
    this.activityListener = listener;
  }

  // setContextUsage は以後の contextUsage が返す値を決める(既定は undefined)。
  setContextUsage(v: usage.Context | undefined): void {
    this.context = v;
    this.watch.notify();
  }

  // holdContextUsage は以後の contextUsage を、返した関数が呼ばれるまで待たせる(問い合わせの途中に割り込むテストのため)。
  holdContextUsage(): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.contextGate = promise;
    return () => {
      this.contextGate = undefined;
      resolve();
    };
  }

  // contextAsks は contextUsage が呼ばれた回数を返す。
  contextAsks(): number {
    return this.contextAskCount;
  }

  async contextUsage(): Promise<usage.Context | undefined> {
    this.contextAskCount++;
    this.watch.notify();
    if (this.contextGate !== undefined) await this.contextGate;
    return this.context;
  }

  // failApplySandbox は以後の applySandbox が、何も受け取らずに err を投げるようにする。
  failApplySandbox(err: unknown): void {
    this.sandboxErr = err;
  }

  // holdApplySandbox は以後の applySandbox を、受け取ったあと返した関数が呼ばれるまで待たせる(送る途中に割り込むテストのため)。
  holdApplySandbox(): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.sandboxGate = promise;
    return () => {
      this.sandboxGate = undefined;
      resolve();
    };
  }

  async applySandbox(scope: sandbox.Scope): Promise<void> {
    if (this.sandboxErr !== undefined) throw this.sandboxErr;
    this.sandboxList.push(scope);
    this.watch.notify();
    if (this.sandboxGate !== undefined) await this.sandboxGate;
  }

  // sandboxes は applySandbox が受け取った範囲を順に返す。
  sandboxes(): sandbox.Scope[] {
    return [...this.sandboxList];
  }

  // failSend は以後の sendUser を after 回だけ通し、そのあとは err を投げるようにする(何も送らない)。
  // err が undefined なら元に戻す。
  failSend(after: number, err: unknown): void {
    this.sendOK = after;
    this.sendErr = err;
  }

  async sendUser(
    text: string,
    images: readonly attachment.Attachment[],
    messageID: string,
    recordID = "",
  ): Promise<void> {
    if (this.sendErr !== undefined) {
      if (this.sendOK === 0) throw this.sendErr;
      this.sendOK--;
    }
    this.sentTexts.push(text);
    this.sentIDs.push(messageID);
    this.sentRecordIDList.push(recordID);
    this.sentImageList.push([...images]);
    this.watch.notify();
  }

  async interrupt(): Promise<void> {
    this.interruptCount++;
    this.watch.notify();
  }

  async respondPermission(requestID: string, allow: boolean, input: unknown, denyMessage: string): Promise<void> {
    this.responseList.push({ requestID, allow, input, denyMessage });
    this.watch.notify();
  }

  // holdStop は以後の stop を、返した関数が呼ばれるまで待たせる(止めるのが詰まったときを確かめるテストのため)。
  holdStop(): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.stopGate = promise;
    return () => {
      this.stopGate = undefined;
      resolve();
    };
  }

  // stop は本物と同じく、止めたあとに events を閉じる。holdStop で待たされているあいだは閉じない。
  async stop(): Promise<void> {
    this.stopCount++;
    this.watch.notify();
    if (this.stopGate !== undefined) await this.stopGate;
    this.close();
    this.watch.notify();
  }

  // failKill は以後の kill が、数えたあとに err を投げるようにする(本物は投げない。Manager の守りを確かめるため)。
  failKill(err: unknown): void {
    this.killErr = err;
  }

  // kill は呼ばれた回数を数えるだけ。本物と違い、events は閉じない(止めたあとの Manager の動きは見ない)。
  kill(): void {
    this.killCount++;
    this.watch.notify();
    if (this.killErr !== undefined) throw this.killErr;
  }

  // sentMessageIDs は sendUser に渡された発言の ID を順に返す。
  sentMessageIDs(): string[] {
    return [...this.sentIDs];
  }

  // sentRecordIDs は sendUser に渡された、記録での発言の ID を順に返す。
  sentRecordIDs(): string[] {
    return [...this.sentRecordIDList];
  }

  // sent は sendUser に渡された本文を順に返す。
  sent(): string[] {
    return [...this.sentTexts];
  }

  // sentImages は sendUser に渡された画像を順に返す。
  sentImages(): attachment.Attachment[][] {
    return [...this.sentImageList];
  }

  // interrupts は interrupt が呼ばれた回数を返す。
  interrupts(): number {
    return this.interruptCount;
  }

  // responses は respondPermission への呼び出しを順に返す。
  responses(): Response[] {
    return [...this.responseList];
  }

  // stops は stop が呼ばれた回数を返す。
  stops(): number {
    return this.stopCount;
  }

  // kills は kill が呼ばれた回数を返す。
  kills(): number {
    return this.killCount;
  }
}

// AgentStore は session の AgentStore のインメモリ実装。
export class AgentStore implements SessionAgentStore {
  private readonly watch: Watch;
  private readonly items: task.Task[];
  private findGate: Promise<void> | undefined;
  private findWaiting = 0;

  constructor(watch: Watch, ...ts: task.Task[]) {
    this.watch = watch;
    this.items = [...ts];
  }

  // holdFind は以後の findByAgent を、返した関数が呼ばれるまで待たせる(順番待ちを確かめるテストのため)。
  // 返す値は待ったあとに読む(待つあいだの書き込みが見える形)。
  holdFind(): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.findGate = promise;
    return () => {
      this.findGate = undefined;
      resolve();
    };
  }

  // findsWaiting は holdFind で待たされている findByAgent の数を返す。
  findsWaiting(): number {
    return this.findWaiting;
  }

  async findByAgent(id: agent.ID): Promise<task.Task> {
    if (this.findGate !== undefined) {
      this.findWaiting++;
      this.watch.notify();
      await this.findGate;
      this.findWaiting--;
    }
    const t = this.items.find((it) => it.members().some((a) => a.id.equals(id)));
    if (t === undefined) throw new NotFoundError(`agent ${id.toString()}`);
    return t;
  }

  async save(t: task.Task): Promise<void> {
    const i = this.items.findIndex((it) => it.id.equals(t.id));
    if (i >= 0) {
      this.items[i] = t;
    } else {
      this.items.push(t);
    }
    this.watch.notify();
  }

  // update は本物と同じく、読んでから書くまでを割り込ませない(fn は同期なので、await を挟まずに書く)。
  async update(id: task.ID, fn: (cur: task.Task) => task.Task): Promise<task.Task> {
    const i = this.items.findIndex((it) => it.id.equals(id));
    const cur = this.items[i];
    if (cur === undefined) throw new NotFoundError(`task ${id.toString()}`);
    const next = fn(cur);
    this.items[i] = next;
    this.watch.notify();
    return next;
  }
}

// Outbox は session の Outbox のインメモリ実装。キーは agent.ID の toString()。
export class Outbox implements SessionOutbox {
  private readonly watch: Watch;
  private readonly events = new Map<string, timeline.MessageEvent[]>();
  private listGate: Promise<void> | undefined;
  private listWaiting = 0;

  constructor(watch: Watch) {
    this.watch = watch;
  }

  private of(id: agent.ID): timeline.MessageEvent[] {
    return this.events.get(id.toString()) ?? [];
  }

  async push(id: agent.ID, ev: timeline.MessageEvent): Promise<void> {
    this.events.set(id.toString(), [...this.of(id), ev]);
    this.watch.notify();
  }

  async prepend(id: agent.ID, evs: readonly timeline.MessageEvent[]): Promise<void> {
    this.events.set(id.toString(), [...evs, ...this.of(id)]);
    this.watch.notify();
  }

  // holdList は以後の list を、返した関数が呼ばれるまで待たせる(順番待ちを確かめるテストのため)。
  holdList(): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.listGate = promise;
    return () => {
      this.listGate = undefined;
      resolve();
    };
  }

  // listsWaiting は holdList で待たされている list の数を返す。
  listsWaiting(): number {
    return this.listWaiting;
  }

  async list(id: agent.ID): Promise<timeline.MessageEvent[]> {
    if (this.listGate !== undefined) {
      this.listWaiting++;
      this.watch.notify();
      await this.listGate;
      this.listWaiting--;
    }
    return [...this.of(id)];
  }

  async drop(id: agent.ID, n: number): Promise<void> {
    this.events.set(id.toString(), this.of(id).slice(n));
    this.watch.notify();
  }

  async replace(id: agent.ID, evs: readonly timeline.MessageEvent[]): Promise<void> {
    this.events.set(id.toString(), [...evs]);
    this.watch.notify();
  }
}

// Timeline は session の TimelineRepository のインメモリ実装。キーは agent.ID の toString()。
export class Timeline implements TimelineRepository {
  private readonly watch: Watch;
  private readonly events = new Map<string, timeline.Event[]>();
  private err: unknown;
  private errAfterWrite: unknown;
  private listErr: unknown;
  private rejectedCount = 0;
  private appendGate: { readonly pred: (ev: timeline.Event) => boolean; readonly promise: Promise<void> } | undefined;
  private appendWaiting = 0;

  constructor(watch: Watch) {
    this.watch = watch;
  }

  // holdAppend は以後の、pred に合う記録の append を、返した関数が呼ばれるまで終わらせない(順番待ちを確かめるテストのため)。
  // 記録は待つ前に残す(書き終えたが append がまだ返っていないところに、読み手が割り込める形)。
  holdAppend(pred: (ev: timeline.Event) => boolean): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.appendGate = { pred, promise };
    return () => {
      this.appendGate = undefined;
      resolve();
    };
  }

  // appendsWaiting は holdAppend で待たされている append の数を返す。
  appendsWaiting(): number {
    return this.appendWaiting;
  }

  // failAppend は以後の append が err を投げるようにする。undefined で元に戻す。
  failAppend(err: unknown): void {
    this.err = err;
  }

  // failAfterWrite は以後の append が、記録を残してから err を投げるようにする。undefined で元に戻す。
  failAfterWrite(err: unknown): void {
    this.errAfterWrite = err;
  }

  // failList は以後の list が err を投げるようにする。undefined で元に戻す。
  failList(err: unknown): void {
    this.listErr = err;
  }

  // rejected は failAppend で失敗させた append の回数を返す。
  rejected(): number {
    return this.rejectedCount;
  }

  append(id: agent.ID, ev: timeline.Event): Promise<void> {
    return this.appendAll(id, [ev]);
  }

  async appendAll(id: agent.ID, evs: readonly timeline.Event[]): Promise<void> {
    if (this.err !== undefined) {
      this.rejectedCount++;
      this.watch.notify();
      throw this.err;
    }
    this.events.set(id.toString(), [...(this.events.get(id.toString()) ?? []), ...evs]);
    this.watch.notify();
    if (this.errAfterWrite !== undefined) throw this.errAfterWrite;
    const gate = this.appendGate;
    if (gate !== undefined && evs.some(gate.pred)) {
      this.appendWaiting++;
      this.watch.notify();
      await gate.promise;
      this.appendWaiting--;
    }
  }

  async list(id: agent.ID): Promise<timeline.Event[]> {
    if (this.listErr !== undefined) throw this.listErr;
    return [...(this.events.get(id.toString()) ?? [])];
  }

  async delete(id: agent.ID): Promise<void> {
    this.events.delete(id.toString());
    this.watch.notify();
  }
}

// CommandStore は session の CommandStore のインメモリ実装。
export class CommandStore implements SessionCommandStore {
  private readonly watch: Watch;
  private readonly lists = new Map<model.AI, command.Command[]>();
  private err: unknown;

  constructor(watch: Watch) {
    this.watch = watch;
  }

  // failLast は以後の last が err を投げるようにする。undefined で元に戻す。
  failLast(err: unknown): void {
    this.err = err;
  }

  async last(ai: model.AI): Promise<command.Command[]> {
    if (this.err !== undefined) throw this.err;
    return this.saved(ai);
  }

  async saveLast(ai: model.AI, cmds: readonly command.Command[]): Promise<void> {
    this.lists.set(ai, [...cmds]);
    this.watch.notify();
  }

  // saved は ai の、最後に saveLast された一覧を返す。failLast の影響は受けない。
  saved(ai: model.AI): command.Command[] {
    return [...(this.lists.get(ai) ?? [])];
  }
}

// ModelStore は session の ModelStore のインメモリ実装。
export class ModelStore implements SessionModelStore {
  private readonly watch: Watch;
  private readonly lists = new Map<model.AI, model.Model[]>();

  // list は Claude の一覧。
  constructor(watch: Watch, ...list: model.Model[]) {
    this.watch = watch;
    this.lists.set("claude", list);
  }

  async last(ai: model.AI): Promise<model.Model[]> {
    return [...(this.lists.get(ai) ?? [])];
  }

  async saveLast(ai: model.AI, models: readonly model.Model[]): Promise<void> {
    this.lists.set(ai, [...models]);
    this.watch.notify();
  }
}

// AppliedStore は session の AppliedStore のインメモリ実装。
export class AppliedStore implements SessionAppliedStore {
  private records: readonly model.AppliedRecord[] = [];
  private err: unknown;

  // fail は以後の list と save が err を投げるようにする。
  fail(err: unknown): void {
    this.err = err;
  }

  async list(): Promise<readonly model.AppliedRecord[]> {
    if (this.err !== undefined) throw this.err;
    return this.records;
  }

  async save(r: model.AppliedRecord): Promise<void> {
    if (this.err !== undefined) throw this.err;
    this.records = model.remember(this.records, r);
  }
}

// ContextStore は session の ContextStore のインメモリ実装。
export class ContextStore implements SessionContextStore {
  private readonly saved = new Map<string, usage.Context>();
  private lastErr: unknown;
  private saveErr: unknown;
  private lastCount = 0;

  // failLast は以後の last が err を投げるようにする。undefined で元に戻す。
  failLast(err: unknown): void {
    this.lastErr = err;
  }

  // failSave は以後の save が err を投げるようにする。undefined で元に戻す。
  failSave(err: unknown): void {
    this.saveErr = err;
  }

  async last(id: agent.ID): Promise<usage.Context | undefined> {
    this.lastCount++;
    if (this.lastErr !== undefined) throw this.lastErr;
    const c = this.saved.get(id.toString());
    return c;
  }

  async save(id: agent.ID, c: usage.Context): Promise<void> {
    if (this.saveErr !== undefined) throw this.saveErr;
    this.saved.set(id.toString(), c);
  }

  // lastCalls は last が呼ばれた回数を返す。
  lastCalls(): number {
    return this.lastCount;
  }

  // stored は id に保存された値を返す。failLast の影響は受けない。
  stored(id: agent.ID): usage.Context | undefined {
    const c = this.saved.get(id.toString());
    return c;
  }
}
