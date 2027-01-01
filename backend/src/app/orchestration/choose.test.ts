import { describe, expect, spyOn, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import { ConflictError, ValidationError } from "../../domain/errors";
import * as model from "../../domain/model/model";
import * as settings from "../../domain/settings/settings";
import * as timeline from "../../domain/timeline/timeline";
import * as usage from "../../domain/usage/usage";
import * as timelinetest from "../../timelinetest/timelinetest";
import type { Ask } from "../session/cli";
import { addedOf, allow, at, caught, type Env, leadOf, newAgent, newEnv, now, teamTask, unasked } from "./helpers.test";
import type { SpawnInput } from "./tools";

const def = settings.defaultAISettings;
const gpt = model.newID("gpt");
const both = settings.newAISettings({ ...def, openai: { ...def.openai, enabled: true, model: gpt, effort: "low" } });
const openaiOnly = settings.newAISettings({ ...both, claude: { ...def.claude, enabled: false } });
const openaiChoice = new model.Choice({ ai: "openai", model: gpt, effort: "low" });

const input: SpawnInput = {
  repo: "nimbus",
  branch: undefined,
  title: agent.newTitle("通知の文言を修正"),
  instruction: "直して",
  ...unasked,
};
const made = ["RequireSpawnable", "Add", "Spawn", "Deliver", "RefreshSandbox"];
const madeByAuto = ["RequireSpawnable", "Add", "Spawn", "Notify", "Notify", "Deliver", "RefreshSandbox"];

// week は週の枠だけの使用率。
const week = (percent: number) =>
  new usage.Plan({ windows: [new usage.Window({ minutes: 10080, percent })], takenAt: now });
const plansOf = (claude: number, openai: number): usage.Plans =>
  new Map([
    ["claude", week(claude)],
    ["openai", week(openai)],
  ]);

// setup は、リードの会話で chosen を選んだタスクを用意する。
function setup(chosen: model.SpawnChoice = "auto", plans: usage.Plans = new Map()) {
  const tk = teamTask().chooseSpawn(chosen);
  const e = newEnv(tk);
  e.settings.ai = both;
  e.spawner.agent = newAgent("nimbus");
  e.spawner.added = addedOf(e.spawner.agent);
  e.sessions.plans = async () => plans;
  const lead = leadOf(tk).id;
  const spawn = (extra: Partial<SpawnInput> = {}, ask: Ask = allow, signal?: AbortSignal) =>
    e.svc.spawn(lead, { ...input, ...extra }, true, ask, signal);
  return { e, lead, created: e.spawner.agent, spawn };
}

const choiceOf = (e: Env) => e.log.calls().find((c) => c.method === "Spawn")?.choice;
const never: Ask = async () => {
  throw new Error("確かめるはずがない");
};

describe("自動で選ぶとき", () => {
  test("選んだ AI の設定の値で作り、理由を両方の会話に残して返す", async () => {
    const { e, lead, created, spawn } = setup("auto", plansOf(92, 10));
    const reason = "自動で OpenAI を選びました（Claude の使用率が 80% を超えたため）";
    expect(await spawn({}, never)).toEqual({ agent: created, note: reason });
    expect(choiceOf(e)).toEqual(openaiChoice);
    expect(e.log.methods()).toEqual(madeByAuto);
    expect(e.log.calls().filter((c) => c.method === "Notify")).toEqual([
      { method: "Notify", agent: created.id, text: reason },
      { method: "Notify", agent: lead, text: `「通知の文言を修正」は${reason}` },
    ]);
  });

  test("知らせを残せなくても、作って指示を届ける", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { e, spawn } = setup();
      e.sessions.notifyErr = new Error("書けません");
      await spawn();
      expect(e.log.methods()).toEqual(madeByAuto);
      expect(logged).toHaveBeenCalledTimes(2);
    } finally {
      logged.mockRestore();
    }
  });

  test("エフォートだけの指定なら、自動は働く", async () => {
    const { e, spawn } = setup();
    expect((await spawn({ effort: "max" })).note).toBe("自動で Claude を選びました（優先する AI）");
    expect(choiceOf(e)).toEqual(new model.Choice({ ai: "claude", model: undefined, effort: "max" }));
  });

  test("使用率を待つ間は作り始めず、道具の行は実行中のまま。中断されたら何も作らない", async () => {
    const { e, spawn } = setup();
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<usage.Plans>();
    e.sessions.plans = () => {
      asked.resolve();
      return answer.promise;
    };
    const ctrl = new AbortController();
    const spawning = caught(spawn({}, never, ctrl.signal));
    await asked.promise;
    expect(e.log.methods()).toEqual(["RequireSpawnable"]);
    const call = timelinetest.event({ kind: "tool_use", toolName: timeline.toolWsSpawn, toolUseID: "t1" });
    expect(timeline.buildLead([call], () => false)).toMatchObject([{ kind: "work", tools: [{ done: false }] }]);

    const reason = new Error("中断");
    ctrl.abort(reason);
    answer.resolve(new Map());
    expect(await spawning).toBe(reason);
    expect(e.log.methods()).toEqual(["RequireSpawnable"]);
  });
});

