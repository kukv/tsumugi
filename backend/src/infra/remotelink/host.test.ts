import { expect, spyOn, test } from "bun:test";
import os from "node:os";
import { pcName } from "./host";

test("PC の名前は、末尾の .local だけを除く", () => {
  const spy = spyOn(os, "hostname");
  try {
    spy.mockReturnValue("desk.local");
    expect(pcName()).toBe("desk");
    spy.mockReturnValue("desk.local.example");
    expect(pcName()).toBe("desk.local.example");
  } finally {
    // mockReset では本物に戻らず、後のファイルに漏れる
    spy.mockRestore();
  }
});
