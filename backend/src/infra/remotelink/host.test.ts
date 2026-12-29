import { afterEach, expect, spyOn, test } from "bun:test";
import os from "node:os";
import { pcName } from "./host";

const spy = spyOn(os, "hostname");
afterEach(() => {
  spy.mockReset();
});

test("PC の名前は、末尾の .local だけを除く", () => {
  spy.mockReturnValue("desk.local");
  expect(pcName()).toBe("desk");
  spy.mockReturnValue("desk.local.example");
  expect(pcName()).toBe("desk.local.example");
});
