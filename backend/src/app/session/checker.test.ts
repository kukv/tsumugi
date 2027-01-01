import { describe, expect, spyOn, test } from "bun:test";
import { ConflictError } from "../../domain/errors";
import * as model from "../../domain/model/model";
import { Checker } from "./checker";
import type { Catalog } from "./cli";
import { codexProbeSpec, commands, probeSpec } from "./helpers.test";
import * as sessiontest from "./sessiontest/fake";

const sol = new model.Model({ id: model.newID("gpt-6.2-sol"), name: "GPT-6.2 Sol", efforts: [] });
const catalog: Catalog = { commands: commands("agent-rules"), models: [sol] };

// 呼ばれた順を calls に残す環境。get は Codex の catalog の答え。
function setup(get: (signal?: AbortSignal) => Promise<Catalog | undefined>, timeoutMs = 60_000) {
  const watch = new sessiontest.Watch();
  const openai = new sessiontest.Adapter(watch, "openai");
  const cmds = new sessiontest.CommandStore(watch);
  const mods = new sessiontest.ModelStore(watch);
  const calls: string[] = [];
  spyOn(openai, "catalog").mockImplementation((...args: unknown[]) => {
    calls.push("catalog");
    expect(args[0]).toBe(codexProbeSpec);
    return get(args[1] as AbortSignal);
  });
  const checker = new Checker({
    clis: { claude: new sessiontest.Adapter(watch), openai },
    probes: { claude: probeSpec, openai: codexProbeSpec },
    place: (ai) => calls.push(`place ${ai}`),
    commands: cmds,
    models: mods,
    timeoutMs,
  });
  return { checker, openai, cmds, mods, calls };
}

// 取り消されるまで答えない。
const silent = (signal?: AbortSignal) =>
  new Promise<never>((_, reject) => {
    const abort = () => reject(signal?.reason);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort);
  });

describe("Checker", () => {
  test("スキルを置いてから一覧を取り、その AI のものとして残す", async () => {
    const e = setup(async () => catalog);
    await e.checker.check("openai");
    expect(e.calls).toEqual(["place openai", "catalog"]);
    expect(e.cmds.saved("openai").map((c) => c.name)).toEqual(["agent-rules"]);
    expect(await e.mods.last("openai")).toEqual([sol]);
    expect(e.cmds.saved("claude")).toEqual([]);
  });

  test("CLI が使えなければ、何も置かずに、その理由を投げる", async () => {
    const e = setup(async () => catalog);
    const err = new ConflictError("Codex が古い");
    e.openai.failPrepare(err);
    await expect(e.checker.check("openai")).rejects.toBe(err);
    expect(e.calls).toEqual([]);
  });

  test("一覧だけが取れなければ、投げずに、前の一覧を残す", async () => {
    const e = setup(async () => undefined);
    await e.cmds.saveLast("openai", commands("old"));
    await e.checker.check("openai");
    expect(e.cmds.saved("openai").map((c) => c.name)).toEqual(["old"]);
  });

  test("上限の時間のうちに答えなければ、取り消して、そのことを伝える", async () => {
    const e = setup(silent, 20);
    const err = await e.checker.check("openai").catch((x: unknown) => x);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe(
      "いまの状態ではできません: Codex が 0.02 秒以内に応答しませんでした。もう一度試してください",
    );
  });

  test("呼び出し元の取り消しは、signal.reason のまま投げる", async () => {
    const ac = new AbortController();
    const got = setup(silent).checker.check("openai", ac.signal);
    const reason = new Error("取り消し");
    ac.abort(reason);
    await expect(got).rejects.toBe(reason);
  });
});
