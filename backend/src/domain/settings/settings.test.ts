import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import { ValidationError } from "../errors";
import * as model from "../model/model";
import * as settings from "./settings";

describe("TestNewLocations", () => {
  test("NewLocations", () => {
    const abs = fspathtest.abs;

    // 置き場所が 0 個
    expect(() => settings.newLocations([], abs("/w"))).toThrow(ValidationError);
    expect(() => settings.newLocations([], abs("/w"))).toThrow(
      "入力が正しくありません: リポジトリの置き場所を 1 つ以上指定してください",
    );
    // ワークスペースの置き場所が無い
    expect(() => settings.newLocations([abs("/a")], undefined)).toThrow(ValidationError);

    const got = settings.newLocations([abs("/a"), abs("/A"), abs("/b")], abs("/w"));
    expect(got.repoRoots).toEqual([abs("/a"), abs("/b")]);

    // 置き場所が無いのに ready でない
    expect(new settings.Settings({ locations: undefined }).ready()).toBe(false);
    // 置き場所があるのに ready
    expect(new settings.Settings({ locations: got }).ready()).toBe(true);
  });
});

describe("AISettings", () => {
  const def = settings.defaultAISettings;
  const on = { enabled: true, model: undefined, effort: "" } as const;
  const off = { ...on, enabled: false };
  const sonnet = new model.Choice({ ai: "claude", model: model.newID("sonnet"), effort: "high" });
  const defaultOf = (ai: model.AI) => new model.Choice({ ai, model: undefined, effort: "" });

  test("両方はオフにできない", () => {
    expect(() => settings.newAISettings({ ...def, claude: off, openai: off })).toThrow(ValidationError);
    expect(() => settings.newAISettings({ ...def, claude: off, openai: off })).toThrow(
      "入力が正しくありません: 使う AI を 1 つ以上オンにしてください",
    );
  });

  test("閾値は 1〜100 の整数", () => {
    for (const threshold of [1, 100]) expect(settings.newAISettings({ ...def, threshold }).threshold).toBe(threshold);
    for (const threshold of [0, 101, 79.5, Number.NaN]) {
      expect(() => settings.newAISettings({ ...def, threshold })).toThrow(
        "入力が正しくありません: 使用率の閾値は 1〜100 の整数で指定してください",
      );
    }
  });

  test("初期値の AI がオフなら、もう一方の既定にする", () => {
    const got = settings.newAISettings({
      ...def,
      claude: off,
      openai: on,
      lead: sonnet,
      agent: defaultOf("openai"),
    });
    expect(got.lead).toEqual(defaultOf("openai"));
    expect(got.agent).toEqual(defaultOf("openai"));
    expect(settings.newAISettings({ ...def, lead: defaultOf("openai"), agent: sonnet })).toEqual(
      settings.newAISettings({ ...def, agent: sonnet }),
    );
  });
});

test("newKeepClosed は 0〜100 の整数だけを受ける", () => {
  expect([0, 100].map(settings.newKeepClosed)).toEqual([0, 100]);
  for (const n of [-1, 101, 1.5, Number.NaN]) {
    expect(() => settings.newKeepClosed(n)).toThrow(
      "入力が正しくありません: クローズ済みのエージェントを残す数は 0〜100 の整数で指定してください",
    );
  }
});
