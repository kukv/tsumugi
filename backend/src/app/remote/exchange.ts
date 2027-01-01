// 1 本の「つながったあと」の接続の、頼む側と答える側。
// 届いた中身はログにもエラーにも出さない。
import { ConflictError, errorText } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import type { Catalog } from "./catalog";
import { Refused } from "./inbox";
import type { ExchangeMessage } from "./link";

// 頼んでから、返事が何も届かない時間の上限。
const silenceMs = 30_000;
// 変化をまとめる時間。相手へ送るのも、相手から届いたのを伝えるのも、この間に 1 回まで。
const changedDelayMs = 1_000;
// 頼みを始めてから、次を始めるまでにあける時間。相手に届く通数の上限に当たらないようにする。
const askGapMs = 750;
// 答え始めてから、次を答え始めるまでにあける時間。記録を読む回数を抑える。
// askGapMs より短くして、ふつうの相手は待たせない。
const answerGapMs = 500;
// 答えるのを待たせる頼みの数の上限。通信の揺れで詰まって届く分は断らない
const maxPending = 4;

export const notConnected = () => new ConflictError("相手の PC とつながっていません");
const unsupported = () => new ConflictError("相手の tsumugi では使えません");
const noReply = () => new ConflictError("相手の PC から返事がありません");
const unreadable = () => new ConflictError("相手の PC で読み込めませんでした");
const noTask = () => new ConflictError("相手の PC にこのタスクかエージェントはありません");
const switched = () => new ConflictError("別の会話を開いたので、読み込みをやめました");
const stillSending = () => new ConflictError("前の送信の結果を待っています");
const sendNotAllowed = () =>
  new ConflictError("相手の PC で送信が許可されていません。相手の PC の「リモート接続」で許可してください");
const sendUnavailable = () => new ConflictError("相手の PC のこのエージェントには送信できません");
const sendBusy = () => new ConflictError("相手の PC が混み合っています。少し待って、もう一度送信してください");
const sendFailed = () => new ConflictError("相手の PC で受け付けられませんでした");

// 相手から届いた 1 通の送信。
export type Sending = {
  readonly agent: string;
  readonly text: string;
  readonly sendId: string;
  // 頼みが届いた時刻
  readonly receivedAt: Date;
  // 接続が閉じたか
  readonly closed: () => boolean;
};

export type ExchangeDeps = {
  readonly send: (m: remote.Message) => void;
  readonly after: (ms: number, fn: () => void) => () => void;
  readonly catalog: Catalog;
  readonly now: () => Date;
  // 相手から届いた送信を受け付ける。断るときは Refused を投げる
  readonly accept: (s: Sending) => Promise<void>;
  // 相手の一覧が変わった
  readonly onChanged: () => void;
  // 最後に頼んだ会話が変わった
  readonly onTimelineChanged: (agent: string) => void;
};

// 相手への 1 件の頼み。
type Job = {
  readonly operation: remote.Operation;
  readonly agent?: string | undefined;
  readonly text?: string | undefined;
  readonly sendId?: string | undefined;
  // 届いた本文を読んで、頼んだ側に返す。読めなければ投げる
  readonly finish: (parts: remote.Parts) => void;
  // 相手が断ったか、送る前にやめた
  readonly reject: (e: ConflictError) => void;
  // 送ったあと、受け付けられたか分からないまま終わった
  readonly lost: (e: ConflictError) => void;
};

// まだ送っていない頼みと、その結果
type Waiting<T> = { readonly job: Job; readonly result: Promise<T> };

// 返事を待っている頼み。
type Asking = {
  readonly id: number;
  readonly job: Job;
  readonly parts: remote.Parts;
  cancelTimeout: () => void;
};

function waiting<T>(operation: remote.Operation, agent: string | undefined, parse: (text: string) => T): Waiting<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const finish = (parts: remote.Parts) => resolve(parse(parts.text()));
  return { job: { operation, agent, finish, reject, lost: reject }, result: promise };
}

// すぐの 1 回と、そのあと changedDelayMs に 1 回まで伝える。間に届いた分は、あとで 1 回伝える。
class Throttle {
  private readonly after: ExchangeDeps["after"];
  private readonly fn: () => void;
  // 伝えてから changedDelayMs の間だけある
  private cancelQuiet: (() => void) | undefined;
  // その間にも届いた
  private missed = false;

  constructor(after: ExchangeDeps["after"], fn: () => void) {
    this.after = after;
    this.fn = fn;
  }

  call(): void {
    if (this.cancelQuiet !== undefined) {
      this.missed = true;
      return;
    }
    this.fn();
    this.cancelQuiet = this.after(changedDelayMs, () => {
      this.cancelQuiet = undefined;
      if (!this.missed) return;
      this.missed = false;
      this.call();
    });
  }

