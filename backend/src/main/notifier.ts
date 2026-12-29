// 返事待ちを OS の通知と Dock のバッジで知らせる。リモート接続の許可待ちも OS の通知で知らせる。
import { randomUUID } from "node:crypto";
import type * as attention from "../app/attention/watcher";
import * as agent from "../domain/agent/agent";
import { errorText } from "../domain/errors";
import * as task from "../domain/task/task";
import type { TsumugiRPC } from "../rpc/schema";

// RequestData は確認の指し方を画面向けの形にしたもの。通知に持たせるデータと、attentionOpen の中身に使う。
export type RequestData = TsumugiRPC["webview"]["messages"]["attentionOpen"];

// RemoteData はリモート接続の通知に持たせるデータ。返事待ちの通知と見分けるためだけのもの。
type RemoteData = { readonly kind: "remote" };

// NotificationOptions は出す通知。Electrobun の NotificationOptions のうち、使うものだけを並べる。
export type NotificationOptions = {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly data: RequestData | RemoteData;
};

// NotificationClick は押された通知。Electrobun の NotificationClick と同じ形。data は JSON を読み直したもので、形は確かめていない。
export type NotificationClick = {
  readonly id: string;
  readonly data?: unknown;
  readonly actionIdentifier: string;
};

// Notifications は OS の通知。T6 で Electrobun の Utils.showNotification と Utils.onNotificationClick に結ぶ。
// Electrobun には許可を求める API も、出した通知を消す API も無い。
export interface Notifications {
  readonly showNotification: (options: NotificationOptions) => string;
  readonly onNotificationClick: (callback: (click: NotificationClick) => void) => () => void;
}

export type Deps = {
  readonly notifications: Notifications;
  readonly onOpen: (r: attention.Request) => void; // 通知が押されたときに呼ぶ
  readonly onOpenRemote: () => void; // リモート接続の通知が押されたときに呼ぶ
};

// Notifier は attention.Notifier の実装で、返事待ちを OS の通知で知らせる。
export class Notifier implements attention.Notifier {
  private readonly d: Deps;
  private unsubscribe: (() => void) | undefined; // start するまで無い
  // リモート接続の要求の番号は起動のたびに 1 に戻る。通知の ID が同じだと、macOS に残っている前の通知を置き換え、
  // 新しい要求に気づけないことがあるので、起動ごとに違う値を混ぜる
  private readonly launch = randomUUID();

  constructor(d: Deps) {
    this.d = d;
  }

  // start は押された通知を受けるようにする。2 度目からは何もしない(受け手を 2 つ結ばない)。
  start(): void {
    if (this.unsubscribe !== undefined) {
      return;
    }
    this.unsubscribe = this.d.notifications.onNotificationClick((c) => this.respond(c));
    // 許可は OS が初めての通知のときに求める。許可されなければ通知は出ないが、バッジは出る
    console.info("通知の許可は求めません。Electrobun に許可を求める API がありません");
  }

  // respond は通知が押されたときに呼ばれる。ffi のコールバックから呼ばれるので投げない。
  private respond(c: NotificationClick): void {
    const failed = (e: unknown): void => console.error("押された通知を開けません", { id: c.id, err: errorText(e) });
    if (isRemoteData(c.data)) {
      try {
        this.d.onOpenRemote();
      } catch (e) {
        failed(e);
      }
      return;
    }
    let r: attention.Request;
    try {
      r = parseRequestData(c.data);
    } catch (e) {
      console.error("押された通知の中身を読めません", { id: c.id, err: errorText(e) });
      return;
    }
    try {
      // async の onOpen も渡せるので、Promise が返ったら捕まえ損ねた rejection を残さない
      const res: unknown = this.d.onOpen(r);
      if (res instanceof Promise) res.catch(failed);
    } catch (e) {
      failed(e);
    }
  }

  // notify は通知を 1 件出す。出せなくても(署名の無い開発中のアプリ、許可が無い)ログに残すだけにする。
  async notify(n: attention.Notice): Promise<void> {
    const id = notificationID(n.request);
    this.show({ id, title: n.title, body: n.body, data: requestData(n.request) });
  }

  // notifyRemote はリモート接続の許可を待つ相手がいることを知らせる。
  // OS の通知の一覧に残るので、相手の名前などは入れない。
  notifyRemote(requestID: string): void {
    this.show({
      id: `remote/${this.launch}/${requestID}`,
      title: "別の PC が接続の許可を待っています",
      body: "",
      data: { kind: "remote" },
    });
  }

  private show(o: NotificationOptions): void {
    try {
      this.d.notifications.showNotification(o);
    } catch (e) {
      console.error("通知を出せません", { id: o.id, err: errorText(e) });
    }
  }

  // withdraw は何もしない。Electrobun に出した通知を消す API が無い。
  async withdraw(_r: attention.Request): Promise<void> {}
}

function isRemoteData(data: unknown): boolean {
  return typeof data === "object" && data !== null && "kind" in data && data.kind === "remote";
}

// notificationID は通知の ID。確認の ID はエージェントの中でしか一意でないので、エージェントの ID を付ける。
function notificationID(r: attention.Request): string {
  return `${r.agent.toString()}/${r.requestID}`;
}

// requestData は確認の指し方を画面向けの形にする。
export function requestData(r: attention.Request): RequestData {
  return { taskId: r.task.toString(), agentId: r.agent.toString(), requestId: r.requestID };
}

// parseRequestData は requestData の逆。形が違えば投げる。
function parseRequestData(data: unknown): attention.Request {
  // 無いかオブジェクトでなければ空のオブジェクトとして読み、下の検証で落とす
  const m: Record<string, unknown> =
    typeof data === "object" && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  // 文字列でなければ空文字になり、下の検証で落ちる
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  const t = task.parseID(str(m["taskId"]));
  const a = agent.parseID(str(m["agentId"]));
  const requestID = str(m["requestId"]);
  if (requestID === "") {
    throw new Error("確認の ID がありません");
  }
  return { task: t, agent: a, requestID };
}

// Dock はアプリのアイコンのバッジ。T6 で Electrobun の Dock.setBadge に結ぶ。"" で消す。付けられなければ(mac でない)false を返す。
export interface Dock {
  readonly setBadge: (label: string) => boolean;
}

// DockBadge は attention.Badge の実装で、Dock のアイコンに件数を付ける。
export class DockBadge implements attention.Badge {
  private readonly dock: Dock;

  constructor(dock: Dock) {
    this.dock = dock;
  }

  // setCount は件数を付ける。0 なら消す。付けられなくても(mac でない)何もしない。
  async setCount(n: number): Promise<void> {
    this.dock.setBadge(n === 0 ? "" : String(n));
  }
}
