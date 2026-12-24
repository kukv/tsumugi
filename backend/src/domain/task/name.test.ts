import { describe, expect, test } from "bun:test";
import { quote, ValidationError } from "../errors";
import { mustTaskName } from "./helpers.test";
import * as task from "./task";

describe("TestNameDirName", () => {
  const cases: [string, string][] = [
    ["ログインの callback URL を揃える", "ログインの-callback-URL-を揃える"],
    ["feature/login", "feature-login"],
    ["  fix-login  ", "fix-login"],
    ["A: B、C（仮）", "A-B-C-仮"],
    ["v1.2_test", "v1.2_test"],
    ["/.foo", "foo"], // 隠しディレクトリにしない
    ["/.-.foo", "foo"],
    ["か\u3099", "か\u3099"], // 濁点が結合文字に分かれていても落とさない
  ];
  for (const [input, want] of cases) {
    test(quote(input), () => {
      expect(task.newName(input).dirName()).toBe(want);
    });
  }
});

describe("TestNameTrimsSpace", () => {
  test("NameTrimsSpace", () => {
    expect(mustTaskName("  ログインを 直す\n").toString()).toBe("ログインを 直す");
  });
});

describe("TestNameRejects", () => {
  const cases: [string, string][] = [
    ["", "タスク名が空です"],
    ["   ", "タスク名が空です"],
    ["a\nb", "タスク名に改行などの制御文字は使えません"],
    [".hidden", "タスク名は「.」で始められません"],
    ["../etc", "タスク名は「.」で始められません"],
    ["!!!", "タスク名に文字か数字を入れてください"],
    ["あ".repeat(86), "タスク名が長すぎます（日本語でおよそ 80 文字まで）"],
  ];
  for (const [input, want] of cases) {
    test(quote(input), () => {
      expect(() => task.newName(input)).toThrow(ValidationError);
      expect(() => task.newName(input)).toThrow(`入力が正しくありません: ${want}`);
    });
  }
  // 255 バイトちょうどは通る
  test("85 文字", () => {
    expect(task.newName("あ".repeat(85)).toString()).toBe("あ".repeat(85));
  });
});
