// コア(core.ts)に手元の画面をつなぐ。
// Electrobun に触れるもの(Host)は引数で受け、テストでは偽物に差し替える。
import type * as app from "../app/events";
import type { Manager } from "../app/session/manager";
import { composeCore, type Link, type System } from "./core";
import { Desktop, desktopHandlers } from "./desktop";
import { type Dock, DockBadge, type Notifications, Notifier, requestData } from "./notifier";
import type { Send } from "./publisher";
import type { Handlers } from "./rpc";
import type { Shutdown } from "./shutdown";

// Host は Electrobun に触れるもの(実装は electrobun.ts)。
// focused は窓が前にあるか。bringToFront は最小化を戻し、窓を出して前に出す。
// send は画面へメッセージを送る(窓ができる前と閉じたあとは投げてよい。送り出しがログに残して捨てる)。
// pickFolder はフォルダを 1 つだけ選ばせる(取り消したら空の配列)。openExternal は URL を既定のブラウザで開く。
// openPath はファイルを既定のアプリで開く。
export interface Host {
  readonly notifications: Notifications;
  readonly dock: Dock;
  readonly focused: () => boolean;
  readonly bringToFront: () => void;
  readonly send: Send;
  readonly pickFolder: () => Promise<string[]>;
  readonly openExternal: (url: string) => boolean;
  readonly openPath: (path: string) => boolean;
}

// Composed は組み立てたもの。
// handlers は画面の要求の受け手(終わり始めたら断る)。start は窓を作ったあとに呼ぶ。
// sessions と publisher はテストで見るために出す。refreshed は投げっぱなしのコマンドの一覧の取り直し(テストで待つ)。
export type Composed = {
  readonly handlers: Handlers;
  readonly shutdown: Shutdown;
  readonly sessions: Manager;
  readonly publisher: app.Publisher;
  readonly refreshed: Promise<void>;
  start(): void;
};

// compose はコアを組み立て、手元の画面を接続として 1 つ足す。コアを組み立てられなければ投げる。
// links は、コアを外の相手と結ぶ部品。
// 窓は compose のあとで index.ts が作り、attach で窓と画面への送り先を結んでから start を呼ぶ。
export async function compose(host: Host, sys: System, links: readonly Link[] = []): Promise<Composed> {
  const core = await composeCore(sys, links);
  const notifier = new Notifier({
    notifications: host.notifications,
    onOpen: (r) => {
      host.bringToFront();
      host.send("attentionOpen", requestData(r));
    },
  });
  const connection = core.connect({
    send: host.send,
    focused: host.focused,
    notifier,
    badge: new DockBadge(host.dock),
  });
  const desktop = new Desktop({
    preparePolicy: core.preparePolicy,
    pickFolder: host.pickFolder,
    openExternal: host.openExternal,
    openPath: host.openPath,
  });
  return {
    handlers: {
      ...connection.handlers,
      ...desktopHandlers(desktop, core.marshal, () => core.shutdown.started),
    },
    shutdown: core.shutdown,
    sessions: core.sessions,
    publisher: core.publisher,
    refreshed: core.refreshed,
    start: () => {
      notifier.start();
      connection.start();
      core.start();
    },
  };
}
