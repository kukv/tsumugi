// 受ける側: つながった相手の要求を Endpoint に流す。
import { errorText } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import type { Channel, Endpoint } from "./channel";
import type { Clock, Greeting } from "./deps";
import { Mailbox } from "./mailbox";
import type { Receipts, Reply } from "./receipts";
import { plainCodec, Wire } from "./wire";

export type ServeOptions = {
  readonly endpoint: Endpoint;
  readonly receipts: Receipts;
  // 二重に実行しないための、相手の見分け
  readonly owner: string;
  // 許した操作だけを通すか。切るのは、手元の画面から自分の WSL を触るときだけ
  readonly restricted: boolean;
};

// serve は wire が切れるまで要求を受ける。切れても、始まった操作は取り消さない。
export function serve(wire: Wire, o: ServeOptions): void {
  const session = o.endpoint.open((name, payload) => {
    if (!wire.send({ t: "push", name, payload })) console.warn("大きすぎるメッセージを捨てました", { name });
  });
  wire.onClose(() => {
    void session.close().catch((e) => console.error("接続の後始末に失敗しました", { err: errorText(e) }));
  });
  const call = async (method: string, params: unknown): Promise<Reply> => {
    try {
      return { result: await session.call(method, params) };
    } catch (e) {
      console.error("ほかの PC からの操作の受け手が投げました", { method, err: errorText(e) });
      return { lost: "failed" };
    }
  };
  const answer = (id: string, reply: Reply): void => {
    if ("lost" in reply) wire.send({ t: "lost", id, reason: reply.lost });
    else if (!wire.send({ t: "res", id, result: reply.result })) wire.send({ t: "lost", id, reason: "too_large" });
  };
  wire.listen((m) => {
    if (m.t !== "req") {
      wire.close();
      return;
    }
    const { id, method, params } = m;
    const access = remote.accessOf(method) ?? (o.restricted ? undefined : "once");
    if (access === undefined) {
      console.warn("許していない操作を断りました", { peer: o.owner, method: method.slice(0, 64) });
      answer(id, { lost: "forbidden" });
      return;
    }
    const run = (): Promise<Reply> => call(method, params);
    void (access === "once" ? o.receipts.run(o.owner, id, run) : run()).then((reply) => answer(id, reply));
  });
}

// serveTrusted は、相手を確かめず、操作も限らずに受ける。標準入出力でつないだ親のプロセスにだけ使う。
// 版が違うか、交わす前に切れたら、受けずに閉じる。
export async function serveTrusted(
  channel: Channel,
  d: { readonly endpoint: Endpoint; readonly receipts: Receipts; readonly clock: Clock; readonly greeting: Greeting },
): Promise<void> {
  const wire = new Wire(new Mailbox(channel), plainCodec, d.clock);
  const peer = await wire.greet(d.greeting);
  if (peer === undefined) return;
  if (peer.version !== d.greeting.version) {
    wire.close();
    return;
  }
  serve(wire, { endpoint: d.endpoint, receipts: d.receipts, owner: "parent", restricted: false });
}
