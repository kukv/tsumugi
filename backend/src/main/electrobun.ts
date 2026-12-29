// Electrobun の機能を compose の Host と、終わり方の QuitEvents に結ぶ。
// main/ で electrobun を import してよいのは、このファイルと index.ts だけ。ほかは interface で受けてテストする。
// ここは実機でしか動かないので、結ぶだけにして判断を置かない。
import Electrobun, { Dock, Utils } from "electrobun/main";
import { errorText } from "../domain/errors";
import type { Host } from "./compose";
import type { Messages, Send } from "./publisher";
import type { QuitEvents } from "./shutdown";

// Win は Electrobun の BrowserWindow のうち、使う分(BrowserWindow の型引数の RPC に関わらず受けるため、形で書く)。
export type Win = {
  unminimize(): unknown;
  show(): unknown;
  activate(): unknown;
  isFullScreen(): boolean;
  on(name: string, handler: (event: unknown) => void): void;
};

// ElectrobunHost は Host に、窓ができたあとで窓と画面への送り先を結ぶ attach を足したもの。
export type ElectrobunHost = Host & {
  attach(win: Win, send: Send): void;
};

// electrobunHost は Host を作る。窓に関わるもの(前にあるか、前に出す、画面へ送る)は attach のあとで効く。
export function electrobunHost(): ElectrobunHost {
  let win: Win | undefined;
  let send: Send | undefined;
  // Electrobun の窓に isFocused が無いので、focus と blur で追う。focus が届くまでは前に無いものとする(通知を出す側に倒す)
  let focused = false;
  return {
    notifications: {
      showNotification: (o) => Utils.showNotification(o),
      onNotificationClick: (cb) => Utils.onNotificationClick(cb),
    },
    dock: { setBadge: (label) => Dock.setBadge(label) },
    focused: () => focused,
    bringToFront: () => {
      if (win === undefined) return;
      win.unminimize();
      win.show();
      win.activate();
    },
    send: <K extends keyof Messages>(name: K, payload: Messages[K]) => {
      // 窓ができる前と閉じたあとは投げる(送り出しがログに残して捨てる)
      if (send === undefined) throw new Error("窓がありません");
      send(name, payload);
    },
    // ファイルは選ばせず、フォルダを 1 つだけ選ばせる。取り消したときの [] は service.ts が "" にする
    pickFolder: () =>
      Utils.openFileDialog({ canChooseFiles: false, canChooseDirectory: true, allowsMultipleSelection: false }),
    openExternal: (url) => Utils.openExternal(url),
    openPath: (path) => Utils.openPath(path),
    writeClipboard: (text) => Utils.clipboardWriteText(text),
    // Electrobun 2.0.8 に「名前を付けて保存」のダイアログが無いので、フォルダだけを選ばせる
    pickSaveFolder: () =>
      Utils.openFileDialog({
        startingFolder: Utils.paths.downloads,
        canChooseFiles: false,
        canChooseDirectory: true,
        allowsMultipleSelection: false,
      }),
    attach: (w, s) => {
      win = w;
      send = s;
      w.on("focus", () => {
        focused = true;
      });
      w.on("blur", () => {
        focused = false;
      });
      // 閉じた窓へは送らない(閉じたあとの送り先は Electrobun まかせにせず、投げて送り出しのログに残す)
      w.on("close", () => {
        win = undefined;
        send = undefined;
      });
      // 全画面かどうかが変わると大きさが変わるので、そのたびに画面へ知らせる
      w.on("resize", () => {
        try {
          s("windowFrame", { fullscreen: w.isFullScreen() });
        } catch (e) {
          console.error("全画面かどうかを画面へ送れません", { err: errorText(e) });
        }
      });
    },
  };
}

// quitEvents は Electrobun の before-quit を QuitEvents にする。
export const quitEvents: QuitEvents = {
  on: (name, handler) => {
    Electrobun.events.on(name, handler);
  },
};

// quit はアプリを終える(before-quit をもう一度流す)。
export function quit(): void {
  Utils.quit();
}

// exitWithError は起動できなかったときに、終わりのコードを 1 にして終える。
export function exitWithError(): void {
  Utils.quit(1);
}
