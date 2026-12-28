import { describe, expect, test } from "bun:test";
import { quote, ValidationError } from "../errors";
import { mustTaskName, newAgent, newWorkspace, legacySolo } from "./helpers.test";
import * as task from "./task";

describe("TestNewTitle", () => {
  const ok: [string, string | undefined][] = [
    ["ログインの修正", "ログインの修正"],
    ["  前後 の空白  ", "前後 の空白"],
    ["   ", undefined],
    ["あ".repeat(100), "あ".repeat(100)],
  ];
  for (const [raw, want] of ok) {
    test(quote(raw), () => {
      expect(task.parseTitle(raw)?.toString()).toBe(want);
    });
  }
  const ng: [string, string][] = [
    ["a\nb", "入力が正しくありません: タスクの名前に改行などの制御文字は使えません"],
    ["a\tb", "入力が正しくありません: タスクの名前に改行などの制御文字は使えません"],
    ["あ".repeat(101), "入力が正しくありません: タスクの名前は 100 文字までです"],
  ];
  for (const [raw, msg] of ng) {
    test(quote(raw), () => {
      expect(() => task.parseTitle(raw)).toThrow(ValidationError);
      expect(() => task.parseTitle(raw)).toThrow(msg);
    });
  }
});

describe("TestTaskDisplayName", () => {
  test("TaskDisplayName", () => {
    const tk = legacySolo(task.newID(), newWorkspace(), mustTaskName("fix-login"), newAgent("tsumugi"));
    expect(tk.displayName()).toBe("fix-login"); // 付けていないとき
    const renamed = tk.rename(task.parseTitle("ログインの修正"));
    expect(renamed.displayName()).toBe("ログインの修正"); // 付けたあと
    expect(renamed.rename(undefined).displayName()).toBe("fix-login"); // 消したあと
  });
});

describe("Review Focus", () => {
  // 絵文字は UTF-16 では 2 単位なので、s.length で数えると 50 個で上限に達してしまう
  test("絵文字を含む 100 文字は通り、101 文字は ValidationError", () => {
    const hundred = "😀".repeat(50) + "あ".repeat(50);
    expect(task.parseTitle(hundred)?.toString()).toBe(hundred);
    expect(() => task.parseTitle(hundred + "😀")).toThrow(ValidationError);
    expect(() => task.parseTitle(hundred + "😀")).toThrow("入力が正しくありません: タスクの名前は 100 文字までです");
  });
});
