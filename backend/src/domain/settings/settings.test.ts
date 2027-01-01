import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import { ConflictError, ValidationError } from "../errors";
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

  test("自動は、オンの AI が 1 つでも残す", () => {
    expect(settings.newAISettings({ ...def, agent: "auto" }).agent).toBe("auto");
  });

  test("作るエージェントの AI は、指定、画面の選択の順で決め、自動なら決めない", () => {
    const s = settings.newAISettings({ ...def, openai: on });
    expect(s.spawnAI("openai", sonnet)).toBe("openai");
    expect(s.spawnAI("openai", "auto")).toBe("openai");
    expect(s.spawnAI(undefined, sonnet)).toBe("claude");
    expect(s.spawnAI(undefined, "auto")).toBeUndefined();
  });

  test("作るエージェントの AI がオフなら断る", () => {
    const caught = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        return e;
      }
      return undefined;
    };
    const asked = caught(() => def.spawnAI("openai", sonnet));
    expect(asked).toBeInstanceOf(ConflictError);
    expect((asked as Error).message).toBe("いまの状態ではできません: OpenAI はオフです。設定でオンにすると使えます");
    const chosen = caught(() => def.spawnAI(undefined, defaultOf("openai")));
    expect(chosen).toBeInstanceOf(ConflictError);
    expect((chosen as Error).message).toBe(
      "いまの状態ではできません: これから作るエージェントの AI(OpenAI)がオフです。利用者がリードの会話の「エージェント」のボタンで選び直すと、作れます",
    );
  });

  test("画面で同じ AI を選んでいればその選択、違うか自動なら設定のその AI の値を土台にする", () => {
    const gpt = { enabled: true, model: model.newID("gpt"), effort: "low" } as const;
    const s = settings.newAISettings({ ...def, openai: gpt });
    const set = new model.Choice({ ai: "openai", model: gpt.model, effort: "low" });
    expect(s.spawnBase("claude", sonnet)).toEqual(sonnet);
    expect(s.spawnBase("openai", sonnet)).toEqual(set);
    expect(s.spawnBase("openai", "auto")).toEqual(set);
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