  cancel(): void {
    this.cancelQuiet?.();
  }
}

export class Exchange {
  private readonly d: ExchangeDeps;
  // この PC が許し、頼む操作
  private readonly own: readonly remote.Operation[];
  // 相手の tsumugi にタスクの一覧と会話を頼めるか
  readonly canListTasks: boolean;
  readonly canReadTimeline: boolean;
  readonly canSend: boolean;
  private closed = false;
  private lastID = 0;
  private asking: Asking | undefined;
  // 送る順。一覧と会話と送信が 1 件ずつまで
  private readonly queue: Job[] = [];
  private queuedTasks: Waiting<remote.SharedWorkspace[]> | undefined;
  private queuedTimeline: Waiting<remote.SharedTimeline> | undefined;
  // 頼みを始めてから askGapMs の間だけある
  private cancelGap: (() => void) | undefined;
  private answering = false;
  // 答えるのを待っている頼み。届いた順
  private readonly pending: (() => Promise<void>)[] = [];
  // 答え始めてから answerGapMs の間だけある
  private cancelAnswerGap: (() => void) | undefined;
  // 相手が一度でも一覧を頼んできた
  private asked = false;
  private cancelChanged: (() => void) | undefined;
  // 相手が最後に会話を頼んできたエージェント。無かったものは入れない
  private watched: string | undefined;
  private cancelTimelineChanged: (() => void) | undefined;
  private readonly tasksNotice: Throttle;
  // こちらが最後に会話を頼んだエージェントと、その変化の伝え方
  private reading: { readonly agent: string; readonly notice: Throttle } | undefined;

  constructor(d: ExchangeDeps, own: readonly remote.Operation[], theirs: readonly remote.Operation[]) {
    this.d = d;
    this.own = own;
    this.canListTasks = own.includes("tasks") && theirs.includes("tasks");
    this.canReadTimeline = own.includes("timeline") && theirs.includes("timeline");
    this.canSend = own.includes("send") && theirs.includes("send");
    this.tasksNotice = new Throttle(d.after, d.onChanged);
  }

  // at は届いた時刻。つながる前に届いて持っていた頼みは、その時刻を渡す
  receive(m: ExchangeMessage, at: Date = this.d.now()): void {
    if (this.closed) return;
    switch (m.type) {
      case "request":
        this.request(m, at);
        return;
      case "response":
        this.response(m.id, m.body, m.last);
        return;
      case "refused":
        this.refused(m.id, m.reason);
        return;
      case "changed":
        if (m.operation === "tasks") this.tasksNotice.call();
        else if (m.operation === "timeline" && m.agent === this.reading?.agent) this.reading?.notice.call();
        return;
      default:
        m satisfies never;
    }
  }

  async tasks(): Promise<remote.SharedWorkspace[]> {
    if (this.closed) throw notConnected();
    if (!this.canListTasks) throw unsupported();
    // 待っているものがあれば、その結果を一緒に待つ
    if (this.queuedTasks !== undefined) return this.queuedTasks.result;
    const next = waiting("tasks", undefined, remote.parseTasks);
    this.queuedTasks = next;
    this.queue.push(next.job);
    this.pump();
    return next.result;
  }

  async timeline(agent: string): Promise<remote.SharedTimeline> {
    if (this.closed) throw notConnected();
    if (!this.canReadTimeline) throw unsupported();
    if (this.reading?.agent !== agent) {
      this.reading?.notice.cancel();
      this.reading = { agent, notice: new Throttle(this.d.after, () => this.d.onTimelineChanged(agent)) };
    }
    const old = this.queuedTimeline;
    if (old?.job.agent === agent) return old.result;
    const next = waiting("timeline", agent, remote.parseTimeline);
    this.queuedTimeline = next;
    if (old === undefined) this.queue.push(next.job);
    else {
      // まだ送っていない会話の頼みは、最後の 1 つだけ残す
      this.queue[this.queue.indexOf(old.job)] = next.job;
      old.job.reject(switched());
    }
    this.pump();
    return next.result;
  }

  // エージェントに 1 通送る。unknown は、届いたか分からない。届いていないと分かれば投げる。
  async send(agent: string, text: string, sendId: string): Promise<"sent" | "unknown"> {
    if (this.closed) throw notConnected();
    if (!this.canSend) throw unsupported();
    remote.checkSend(text, sendId);
    if (this.asking?.job.operation === "send" || this.queue.some((j) => j.operation === "send")) throw stillSending();
    const { promise, resolve, reject } = Promise.withResolvers<"sent" | "unknown">();
    // 取り直しの後ろで待たせないように、先頭に入れる
    this.queue.unshift({
      operation: "send",
      agent,
      text,
      sendId,
      finish: () => resolve("sent"),
      reject,
      lost: () => resolve("unknown"),
    });
    this.pump();
    return promise;
  }

