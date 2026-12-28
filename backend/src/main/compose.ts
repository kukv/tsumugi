// コア(core.ts)に手元の画面をつなぐ。
// Electrobun に触れるもの(Host)は引数で受け、テストでは偽物に差し替える。
import type * as app from "../app/events";
import type { Manager } from "../app/session/manager";
import { localMachine } from "../rpc/remote";
import { composeCore, type Link, type System } from "./core";
import { Desktop, desktopHandlers } from "./desktop";
import { type Dock, DockBadge, type Notifications, Notifier, requestData } from "./notifier";
import type { LocalSend, Send } from "./publisher";
import { Badges } from "./remote/badges";
import { type RemoteHandlers, RemoteLink } from "./remote/link";
import type { Distros, Machines } from "./remote/ports";
import type { RemoteSystem } from "./remote/system";
import type { Handlers } from "./rpc";
import type { Shutdown } from "./shutdown";

// Host は Electrobun に触れるもの(実装は electrobun.ts)。
// focused は窓が前にあるか。onFocus は窓が前に来るたびに cb を呼ぶ(cb は投げない)。bringToFront は最小化を戻し、窓を出して前に出す。
// send は画面へメッセージを送る(窓ができる前と閉じたあとは投げてよい。送り出しがログに残して捨てる)。
// pickFolder はフォルダを 1 つだけ選ばせる(取り消したら空の配列)。openExternal は URL を既定のブラウザで開く。
// openPath はファイルを既定のアプリで開く。
export interface Host {
  readonly notifications: Notifications;
  readonly dock: Dock;
  readonly focused: () => boolean;
  readonly onFocus: (cb: () => void) => void;
  readonly bringToFront: () => void;
  readonly send: LocalSend;
  readonly pickFolder: () => Promise<string[]>;
  readonly openExternal: (url: string) => boolean;
  readonly openPath: (path: string) => boolean;
}

// Composed は組み立てたもの。
// handlers は画面の要求の受け手(終わり始めたら断る)。start は窓を作ったあとに呼ぶ。
// sessions と publisher はテストで見るために出す。refreshed は投げっぱなしのコマンドの一覧の取り直し(テストで待つ)。
export type Composed = {
  readonly handlers: Handlers & RemoteHandlers;
  readonly shutdown: Shutdown;
  readonly sessions: Manager;
  readonly publisher: app.Publisher;
  readonly refreshed: Promise<void>;
  start(): void;
};

// compose はコアを組み立て、手元の画面を接続として 1 つ足す。コアを組み立てられなければ投げる。
// remote はリモート接続が使う、外に触れるもの。wsl は WSL を扱う部品を作る関数で、無ければ WSL の一覧は空になる。
// 窓は compose のあとで index.ts が作り、attach で窓と画面への送り先を結んでから start を呼ぶ。
export async function compose(
  host: Host,
  sys: System,
  remote: RemoteSystem,
  wsl?: (machines: Machines) => Link & Distros,
): Promise<Composed> {
  const badges = new Badges(new DockBadge(host.dock));
  const notifier = new Notifier({
    notifications: host.notifications,
    onOpen: (r, machine) => {
      host.bringToFront();
      if (machine === localMachine) host.send("attentionOpen", requestData(r));
      else link.openAttention(machine, r);
    },
  });
  const link = new RemoteLink({
    sys: remote,
    send: host.send,
    badges,
    notify: (from, n) => notifier.notifyFrom(from, n),
  });
  const distros = wsl?.(link.machines);
  const core = await composeCore(sys, distros === undefined ? [link] : [link, distros]);
  const closing = (): boolean => core.shutdown.started;
  const connection = core.connect({
    // LocalSend は Send より多くの名前を送れるが、総称の関数どうしは名前の組の違いを比べられない
    send: host.send as Send,
    focused: host.focused,
    notifier,
    badge: badges.of(localMachine),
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
      ...desktopHandlers(desktop, core.marshal, closing),
      ...link.handlers(core.marshal, closing, distros),
    },
    shutdown: core.shutdown,
    sessions: core.sessions,
    publisher: core.publisher,
    refreshed: core.refreshed,
    start: () => {
      notifier.start();
      host.onFocus(() => link.focused());
      connection.start();
      core.start();
    },
  };
}
