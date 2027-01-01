import { describe, expect, test } from "bun:test";
import * as model from "../../domain/model/model";
import * as settings from "../../domain/settings/settings";
import * as timeline from "../../domain/timeline/timeline";
import * as usage from "../../domain/usage/usage";
import * as timelinetest from "../../timelinetest/timelinetest";
import { codexProbeSpec, type Env, lose, newEnv, now, probeSpec, send, waitFor } from "./helpers.test";

const def = settings.defaultAISettings;
const both = settings.newAISettings({ ...def, openai: { ...def.openai, enabled: true } });
const openai = new model.Choice({ ai: "openai", model: undefined, effort: "" });

// Codex を選んだエージェントの環境。
async function codexEnv(sid = ""): Promise<Env> {
  const e = newEnv(sid);
  e.setAI(both);
  const t = await e.store.findByAgent(e.id);
  await e.store.update(t.id, (cur) => cur.choose(e.id, openai));
  return e;
}

const plan = (percent: number) =>
  new usage.Plan({ windows: [new usage.Window({ minutes: 300, percent })], takenAt: now });

describe("AI ごとのアダプター", () => {
  test("Codex を選んだエージェントは Codex で起動し、設定の写しは作らない", async () => {
    const e = await codexEnv();
    await send(e, "直して");
    expect(e.codex.last().sent()).toEqual(["直して"]);
    expect(e.cli.starts()).toEqual([]);
    expect(e.roots.calls).toEqual([`spec ${e.id.toString()}`]);
  });

  test("会話の記録が消えていたら、Codex の名前で知らせて、Codex で始め直す", async () => {
    const e = await codexEnv("gone");
    await send(e, "直して");
    lose({ ...e, cli: e.codex });
    await waitFor(e, "起動し直し", () => e.codex.starts().length === 2);
    const texts = async () => timelinetest.open(await e.m.timeline(e.id)).map((it) => it.text);
    const want = "前の会話の記録が Codex から消えていたので、これまでのやり取りの要約を渡して、新しい会話で続けます。";
    expect(timeline.sessionRestarted("openai")).toBe(want);
    await waitFor(e, "知らせ", async () => (await texts()).includes(want));
    expect(e.cli.starts()).toEqual([]);
  });
});

describe("両方がオンのときの使用率", () => {
  test("AI ごとに問い合わせ、取れたものだけを返す", async () => {
    const e = await codexEnv();
    e.cli.setPlanUsage(plan(10));
    e.codex.setPlanUsage(plan(20));
    expect(await e.m.planUsage()).toEqual(
      new Map([
        ["claude", plan(10)],
        ["openai", plan(20)],
      ]),
    );
    expect(e.cli.planProbes()).toEqual([probeSpec]);
    expect(e.codex.planProbes()).toEqual([codexProbeSpec]);

    const other = await codexEnv();
    other.codex.setPlanUsage(plan(20));
    expect(await other.m.planUsage()).toEqual(new Map([["openai", plan(20)]]));
  });

  test("Codex がオフなら、Codex には問い合わせない", async () => {
    const e = newEnv("");
    e.cli.setPlanUsage(plan(10));
    expect(await e.m.planUsage()).toEqual(new Map([["claude", plan(10)]]));
    expect(e.codex.planProbes()).toEqual([]);
  });

  test("stopAll と killAll は、両方の問い合わせを取り消す", async () => {
    for (const end of ["stopAll", "killAll"] as const) {
      const e = await codexEnv();
      const releases = [e.cli.holdPlanUsage(), e.codex.holdPlanUsage()];
      const asking = e.m.planUsage();
      await waitFor(e, "問い合わせ", () => e.cli.planProbes().length + e.codex.planProbes().length === 2);
      const ending = e.m[end]();
      expect([e.cli, e.codex].map((c) => c.planProbeSignals()[0]?.aborted)).toEqual([true, true]);
      for (const r of releases) r();
      await ending;
      expect(await asking).toEqual(new Map());
    }
  });
});
