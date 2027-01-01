import { describe, expect, spyOn, test } from "bun:test";
import * as attachment from "../../domain/attachment/attachment";
import { ConflictError } from "../../domain/errors";
import * as model from "../../domain/model/model";
import * as settings from "../../domain/settings/settings";
import * as timeline from "../../domain/timeline/timeline";
import * as fspathtest from "../../fspathtest/fspathtest";
import { type Env, events, newEnv, send, turnEnd, waitFor, waitStatus } from "./helpers.test";

const choice = (id: string, effort: model.Effort) =>
  new model.Choice({ ai: "claude", model: model.parseID(id), effort });

async function choose(e: Env, c: model.Choice): Promise<void> {
  const t = await e.store.findByAgent(e.id);
  await e.store.update(t.id, (cur) => cur.choose(e.id, c));
}

// 今の選択での、実際の値。
async function applied(e: Env): Promise<model.Applied | undefined> {
  return e.m.appliedModel(e.id, (await e.store.findByAgent(e.id)).agent(e.id).choice);
}

// 1 ターンを終えて、手の空いたエージェントにする。
async function idleEnv(c: model.Choice = model.defaultChoice): Promise<Env> {
  const e = newEnv("s1");
  await choose(e, c);
  await send(e, "1 通目");
  e.cli.last().emit(turnEnd());
  await waitStatus(e, "idle");
  return e;
}

describe("モデルとエフォートの切り替え", () => {
  test("起動のときの指定に、そのエージェントで選んだものが入る", async () => {
    const e = await idleEnv(choice("opus", "high"));
    expect(e.cli.starts()[0]?.choice).toEqual(choice("opus", "high"));
    await send(e, "2 通目");
    expect(e.cli.last().choices()).toEqual([]);
  });

  test("これから作るエージェント用の選択は効かない", async () => {
    const e = await idleEnv(choice("opus", "high"));
    const t = await e.store.findByAgent(e.id);
    await e.store.update(t.id, (cur) => cur.chooseSpawn(choice("haiku", "")));
    await send(e, "2 通目");
    expect(e.cli.last().choices()).toEqual([]);
    expect(e.cli.starts().length).toBe(1);
  });

  test("手が空いていれば、次に渡す文の前に 1 回だけ切り替える", async () => {
    const e = await idleEnv();
    await choose(e, choice("opus", "high"));
    await send(e, "2 通目");
    await send(e, "3 通目");
    expect(e.cli.last().choices()).toEqual([choice("opus", "high")]);
    expect(e.cli.last().sent()).toEqual(["1 通目", "2 通目", "3 通目"]);
    expect(e.cli.starts().length).toBe(1);
  });

  test("作業中は変えず、手が空いてから渡す文で切り替える", async () => {
    const e = await idleEnv();
    await send(e, "2 通目");
    await choose(e, choice("opus", ""));
    await send(e, "作業中の文");
    expect(e.cli.last().choices()).toEqual([]);
    e.cli.last().emit(turnEnd());
    await waitStatus(e, "idle");
    await send(e, "3 通目");
    expect(e.cli.last().choices()).toEqual([choice("opus", "")]);
  });

  test("既定に戻すと、止めて同じセッションを起動し直し、文を届ける", async () => {
    const e = await idleEnv(choice("opus", "high"));
    const first = e.cli.last();
    await choose(e, choice("opus", ""));
    await send(e, "2 通目");
    expect(first.stops()).toBe(1);
    expect(first.sent()).toEqual(["1 通目"]);
    const [, second] = e.cli.starts();
    expect(second?.choice).toEqual(choice("opus", ""));
    expect(second?.resume?.toString()).toBe("s1");
    expect(e.cli.last().sent()).toEqual(["2 通目"]);
  });

  test("断られたら、送らず記録もしない。直せば届く", async () => {
    const e = await idleEnv();
    const boom = new Error("使えないモデルです");
    e.cli.last().failApplyChoice(boom);
    await choose(e, choice("old", ""));
    await expect(send(e, "2 通目")).rejects.toBe(boom);
    expect(e.cli.last().sent()).toEqual(["1 通目"]);
    expect((await events(e)).filter((ev) => ev.kind === "message").length).toBe(1);
    await choose(e, model.defaultChoice);
    await send(e, "2 通目");
    expect(e.cli.last().sent()).toEqual(["1 通目", "2 通目"]);
  });
});

