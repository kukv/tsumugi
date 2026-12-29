// TS 版の入口。組み立てを compose に任せ、窓と RPC につなぐだけにする。
import { ApplicationMenu, BrowserView, BrowserWindow, type ElectrobunRPCSchema } from "electrobun/main";
import { errorText } from "../domain/errors";
import * as config from "../infra/config/config";
import type { LocalRPC } from "../rpc/remote";
import { maxRequestTime } from "../rpc/schema";
import { compose } from "./compose";
import { realSystem } from "./core";
import { electrobunHost, exitWithError, quit, quitEvents } from "./electrobun";
import { applicationMenu } from "./menu";
import { realRemote } from "./remote/system";
import { bindQuit } from "./shutdown";
import { mainWindowOptions } from "./window";
import { openWsl } from "./wsl/wsl";

// rpc/ は electrobun を import できないので、契約が Electrobun の RPC の形に合うことはここで確かめる(型だけ)
type AssertRPCSchema<T extends ElectrobunRPCSchema> = T;
export type CheckedRPC = AssertRPCSchema<LocalRPC>;

const host = electrobunHost();
try {
  const app = await compose(host, realSystem(), realRemote(), openWsl);
  // 受け手の型が BrowserView.defineRPC<LocalRPC> に合うことも、ここで型で確かめる
  const rpc = BrowserView.defineRPC<LocalRPC>({ maxRequestTime, handlers: { requests: app.handlers } });
  const menu = applicationMenu(config.isWindows());
  if (menu.length > 0) ApplicationMenu.setApplicationMenu(menu);
  const win = new BrowserWindow({ ...mainWindowOptions(config.isWindows()), rpc });
  // rpc.send は名前ごとの条件型で、総称の Send からは絞れない。名前と中身の組は Send の型で確かめてあるので、広げて渡す
  const send = rpc.send as (name: string, payload: unknown) => void;
  host.attach(win, (name, payload) => send(name, payload));
  app.start();
  // before-quit は待てないので、1 回目は止めて片づけ、終わったら改めて終える
  bindQuit(quitEvents, quit, app.shutdown);
} catch (e) {
  console.error("アプリを動かせません", { err: errorText(e) });
  exitWithError();
}