  // この PC のタスクが変わった。一覧を頼んできた相手にだけ知らせる。
  markTasks(): void {
    if (this.closed || !this.asked || this.cancelChanged !== undefined) return;
    this.cancelChanged = this.d.after(changedDelayMs, () => {
      this.cancelChanged = undefined;
      this.d.send({ type: "changed", operation: "tasks" });
    });
  }

  // この PC の会話が増えた。最後に会話を頼んできたエージェントの分だけ知らせる。
  markTimeline(agent: string): void {
    if (this.closed || this.watched !== agent || this.cancelTimelineChanged !== undefined) return;
    this.cancelTimelineChanged = this.d.after(changedDelayMs, () => {
      this.cancelTimelineChanged = undefined;
      this.d.send({ type: "changed", operation: "timeline", agent });
    });
  }

  close(): void {
    this.closed = true;
    this.cancelChanged?.();
    this.cancelTimelineChanged?.();
    this.cancelGap?.();
    this.cancelAnswerGap?.();
    this.pending.length = 0;
    this.tasksNotice.cancel();
    this.reading?.notice.cancel();
    if (this.asking !== undefined) this.take(this.asking.id)?.job.lost(notConnected());
    for (const job of this.queue.splice(0)) job.reject(notConnected());
  }

  // 返事を待つ頼みが無く、前の頼みから askGapMs たっていれば、次を送る。
  private pump(): void {
    if (this.closed || this.asking !== undefined || this.cancelGap !== undefined) return;
    const job = this.queue.shift();
    if (job === undefined) return;
    if (this.queuedTasks?.job === job) this.queuedTasks = undefined;
    if (this.queuedTimeline?.job === job) this.queuedTimeline = undefined;
    this.cancelGap = this.d.after(askGapMs, () => {
      this.cancelGap = undefined;
      this.pump();
    });
    const id = ++this.lastID;
    const asking: Asking = { id, job, parts: new remote.Parts(), cancelTimeout: () => {} };
    this.asking = asking;
    this.arm(asking);
    const { operation, agent, text, sendId } = job;
    this.d.send({ type: "request", id, operation, agent, text, sendId });
  }

  private arm(asking: Asking): void {
    asking.cancelTimeout();
    asking.cancelTimeout = this.d.after(silenceMs, () => this.take(asking.id)?.job.lost(noReply()));
  }

  // 待っている頼みが id のものなら、待つのをやめて返し、次を送る。
  private take(id: number): Asking | undefined {
    const asking = this.asking;
    if (asking?.id !== id) return undefined;
    this.asking = undefined;
    asking.cancelTimeout();
    this.pump();
    return asking;
  }

  private response(id: number, body: string, last: boolean): void {
    const asking = this.asking;
    if (asking?.id !== id) return;
    try {
      asking.parts.add(body);
    } catch {
      this.take(id)?.job.lost(unreadable());
      return;
    }
    try {
      if (!last) return this.arm(asking);
      asking.job.finish(asking.parts);
      this.take(id);
    } catch (e) {
      // parseTasks の ConflictError は、利用者に理由を出せる決まった文なのでそのまま返す。
      // ほかは届いた中身を持ちうるので、cause にもしない
      this.take(id)?.job.lost(e instanceof ConflictError ? e : unreadable());
    }
  }

  private refused(id: number, reason: remote.RefusedReason): void {
    const job = this.take(id)?.job;
    if (job === undefined) return;
    const error = refusal(job.operation, reason);
    if (reason === "uncertain") job.lost(error);
    else job.reject(error);
  }