describe("実際に使われるモデルとエフォート", () => {
  const opus: model.Applied = { name: "Opus 5.6", effort: "medium" };
  const haiku: model.Applied = { name: "Haiku 5.5", effort: "low" };

  test("動いていれば聞いて覚え、止めたあとも最後の値を返す", async () => {
    const e = await idleEnv();
    expect(await applied(e)).toBeUndefined();
    e.cli.last().setApplied(opus);
    expect(await applied(e)).toEqual(opus);
    await e.m.stop(e.id);
    expect(await applied(e)).toEqual(opus);
  });

  test("選び直すと、その選択で動くまでは前の選択の値を返さない", async () => {
    const e = await idleEnv();
    e.cli.last().setApplied(opus);
    await applied(e);
    await choose(e, choice("haiku", ""));
    expect(await applied(e)).toBeUndefined();
    e.cli.last().setApplied(haiku);
    await send(e, "2 通目");
    expect(await applied(e)).toEqual(haiku);
  });

  test("記録を読み書きできなくても、投げずに分からないことにする", async () => {
    const e = await idleEnv();
    e.cli.last().setApplied(opus);
    e.applied.fail(new Error("壊れています"));
    const logs = [spyOn(console, "warn"), spyOn(console, "error")].map((s) => s.mockImplementation(() => {}));
    try {
      expect(await applied(e)).toBeUndefined();
      for (const l of logs) expect(l).toHaveBeenCalledTimes(1);
    } finally {
      for (const l of logs) l.mockRestore();
    }
  });
});

test("プロセスが知らせた一覧を保存し、既定を先頭に置いて返す", async () => {
  const e = newEnv("s1");
  await send(e, "hello");
  const opus = new model.Model({ id: model.newID("opus"), name: "Opus", efforts: ["high"] });
  e.cli.last().emitModels([opus]);
  await waitFor(e, "models saved", async () => (await e.mods.last("claude")).length === 1);
  expect((await e.m.models("claude")).map((m) => m.name)).toEqual(["既定", "Opus"]);
});

test("添付は記録に残し、そのまま渡せる画像だけを文と一緒に送る", async () => {
  const e = newEnv("s1");
  const file = (name: string, inline: boolean) =>
    new attachment.Attachment({
      id: attachment.newID(),
      name: attachment.newName(name),
      path: fspathtest.abs(`/att/${name}`),
      size: 1,
      media: "image/png",
      inline,
    });
  const [small, big] = [file("small.png", true), file("big.png", false)];
  await e.m.send(e.id, "", [small, big]);
  const ev = (await events(e)).find((x) => x.kind === "message");
  expect(ev?.attachments).toEqual([small, big]);
  expect(e.cli.last().sent()).toEqual([ev === undefined ? "" : timeline.prompt(ev)]);
  expect(e.cli.last().sentImages()).toEqual([[small]]);
});

describe("AI のオフ", () => {
  const def = settings.defaultAISettings;
  const claudeOff = settings.newAISettings({
    ...def,
    claude: { ...def.claude, enabled: false },
    openai: { ...def.openai, enabled: true },
  });
  const off = "いまの状態ではできません: Claude はオフです。設定でオンにすると使えます";

  test("送信も、書き直しも、配達も、記録する前に断る。オンに戻せば続けられる", async () => {
    const e = await idleEnv();
    await e.m.stop(e.id);
    const before = await events(e);
    e.setAI(claudeOff);
    const ev: timeline.MessageEvent = { kind: "message", at: new Date(0), role: "user", from: "lead", text: "頼む" };
    for (const act of [
      () => send(e, "2 通目"),
      () => e.m.rewrite(e.id, { messageID: "m1", text: "直した文", review: true }),
      () => e.m.deliver(e.id, ev),
    ]) {
      const err = await act().catch((x: unknown) => x);
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as Error).message).toBe(off);
    }
    expect(await events(e)).toEqual(before);
    expect(e.cli.starts().length).toBe(1);
    e.setAI(def);
    await send(e, "2 通目");
    expect(e.cli.starts()[1]?.resume?.toString()).toBe("s1");
  });

  test("stopAI は、その AI で動いている会話だけを止める", async () => {
    const e = await idleEnv();
    await e.m.stopAI("openai");
    expect(e.m.status(e.id)).toBe("idle");
    await e.m.stopAI("claude");
    expect(e.m.status(e.id)).toBe("stopped");
  });

  test("使用率のために claude を起こさない", async () => {
    const e = newEnv("s1");
    const probe = spyOn(e.cli, "planUsage");
    e.setAI(claudeOff);
    expect(await e.m.planUsage()).toEqual(new Map());
    expect(probe).not.toHaveBeenCalled();
  });
});
