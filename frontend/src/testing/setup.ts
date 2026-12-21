import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// vitest の globals を使わないので、Testing Library の自動の後片付けが効かない。テストごとに描いたものを外す
afterEach(cleanup);

// jsdom に無い。Radix の RadioGroup はフォームの中で使うと、隠した input の大きさを測るために使う
if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