  private request(m: Extract<ExchangeMessage, { type: "request" }>, receivedAt: Date): void {
    const { id, agent } = m;
    const operation = this.own.find((o) => o === m.operation);
    if (operation === undefined) return this.refuse(id, "unsupported");
    const full = this.pending.length >= maxPending;
    switch (operation) {
      case "tasks":
        if (full) return this.refuse(id, "busy");
        // 待たせている間と読んでいる途中の変化も知らせるので、届いたときに立てる
        this.asked = true;
        this.pending.push(() =>
          this.answer(
            id,
            () => this.readTasks(),
            (e) => console.warn("相手の PC にタスクの一覧を返せません", { err: errorText(e) }),
          ),
        );
        break;
      case "timeline":
        if (agent === undefined) return this.refuse(id, "failed");
        // busy で断っても相手はその会話を開いているので覚える。待たせている間の変化も知らせるので、届いたときに覚える
        this.watch(agent);
        if (full) return this.refuse(id, "busy");
        this.pending.push(() =>
          this.answer(
            id,
            () => this.readTimeline(agent),
            // エラーの文は会話の中身を持ちうるので、種類だけを残す
            (e) => console.warn("相手の PC に会話を返せません", { err: e instanceof Error ? e.name : typeof e }),
          ),
        );
        break;
      case "send": {
        const { text, sendId } = m;
        if (agent === undefined || text === undefined || sendId === undefined || !remote.isSend(text, sendId)) {
          return this.refuse(id, "failed");
        }
        // ここは ID の覚えを知らず、届いていないと言い切れない
        if (full) return this.refuse(id, "uncertain");
        const sending: Sending = { agent, text, sendId, receivedAt, closed: () => this.closed };
        this.pending.push(() =>
          this.answer(
            id,
            async () => {
              await this.d.accept(sending);
              return "{}";
            },
            (e) =>
              console.warn("相手の PC からの送信に答えられません", { err: e instanceof Error ? e.name : typeof e }),
          ),
        );
        break;
      }
      default:
        operation satisfies never;
    }
    this.answerNext();
  }

  // 前の頼みに答え終え、answerGapMs たっていれば、次に答える。
  private answerNext(): void {
    if (this.closed || this.answering || this.cancelAnswerGap !== undefined) return;
    const next = this.pending.shift();
    if (next === undefined) return;
    this.cancelAnswerGap = this.d.after(answerGapMs, () => {
      this.cancelAnswerGap = undefined;
      this.answerNext();
    });
    void next();
  }

  private watch(agent: string | undefined): void {
    if (this.watched === agent) return;
    // 前の会話の、まだ送っていない知らせは捨てる
    this.cancelTimelineChanged?.();
    this.cancelTimelineChanged = undefined;
    this.watched = agent;
  }

  private async readTasks(): Promise<string> {
    const { catalog } = this.d;
    const [workspaces, tasks] = await Promise.all([catalog.workspaces(), catalog.tasks()]);
    const text = remote.formatTasks(remote.shareTasks(workspaces, tasks, (a) => catalog.status(a)));
    if (text.length > remote.maxBodyLength) throw new ConflictError("タスクの一覧が大きすぎます");
    return text;
  }

  // 渡せるエージェントが無いか、閉じていれば undefined。
  private async readTimeline(agent: string): Promise<string | undefined> {
    const { catalog } = this.d;
    const id = remote.openAgent(await catalog.tasks(), agent);
    // 閉じたあとは、会話の記録を読まない
    if (this.closed) return undefined;
    if (id !== undefined) {
      const items = await catalog.timeline(id);
      // 読んでいる間にアーカイブされていれば渡さない
      if (remote.openAgent(await catalog.tasks(), agent) !== undefined) {
        return remote.formatTimeline(remote.shareTimeline(items));
      }
    }
    // 読んでいる間に別の会話を頼まれていれば、そちらの覚えは消さない
    if (this.watched === agent) this.watch(undefined);
    return undefined;
  }

  // 投げない。read の undefined は、頼まれたものが無い。
  private async answer(id: number, read: () => Promise<string | undefined>, warn: (e: unknown) => void): Promise<void> {
    // 最初の await より前に立てる
    this.answering = true;
    try {
      const text = await read();
      if (this.closed) return;
      if (text === undefined) return this.refuse(id, "not_found");
      const parts = remote.split(text);
      for (const [i, body] of parts.entries()) {
        this.d.send({ type: "response", id, body, last: i === parts.length - 1 });
      }
    } catch (e) {
      if (this.closed) return;
      if (e instanceof Refused) return this.refuse(id, e.reason);
      warn(e);
      this.refuse(id, "failed");
    } finally {
      this.answering = false;
      this.answerNext();
    }
  }

  private refuse(id: number, reason: remote.RefusedReason): void {
    this.d.send({ type: "refused", id, reason });
  }
}

// 断られた理由を、利用者に出すエラーにする。混み合いなどの文は、送信とほかで分ける。
function refusal(operation: remote.Operation, reason: remote.RefusedReason): ConflictError {
  const send = operation === "send";
  switch (reason) {
    case "unsupported":
      return unsupported();
    case "not_found":
      return noTask();
    case "busy":
      return send ? sendBusy() : unreadable();
    case "denied":
      return send ? sendNotAllowed() : unreadable();
    case "unavailable":
      return send ? sendUnavailable() : unreadable();
    case "failed":
      return send ? sendFailed() : unreadable();
    case "uncertain":
      return unreadable();
    default:
      return reason satisfies never;
  }
}
