import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as agent from "../../domain/agent/agent";
import { NotFoundError } from "../../domain/errors";
import * as usage from "../../domain/usage/usage";
import { abs, open, setup, tempDir } from "./helpers.test";

setup();

function contextFile(dir: string, id: agent.ID): string {
  return path.join(dir, "contexts", `${id.toString()}.json`);
}

describe("TestContextsRoundTrip", () => {
  test("保存しなければ ok が false", async () => {
    expect(await open(abs(tempDir())).contexts().last(agent.newID())).toEqual({ ok: false });
  });
  test("保存した値を開き直しても読める。エージェントごとに分かれる", async () => {
    const dir = abs(tempDir());
    const id = agent.newID();
    const other = agent.newID();
    const want = new usage.Context({ percent: 42.5, tokens: 85000, maxTokens: 200000 });
    const s = open(dir);
    await s.contexts().save(id, new usage.Context({ percent: 10, tokens: 1, maxTokens: 2 }));
    await s.contexts().save(id, want);
    expect(await open(dir).contexts().last(id)).toEqual({ ok: true, value: want });
    expect(await open(dir).contexts().last(other)).toEqual({ ok: false });
  });
  test("消したら ok が false。無くても投げない", async () => {
    const dir = abs(tempDir());
    const id = agent.newID();
    const s = open(dir);
    await s.contexts().save(id, new usage.Context({ percent: 1, tokens: 2, maxTokens: 3 }));
    await s.contexts().delete(id);
    await s.contexts().delete(id);
    expect(await open(dir).contexts().last(id)).toEqual({ ok: false });
  });
});

describe("TestContextsBrokenFile", () => {
  const broken = async (text: string): Promise<{ id: agent.ID; err: unknown }> => {
    const dir = tempDir();
    const id = agent.newID();
    mkdirSync(path.join(dir, "contexts"), { recursive: true });
    writeFileSync(contextFile(dir, id), text, { mode: 0o600 });
    const err = await open(abs(dir))
      .contexts()
      .last(id)
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    return { id, err };
  };
  test("JSON として読めない", async () => {
    const { id, err } = await broken("{");
    // 壊れたファイルは NotFoundError でないエラー
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NotFoundError);
    expect((err as Error).message).toStartWith(`コンテキストの使用率 ${id.toString()} が壊れています: `);
  });
  test("項目の型が違う", async () => {
    const { id, err } = await broken(`{"percent":"42","tokens":1,"maxTokens":2}`);
    expect(err).not.toBeInstanceOf(NotFoundError);
    expect((err as Error).message).toBe(
      `コンテキストの使用率 ${id.toString()} が壊れています: json: cannot unmarshal string into Go value contextRow.percent of type float64`,
    );
  });
  test("トークン数が整数でない", async () => {
    const { id, err } = await broken(`{"percent":42,"tokens":1.5,"maxTokens":2}`);
    expect((err as Error).message).toBe(
      `コンテキストの使用率 ${id.toString()} が壊れています: json: cannot unmarshal number into Go value contextRow.tokens of type int`,
    );
  });
});
