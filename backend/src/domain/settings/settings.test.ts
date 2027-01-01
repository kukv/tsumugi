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
  const on = { ...def.claude, enabled: true };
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

  test("作るエージェントの AI は、指定、画面の選択の順で決め、自動なら使用率で選ぶ。オンの AI が 1 つなら、それに決まる", () => {
    const s = settings.newAISettings({ ...def, openai: on });
    expect(s.spawnAI("openai", sonnet)).toEqual({ kind: "asked", ai: "openai" });
    expect(s.spawnAI("openai", "auto")).toEqual({ kind: "asked", ai: "openai" });
    expect(s.spawnAI(undefined, sonnet)).toEqual({ kind: "chosen", ai: "claude" });
    expect(s.spawnAI(undefined, "auto")).toEqual({ kind: "usage" });
    const one = settings.newAISettings({ ...s, claude: off });
    expect(one.spawnAI(undefined, "auto")).toEqual({ kind: "only", ai: "openai" });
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

  describe("作るエージェントのモデルとエフォート", () => {
    const efforts: model.Effort[] = ["low", "high"];
    const list = ["own", "row"].map((id) => new model.Model({ id: model.newID(id), name: id, efforts }));
    const [own, row, gone] = [model.newID("own"), model.newID("row"), model.newID("gone")];
    const unasked = { kind: undefined, model: undefined, effort: undefined };
    // 設計の行だけを変えた設定。AI の値は own・low
    const withRow = (design: settings.ModelUse) =>
      settings.newAISettings({
        ...def,
        openai: { enabled: true, model: own, effort: "low", kinds: { ...settings.defaultKinds, design } },
      });
    const openai = (id: model.ID | undefined, effort: model.Effort) =>
      new model.Choice({ ai: "openai", model: id, effort });
    const design = { ...unasked, kind: "design" } as const;

    test("画面で同じ AI を選んでいればその選択、違えば AI の値を土台にし、どちらも表は使わない", () => {
      const s = withRow({ model: row, effort: "high" });
      expect(s.spawn("claude", sonnet, design, [])).toEqual({ choice: sonnet, lost: false });
      expect(s.spawn("openai", sonnet, design, list)).toEqual({ choice: openai(own, "low"), lost: false });
    });

    test("自動なら表の行を使い、「既定」は AI の値で埋める。モデルを選んだ行のエフォートは埋めない", () => {
      for (const [use, want] of [
        [{ model: undefined, effort: "" }, openai(own, "low")],
        [{ model: undefined, effort: "high" }, openai(own, "high")],
        [{ model: row, effort: "" }, openai(row, "")],
        [{ model: row, effort: "high" }, openai(row, "high")],
        // モデルが対応しないエフォートは「既定」に戻す
        [{ model: row, effort: "max" }, openai(row, "")],
      ] as const) {
        expect(withRow(use).spawn("openai", "auto", design, list)).toEqual({ choice: want, lost: false });
      }
    });

    test("種類を渡されないか、変えていない種類なら、AI の値を使う", () => {
      const s = withRow({ model: row, effort: "high" });
      for (const kind of [undefined, "review"] as const) {
        expect(s.spawn("openai", "auto", { ...unasked, kind }, list).choice).toEqual(openai(own, "low"));
      }
    });

    test("リードが渡した項目は、表の行より優先する", () => {
      const s = withRow({ model: row, effort: "high" });
      expect(s.spawn("openai", "auto", { ...design, model: own }, list).choice).toEqual(openai(own, "high"));
      expect(s.spawn("openai", "auto", { ...design, effort: "low" }, list).choice).toEqual(openai(row, "low"));
    });

    test("行のモデルが一覧に無ければ AI の値を使い、そのことを返す。一覧がまだ無ければそのまま使う", () => {
      const s = withRow({ model: gone, effort: "high" });
      expect(s.spawn("openai", "auto", design, list)).toEqual({ choice: openai(own, "low"), lost: true });
      expect(s.spawn("openai", "auto", design, [])).toEqual({ choice: openai(gone, "high"), lost: false });
      // モデルを渡されていれば、行のモデルは使わないので返さない
      expect(s.spawn("openai", "auto", { ...design, model: row }, list)).toEqual({
        choice: openai(row, "low"),
        lost: false,
      });
    });

    test("保存する前に、表のエフォートも、使うモデルが対応しなければ「既定」に戻す", () => {
      const lists = { claude: [], openai: list };
      expect(withRow({ model: row, effort: "max" }).fit(lists).openai.kinds.design).toEqual({ model: row, effort: "" });
      expect(withRow({ model: undefined, effort: "max" }).fit(lists).openai.kinds.design.effort).toBe("");
      expect(withRow({ model: row, effort: "high" }).fit(lists).openai.kinds.design.effort).toBe("high");
    });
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