describe("作業の種類を渡したとき", () => {
  const mini = model.newID("mini");
  const gone = model.newID("gone");
  const miniChoice = new model.Choice({ ai: "openai", model: mini, effort: "high" });
  const withDesign = (base: settings.AISettings, id: model.ID) =>
    settings.newAISettings({
      ...base,
      openai: { ...base.openai, kinds: { ...settings.defaultKinds, design: { model: id, effort: "high" } } },
    });
  const list = [gpt, mini].map((id) => new model.Model({ id, name: id.toString(), efforts: ["low", "high"] }));
  const lost = "設定したモデルが一覧に無いため、既定のモデルを使います";
  const noUsage = () => Promise.reject(new Error("使用率を見るはずがない"));

  test("自動で選んだ AI の表の値で作り、種類も知らせる", async () => {
    const { e, spawn } = setup("auto", plansOf(92, 10));
    e.settings.ai = withDesign(both, mini);
    expect((await spawn({ kind: "design" }, never)).note).toEndWith("。作業の種類は「設計」です");
    expect(choiceOf(e)).toEqual(miniChoice);
    expect(e.log.methods()).toEqual(madeByAuto);
  });

  test("オンの AI が 1 つなら、使用率を見ず、確かめもせずに表の値で作り、種類だけを知らせる", async () => {
    const { e, lead, created, spawn } = setup();
    e.settings.ai = withDesign(openaiOnly, mini);
    e.sessions.plans = noUsage;
    const note = "作業の種類「設計」で作りました";
    expect(await spawn({ kind: "design" }, never)).toEqual({ agent: created, note });
    expect(choiceOf(e)).toEqual(miniChoice);
    expect(e.log.calls().filter((c) => c.method === "Notify")).toEqual([
      { method: "Notify", agent: created.id, text: note },
      { method: "Notify", agent: lead, text: `「通知の文言を修正」は${note}` },
    ]);
  });

  test("オンの AI が 1 つで種類も無ければ、知らせを残さない", async () => {
    const { e, spawn } = setup();
    e.settings.ai = openaiOnly;
    expect((await spawn({}, never)).note).toBeUndefined();
    expect(choiceOf(e)).toEqual(openaiChoice);
    expect(e.log.methods()).toEqual(made);
  });

  test("AI だけを指定しても表を使う。表のモデルが一覧に無ければ、結果でだけ伝える", async () => {
    const { e, spawn } = setup();
    e.sessions.plans = noUsage;
    e.models.set("openai", list);
    e.settings.ai = withDesign(both, mini);
    expect((await spawn({ kind: "design", ai: "openai" }, never)).note).toBeUndefined();
    expect(choiceOf(e)).toEqual(miniChoice);

    const other = setup();
    other.e.models.set("openai", list);
    other.e.settings.ai = withDesign(both, gone);
    expect((await other.spawn({ kind: "design", ai: "openai" }, never)).note).toBe(lost);
    expect(choiceOf(other.e)).toEqual(openaiChoice);
    expect(other.e.log.methods()).toEqual(made);
  });
});

