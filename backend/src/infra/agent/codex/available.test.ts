import { expect, test } from "bun:test";
import { unavailable } from "./available";

test("Windows だけで断る", () => {
  expect(unavailable("win32")).toBe("Windows ではまだ使えません");
  expect(unavailable("darwin")).toBeUndefined();
});
