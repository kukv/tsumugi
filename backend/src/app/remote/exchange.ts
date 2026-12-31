// 1 本の「つながったあと」の接続の、頼む側と答える側。
// 届いた中身はログにもエラーにも出さない。
import { ConflictError, errorText } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import { Serial } from "../internal/serial";
import type { Catalog } from "./catalog";
import type { ExchangeMessage } from "./link";

// 頼んでから、返事が何も届かない時間の上限。
const silenceMs = 30_000;
// 変化をまとめる時間。相手へ送るのも、相手から届いたのを伝えるのも、この間に 1 回まで。
const changedDelayMs = 1_000;

export const notConnected = () => new ConflictError("相手の PC とつながっていません");
const unsupported = () => new ConflictError("相手の tsumugi では使えません");
const noReply = () => new ConflictError("相手の PC から返事がありません");
const unreadable = () => new ConflictError("相手の PC で読み込めませんでした");

export type ExchangeDeps = {
  readonly send: (m: remote.Message) => void;
  readonly after: (ms: number, fn: () => void) => () => void;
  readonly catalog: Catalog;
  // 相手の一覧が変わった
  readonly onChanged: () => void;
};

// 返事を待っている頼み。
type Asking = {
  readonly id: number;
  readonly parts: remote.Parts;
  readonly resolve: (tasks: remote.SharedWorkspace[]) => void;
  readonly reject: (e: ConflictError) => void;
  cancelTimeout: () => void;
};

export class Exchange {
  private readonly d: ExchangeDeps;
  // 相手の tsumugi にタスクの一覧を頼めるか
  readonly canListTasks: boolean;
  private closed = false;
  private readonly asks = new Serial();
  private lastID = 0;
  private asking: Asking | undefined;
  private answering = false;
  // 相手が一度でも一覧を頼んできた
  private asked = false;
  private cancelChanged: (() => void) | undefined;
  // 相手の変化を伝えてから changedDelayMs の間だけある
  private cancelQuiet: (() => void) | undefined;
  // その間にも届いた
  private missed = false;

  constructor(d: ExchangeDeps, operations: readonly remote.Operation[]) {
    this.d = d;
    this.canListTasks = operations.includes("tasks");
  }

  receive(m: ExchangeMessage): void {
    if (this.closed) return;
    switch (m.type) {
      case "request":
        this.request(m.id, m.operation);
        return;
      case "response":
        this.response(m.id, m.body, m.last);
        return;
      case "refused":
        this.take(m.id)?.reject(m.reason === "unsupported" ? unsupported() : unreadable());
        return;
      case "changed":
        if (m.operation === "tasks") this.changed();
        return;
      default:
        m satisfies never;
    }
  }

  async tasks(): Promise<remote.SharedWorkspace[]> {
    if (this.closed) throw notConnected();
    if (!this.canListTasks) throw unsupported();
    return this.asks.run(() => this.ask());
  }

  // この PC のタスクが変わった。一覧を頼んできた相手にだけ知らせる。
  markTasks(): void {
    if (this.closed || !this.asked || this.cancelChanged !== undefined) return;
    this.cancelChanged = this.d.after(changedDelayMs, () => {
      this.cancelChanged = undefined;
      this.d.send({ type: "changed", operation: "tasks" });
    });
  }

  close(): void {
    this.closed = true;
    this.cancelChanged?.();
    this.cancelQuiet?.();
    if (this.asking !== undefined) this.take(this.asking.id)?.reject(notConnected());
  }

  // 相手が続けて送っても、画面の取り直しは changedDelayMs に 1 回まで。間に届いた分は、あとで 1 回伝える。
  private changed(): void {
    if (this.cancelQuiet !== undefined) {
      this.missed = true;
      return;
    }
    this.d.onChanged();
    this.cancelQuiet = this.d.after(changedDelayMs, () => {
      this.cancelQuiet = undefined;
      if (!this.missed) return;
      this.missed = false;
      this.changed();
    });
  }

  private ask(): Promise<remote.SharedWorkspace[]> {
    // 順番を待つ間に閉じられていれば、送らない
    if (this.closed) return Promise.reject(notConnected());
    return new Promise((resolve, reject) => {
      const id = ++this.lastID;
      const asking: Asking = { id, parts: new remote.Parts(), resolve, reject, cancelTimeout: () => {} };
      this.asking = asking;
      this.arm(asking);
      this.d.send({ type: "request", id, operation: "tasks" });
    });
  }

  private arm(asking: Asking): void {
    asking.cancelTimeout();
    asking.cancelTimeout = this.d.after(silenceMs, () => this.take(asking.id)?.reject(noReply()));
  }

  // 待っている頼みが id のものなら、待つのをやめて返す。
  private take(id: number): Asking | undefined {
    const asking = this.asking;
    if (asking?.id !== id) return undefined;
    this.asking = undefined;
    asking.cancelTimeout();
    return asking;
  }

  private response(id: number, body: string, last: boolean): void {
    const asking = this.asking;
    if (asking?.id !== id) return;
    try {
      asking.parts.add(body);
    } catch {
      this.take(id)?.reject(unreadable());
      return;
    }
    try {
      if (!last) return this.arm(asking);
      const tasks = remote.parseTasks(asking.parts.text());
      this.take(id)?.resolve(tasks);
    } catch (e) {
      // parseTasks の ConflictError は、利用者に理由を出せる決まった文なのでそのまま返す。
      // ほかは届いた中身を持ちうるので、cause にもしない
      this.take(id)?.reject(e instanceof ConflictError ? e : unreadable());
    }
  }

  private request(id: number, operation: string): void {
    if (operation !== "tasks") return this.refuse(id, "unsupported");
    if (this.answering) return this.refuse(id, "busy");
    this.answering = true;
    // 読んでいる途中の変化も知らせるので、答える前に立てる
    this.asked = true;
    void this.answer(id);
  }

  // 投げない。
  private async answer(id: number): Promise<void> {
    try {
      const { catalog } = this.d;
      const [workspaces, tasks] = await Promise.all([catalog.workspaces(), catalog.tasks()]);
      if (this.closed) return;
      const text = remote.formatTasks(remote.shareTasks(workspaces, tasks, (a) => catalog.status(a)));
      if (text.length > remote.maxBodyLength) throw new ConflictError("タスクの一覧が大きすぎます");
      const parts = remote.split(text);
      for (const [i, body] of parts.entries()) {
        this.d.send({ type: "response", id, body, last: i === parts.length - 1 });
      }
    } catch (e) {
      if (this.closed) return;
      console.warn("相手の PC にタスクの一覧を返せません", { err: errorText(e) });
      this.refuse(id, "failed");
    } finally {
      this.answering = false;
    }
  }

  private refuse(id: number, reason: remote.RefusedReason): void {
    this.d.send({ type: "refused", id, reason });
  }
}
