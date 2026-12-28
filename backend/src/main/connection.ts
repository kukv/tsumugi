// 接続 1 つ分の状態: 見ている会話、返事待ちの通知とバッジ、イベントの送り先。
// 手元の画面も 1 つの接続として扱う。
import type { Ask } from "../app/attention/pending";
import { type Badge, type Notifier, type Tasks, Watcher } from "../app/attention/watcher";
import type { Publishers } from "../app/events";
import * as agent from "../domain/agent/agent";
import { errorText } from "../domain/errors";
import type { ApiErrorBody } from "../rpc/schema";
import { Publisher, type Send } from "./publisher";
import { type CoreHandlers, type SharedHandlers, type ViewingHandlers, wrapper } from "./rpc";

// Client はつなぐ相手。send はメッセージを送る(投げてよい。ログに残して捨てる)。focused は相手の窓が前にあるか。
export type Client = {
  readonly send: Send;
  readonly focused: () => boolean;
  readonly notifier: Notifier;
  readonly badge: Badge;
};

// Deps は接続が使うもの。
// shared はどの接続でも同じ受け手。marshal と closing は rpc.ts の wrapper と同じ。
// waiting はつなぐ前からの返事待ち(件数にだけ入れ、通知しない)。onClose は片づけが済んだときに 1 回だけ呼ぶ。closeTimeoutMs は見張りの終わりを待つ上限(省けば Watcher の既定)。
export type Deps = {
  readonly client: Client;
  readonly tasks: Tasks;
  readonly events: Publishers;
  readonly waiting: readonly Ask[];
  readonly shared: SharedHandlers;
  readonly marshal: (e: unknown) => Promise<ApiErrorBody>;
  readonly closing: () => boolean;
  readonly onClose: () => void;
  readonly closeTimeoutMs?: number;
};

// 空の agent.ID(setViewing で「どの会話も出していない」ときに渡す。undefined なので使われない)。
const noAgent = agent.parseID("00000000-0000-0000-0000-000000000000");

export class Connection {
  // handlers はこの接続の要求の受け手。閉じたあとの要求は断らない。断るのは呼ぶ側。
  readonly handlers: CoreHandlers;

  private readonly d: Deps;
  private readonly publisher = new Publisher();
  private readonly watcher: Watcher;
  private readonly unsubscribe: readonly (() => void)[];
  private closed: Promise<void> | undefined; // close を呼ぶまで無い

  constructor(d: Deps) {
    this.d = d;
    const { client, tasks, waiting, closeTimeoutMs } = d;
    this.watcher = new Watcher({
      tasks,
      notifier: client.notifier,
      badge: client.badge,
      focused: client.focused,
      waiting,
      ...(closeTimeoutMs === undefined ? {} : { closeTimeoutMs }),
    });
    this.unsubscribe = [d.events.add(this.publisher), d.events.add(this.watcher)];
    this.handlers = { ...d.shared, ...viewingHandlers(this, d.marshal, d.closing) };
  }

  // start は送り先を結び、見張りを始める。start の前のイベントは送らない(返事待ちだけは覚えていて、始めたときに知らせる)。
  start(): void {
    this.publisher.connect(this.d.client.send);
    this.watcher.start();
  }

  // setViewing は画面が出している会話を伝える。空なら、どの会話も出していない。見ている会話の返事待ちは通知しない。
  async setViewing(agentId: string): Promise<void> {
    if (agentId === "") {
      this.watcher.setViewing(noAgent, false);
      return;
    }
    const id = agent.parseID(agentId);
    this.watcher.setViewing(id, true);
  }

  // close は見張りを閉じ、送り先を外し、イベントの発行先から外す。2 度目からは 1 度目と同じ Promise を返す。reject しない。
  close(): Promise<void> {
    this.closed ??= this.cleanUp();
    return this.closed;
  }

  private async cleanUp(): Promise<void> {
    try {
      await this.watcher.close();
    } catch (e) {
      console.error("返事待ちの見張りを止められません", { err: errorText(e) });
    }
    this.publisher.disconnect();
    for (const f of this.unsubscribe) f();
    this.d.onClose();
  }
}

// viewingHandlers は connection のメソッドを要求の受け手にする。marshal と closing は wrapper と同じ。
export function viewingHandlers(
  connection: Connection,
  marshal: (e: unknown) => Promise<ApiErrorBody>,
  closing?: () => boolean,
): ViewingHandlers {
  const wrap = wrapper(marshal, closing);
  return { setViewing: wrap((p) => connection.setViewing(p.agentId)) };
}
