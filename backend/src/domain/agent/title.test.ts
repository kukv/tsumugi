import { describe, expect, test } from "bun:test";
import { ValidationError } from "../errors";
import * as agent from "./agent";

describe("TestTitle", () => {
  test("前後の空白を落とす", () => {
    expect(agent.newTitle(" 通知の文言を修正 ").toString()).toBe("通知の文言を修正");
  });

  test("100 文字まで。コードポイントで数える", () => {
    expect(agent.newTitle("😀".repeat(99)).toString()).toBe("😀".repeat(99));
    expect(() => agent.newTitle("あ".repeat(101))).toThrow(ValidationError);
  });

  test("ふつうの名前はそのまま", () => {
    expect(agent.newTitle("通知").toString()).toBe("通知");
  });

  for (const raw of ["", "  ", "a\nb"]) {
    test(`${JSON.stringify(raw)} は断る`, () => {
      expect(() => agent.newTitle(raw)).toThrow(ValidationError);
    });
  }
});
