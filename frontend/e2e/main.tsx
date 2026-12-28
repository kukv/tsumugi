// E2E の画面の入口。Electrobun の代わりに、Playwright の fixture(fixture.ts)が置く関数で bun とつなぐ
import type { Request } from "../src/api/electrobun";
import { createMessageHub, type Messages } from "../src/app/electrobunMessages";
import { mount } from "../src/mount";

declare global {
  interface Window {
    // 要求を子に渡す。fixture が exposeFunction で置く
    e2eRequest: Request;
    // 子からのメッセージを配る。fixture が呼ぶ。画面を読み込むまでは無い
    e2eMessage?: (name: keyof Messages, payload: unknown) => void;
  }
}

const hub = createMessageHub();
window.e2eMessage = (name, payload) => hub.messages[name](payload as never);

mount(document.getElementById("root") as HTMLElement, { request: window.e2eRequest, subscribe: hub.subscribe });
