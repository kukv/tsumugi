import { expect, test } from "bun:test";
import { captureLogs, FakeClock } from "../../app/remote/helpers.test";
import { MachineList } from "./list";
import type { MachineSpec } from "./ports";

captureLogs();

function open() {
  const changed: [string, boolean][] = [];
  const list = new MachineList({
    clock: new FakeClock(),
    greeting: { version: "1", boot: "b" },
    newID: () => "r",
    onChange: (id, online) => changed.push([id, online]),
    onPush: () => {},
  });
  return { list, changed };
}

const spec = (name: string): MachineSpec => ({
  id: "m1",
  kind: "remote",
  name,
  dialer: { dial: () => new Promise(() => {}) },
  authenticate: async () => ({ ok: false, reason: "closed" }),
  restricted: true,
});

test("同じ ID を足すと置き換え、前の返した関数では新しいほうを外さない", () => {
  const { list, changed } = open();
  const removeOld = list.add(spec("old"));
  const removeNew = list.add(spec("new"));
  removeOld();
  expect(list.views().map((v) => v.name)).toEqual(["new"]);
  changed.length = 0;
  removeNew();
  removeNew();
  expect(list.views()).toEqual([]);
  expect(changed).toEqual([["m1", false]]);
});

test("閉じたあとに足しても、つながない", () => {
  const { list, changed } = open();
  list.close();
  list.add(spec("x"))();
  expect(list.views()).toEqual([]);
  expect(changed).toEqual([]);
});
