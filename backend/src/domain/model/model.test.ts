import { describe, expect, test } from "bun:test";
import * as agent from "../agent/agent";
import { ValidationError } from "../errors";
import * as model from "./model";

const opus = new model.Model({ id: model.newID("opus"), name: "Opus", efforts: ["low", "high", "max"] });
const haiku = new model.Model({ id: model.newID("haiku"), name: "Haiku", efforts: [] });
const cliDefault = new model.Model({ id: model.newID("default"), name: "Default", efforts: model.efforts });
const list = [cliDefault, opus, haiku];

const choice = (id: string, effort: model.Effort) =>
  new model.Choice({ ai: "claude", model: model.parseID(id), effort });

describe("ID", () => {
  test("claude のモデルの名前を受け付け、空は既定にする", () => {
    expect(model.parseID("claude-opus-5-6[1m]")?.toString()).toBe("claude-opus-5-6[1m]");
    expect(model.parseID("")).toBeUndefined();
  });

  test("オプションに見える名前と、空白や制御文字を断る", () => {
    for (const raw of ["", "-p", "a b", "a\nb", " opus"]) {
      expect(() => model.newID(raw)).toThrow(ValidationError);
    }
    expect(() => model.newID("-p")).toThrow('入力が正しくありません: モデル "-p" が正しくありません');
  });
});

test("知らない AI を断る", () => {
  expect(model.parseAI("openai")).toBe("openai");
  expect(() => model.parseAI("gemini")).toThrow('入力が正しくありません: AI "gemini" が正しくありません');
});

test("知らないエフォートを断る", () => {
  expect(model.parseEffort("")).toBe("");
  expect(model.parseEffort("xhigh")).toBe("xhigh");
  expect(() => model.parseEffort("ultra")).toThrow('入力が正しくありません: エフォート "ultra" が正しくありません');
});

test("options は既定を先頭に置き、claude の default を除く", () => {
  expect(model.options(list).map((m) => [m.id?.toString(), m.name, m.efforts.length])).toEqual([
    [undefined, "既定", 5],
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

describe("実際に使われたものの記録", () => {
  const [a, b, c] = [agent.newID(), agent.newID(), agent.newID()];
  const rec = (id: agent.ID, ch: model.Choice, name: string): model.AppliedRecord => ({
    agent: id,
    choice: ch,
    applied: { name, effort: "medium" },
  });
  const base = model.defaultChoice;

  test("自分の記録を優先し、無ければ同じ選択の一番新しいものを使う", () => {
    const got = [rec(a, base, "A"), rec(b, base, "B"), rec(c, choice("opus", ""), "C")].reduce(
      model.remember,
      [] as readonly model.AppliedRecord[],
    );
    const name = (id: agent.ID, ch: model.Choice) => {
      const r = model.appliedOf(got, id, ch);
      return r?.name ?? "";
    };
    expect(name(a, base)).toBe("A");
    expect(name(c, base)).toBe("B");
    expect(name(a, choice("opus", "high"))).toBe("");
    // 同じ「既定」でも、AI が違えば別の選択
    expect(name(a, new model.Choice({ ai: "openai", model: undefined, effort: "" }))).toBe("");
  });

  test("同じエージェントの前の記録は置き換え、200 件を超えたら古いものから捨てる", () => {
    let got: readonly model.AppliedRecord[] = [rec(a, base, "古い")];
    got = model.remember(got, rec(a, base, "新しい"));
    expect(got.map((r) => r.applied.name)).toEqual(["新しい"]);
    for (let i = 0; i < 200; i++) got = model.remember(got, rec(agent.newID(), base, "ほか"));
    expect(got.length).toBe(200);
    expect(got.some((r) => r.agent.equals(a))).toBe(false);
  });
});

describe("override", () => {
  const opus = new model.Model({ id: model.newID("opus"), name: "Opus", efforts: ["low", "high"] });
  const haiku = new model.Model({ id: model.newID("haiku"), name: "Haiku", efforts: [] });
  const cliDefault = new model.Model({ id: model.newID("default"), name: "Default", efforts: [] });
  const list = [cliDefault, opus, haiku];
  const of = (id: string, effort: model.Effort) => new model.Choice({ ai: "claude", model: model.parseID(id), effort });
  const asked = (id: string, effort?: model.Effort) => ({ model: model.parseID(id), effort });

  test.each([
    ["指定していない項目は土台のまま", of("opus", "high"), asked("", "low"), of("opus", "low")],
    ["土台のエフォートが合わなければ既定に戻す", of("opus", "high"), asked("haiku"), of("haiku", "")],
    ["既定のモデルには、どの段階も渡せる", of("", ""), asked("", "max"), of("", "max")],
  ])("%s", (_, base, ask, want) => {
    expect(model.override(base, ask, list)).toEqual(want);
  });

  test("一覧がまだ無ければ、確かめずにそのまま使う", () => {
    expect(model.override(of("", ""), asked("new", "max"), [])).toEqual(of("new", "max"));
  });

  test.each([
    [
      "一覧に無いモデル",
      asked("gpt"),
      '入力が正しくありません: Claude に "gpt" というモデルはありません。選べるのは opus（Opus）、haiku（Haiku） です',
    ],
    [
      "対応しないエフォート",
      asked("opus", "max"),
      "入力が正しくありません: Opus はエフォート max に対応していません。選べるのは low、high です",
    ],
    [
      "エフォートの無いモデル",
      asked("haiku", "low"),
      "入力が正しくありません: Haiku はエフォート low に対応していません。エフォートは選べません",
    ],
  ])("%sは断る", (_, ask, want) => {
    const f = () => model.override(of("", ""), ask, list);
    expect(f).toThrow(ValidationError);
    expect(f).toThrow(want);
  });
});
