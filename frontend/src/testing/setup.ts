import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// vitest の globals を使わないので、Testing Library の自動の後片付けが効かない。テストごとに描いたものを外す
afterEach(cleanup);

// jsdom に無い。会話の時系列が欄の高さを見るためと、Radix の RadioGroup がフォームの中で隠した input の大きさを測るために使う
if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
