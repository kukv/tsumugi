// 画面の入口。Electrobun の代わりに、app.ts が置く関数でバックエンドとつなぐ
import type { Request } from "../../frontend/src/api/electrobun";
import { createMessageHub, type Messages } from "../../frontend/src/app/electrobunMessages";
import { mount } from "../../frontend/src/mount";

declare global {
  interface Window {
    // 要求をバックエンドに渡す。app.ts が exposeFunction で置く
    e2eRequest: Request;
    // バックエンドからのメッセージを配る。app.ts が呼ぶ。画面を読み込むまでは無い
    e2eMessage?: (name: keyof Messages, payload: unknown) => void;
  }
}

const hub = createMessageHub();
window.e2eMessage = (name, payload) => hub.messages[name](payload as never);

mount(document.getElementById("root") as HTMLElement, { request: window.e2eRequest, subscribe: hub.subscribe });
