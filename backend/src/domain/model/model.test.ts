import { describe, expect, test } from "bun:test";
import { ValidationError } from "../errors";
import * as model from "./model";

const opus = new model.Model({ id: model.newID("opus"), name: "Opus", efforts: ["low", "high", "max"] });
const haiku = new model.Model({ id: model.newID("haiku"), name: "Haiku", efforts: [] });
const cliDefault = new model.Model({ id: model.newID("default"), name: "Default", efforts: model.efforts });
const list = [cliDefault, opus, haiku];

const choice = (id: string, effort: model.Effort) => new model.Choice({ model: model.parseID(id), effort });

describe("ID", () => {
  test("claude のモデルの名前を受け付け、空は既定にする", () => {
    expect(model.parseID("claude-opus-5-6[1m]").toString()).toBe("claude-opus-5-6[1m]");
    expect(model.parseID("").isZero()).toBe(true);
  });

  test("オプションに見える名前と、空白や制御文字を断る", () => {
    for (const raw of ["", "-p", "a b", "a\nb", " opus"]) {
      expect(() => model.newID(raw)).toThrow(ValidationError);
    }
    expect(() => model.newID("-p")).toThrow('入力が正しくありません: モデル "-p" が正しくありません');
  });
});

test("知らないエフォートを断る", () => {
  expect(model.parseEffort("")).toBe("");
  expect(model.parseEffort("xhigh")).toBe("xhigh");
  expect(() => model.parseEffort("ultra")).toThrow('入力が正しくありません: エフォート "ultra" が正しくありません');
});

test("options は既定を先頭に置き、claude の default を除く", () => {
  expect(model.options(list).map((m) => [m.id.toString(), m.name, m.efforts.length])).toEqual([
    ["", "既定", 5],
    ["opus", "Opus", 3],
    ["haiku", "Haiku", 0],
  ]);
});

test("fit は、モデルが対応しないエフォートだけを既定に戻す", () => {
  expect(model.fit(choice("opus", "high"), list)).toEqual(choice("opus", "high"));
  expect(model.fit(choice("opus", "xhigh"), list)).toEqual(choice("opus", ""));
  expect(model.fit(choice("haiku", "low"), list)).toEqual(choice("haiku", ""));
  expect(model.fit(choice("", "xhigh"), list)).toEqual(choice("", "xhigh"));
  // 一覧に無いモデルは対応が分からない
  expect(model.fit(choice("old", "xhigh"), list)).toEqual(choice("old", "xhigh"));
});

test("resets は、選んでいたものが既定に戻るときだけ真", () => {
  expect(choice("opus", "").resets(choice("haiku", "low"))).toBe(false);
  expect(choice("", "").resets(choice("opus", "high"))).toBe(false);
  expect(choice("opus", "").resets(choice("", ""))).toBe(true);
  expect(choice("opus", "high").resets(choice("haiku", ""))).toBe(true);
});