describe("どの AI も使用率が高いとき", () => {
  const high = plansOf(92, 100);

  test("作る前に、表示名を先頭にして確かめ、許可されたら優先する AI で作る", async () => {
    const { e, spawn } = setup("auto", high);
    const asks: unknown[] = [];
    const got = await spawn({}, async (args) => {
      asks.push(Object.entries(args));
      expect(e.log.methods()).toEqual(["RequireSpawnable"]);
      return true;
    });
    // 別の PC には先頭の項目だけが渡るので、使用率は先頭に置かない
    expect(asks).toEqual([
      [
        ["title", "通知の文言を修正"],
        ["reason", "Claude の週の使用率が 92%、OpenAI は上限に達しています"],
        ["ai", "Claude"],
      ],
    ]);
    expect(got.note).toBe("自動で Claude を選びました（どの AI も使用率が高いため、確認のうえで作成）");
    expect(choiceOf(e)).toEqual(model.defaultChoice);
  });

  test("拒否されたら何も作らない", async () => {
    const { e, spawn } = setup("auto", high);
    const err = await caught(spawn({}, async () => false));
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe(
      "いまの状態ではできません: 利用者の許可が得られなかったので、エージェントを作っていません。ws_spawn をやり直さず、どうするかを利用者に聞いてください",
    );
    expect(e.log.methods()).toEqual(["RequireSpawnable"]);
  });

  test("答えを待つ間に中断されたら、許可されても何も作らない", async () => {
    const { e, spawn } = setup("auto", high);
    const ctrl = new AbortController();
    const reason = new Error("中断");
    const ask: Ask = async () => {
      ctrl.abort(reason);
      return true;
    };
    expect(await caught(spawn({}, ask, ctrl.signal))).toBe(reason);
    expect(e.log.methods()).toEqual(["RequireSpawnable"]);
  });

  test("答えを待つ間に優先する AI がオフになったら、何も作らない", async () => {
    const { e, spawn } = setup("auto", high);
    const ask: Ask = async () => {
      e.settings.ai = openaiOnly;
      return true;
    };
    expect(await caught(spawn({}, ask))).toBeInstanceOf(ConflictError);
    expect(e.log.methods()).toEqual(["RequireSpawnable"]);
  });

  test("使えない指定は、確かめる前に断る", async () => {
    const { e, spawn } = setup("auto", high);
    const efforts: model.Effort[] = ["low"];
    e.settings.ai = settings.newAISettings({ ...both, claude: { ...def.claude, model: model.newID("opus") } });
    e.models.set("claude", [new model.Model({ id: model.newID("opus"), name: "Opus", efforts })]);
    expect(await caught(spawn({ effort: "max" }, never))).toBeInstanceOf(ValidationError);
    expect(e.log.methods()).toEqual(["RequireSpawnable"]);
  });
});

describe("AI が決まっているとき", () => {
  const noUsage = () => Promise.reject(new Error("使用率を見るはずがない"));

  test("指定した AI で作り、使用率も見ず、知らせも残さない", async () => {
    const { e, created, spawn } = setup("auto");
    e.sessions.plans = noUsage;
    expect(await spawn({ ai: "openai", model: model.newID("new") }, never)).toEqual({
      agent: created,
      note: undefined,
    });
    expect(choiceOf(e)).toEqual(new model.Choice({ ai: "openai", model: model.newID("new"), effort: "low" }));
    expect(e.log.methods()).toEqual(made);
  });

  test("画面で AI を選んでいれば、その選択で作る", async () => {
    const opus = new model.Choice({ ai: "claude", model: model.newID("opus"), effort: "high" });
    const { e, spawn } = setup(opus);
    e.sessions.plans = noUsage;
    expect((await spawn({}, never)).note).toBeUndefined();
    expect(choiceOf(e)).toEqual(opus);
    expect(e.log.methods()).toEqual(made);
  });

  test("オフの AI か、一覧に無いモデルの指定は、リポを足す前に断る", async () => {
    const { e, spawn } = setup();
    e.models.set("openai", [new model.Model({ id: gpt, name: "GPT", efforts: [] })]);
    expect(await caught(spawn({ ai: "openai", model: model.newID("none") }))).toBeInstanceOf(ValidationError);
    e.settings.ai = def;
    expect(await caught(spawn({ ai: "openai" }))).toBeInstanceOf(ConflictError);
    expect(at(e.log.methods(), 0)).toBe("RequireSpawnable");
    expect(e.log.methods()).not.toContain("Add");
  });
});
