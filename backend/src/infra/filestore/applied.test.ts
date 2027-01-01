import { expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import * as agent from "../../domain/agent/agent";
import * as model from "../../domain/model/model";
import { abs, open, setup, tempDir } from "./helpers.test";

setup();

const record = (name: string): model.AppliedRecord => ({
  agent: agent.newID(),
  choice: new model.Choice({ ai: "claude", model: undefined, effort: "high" }),
  applied: { name, effort: "medium" },
});

test("記録を足して、新しい順に読み戻す。無ければ空", async () => {
  const dir = abs(tempDir());
  expect(await open(dir).applied().list()).toEqual([]);
  const [a, b] = [record("Opus 5.6"), record("Haiku 4.5")];
  await open(dir).applied().save(a);
  await open(dir).applied().save(b);
  expect(await open(dir).applied().list()).toEqual([b, a]);
});

test("OpenAI の記録も、AI ごと読み戻す", async () => {
  const dir = abs(tempDir());
  const r: model.AppliedRecord = {
    ...record("GPT"),
    choice: new model.Choice({ ai: "openai", model: undefined, effort: "" }),
  };
  await open(dir).applied().save(r);
  expect(await open(dir).applied().list()).toEqual([r]);
});

test("壊れたファイルは理由を添えて投げ、次の保存で書き直す", async () => {
  const dir = abs(tempDir());
  writeFileSync(dir.join("applied.json").toString(), "{", { mode: 0o600 });
  const repo = open(dir).applied();
  await expect(repo.list()).rejects.toThrow("applied.json が壊れています: ");
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const a = record("Opus 5.6");
    await repo.save(a);
    expect(await repo.list()).toEqual([a]);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
});
