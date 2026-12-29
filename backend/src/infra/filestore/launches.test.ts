import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { newCommand } from "../../domain/launch/launch";
import * as repo from "../../domain/repo/repo";
import * as fspathtest from "../../fspathtest/fspathtest";
import { abs, open, setup, tempDir } from "./helpers.test";

setup();

const of = (name: string, command: string) => ({
  repo: repo.newPath(fspathtest.path(`/ghq/${name}`)),
  command: newCommand(command),
});

describe("LaunchesRepository", () => {
  test("許可を足し、開き直しても残る。同じ許可は重ねない", async () => {
    const dir = abs(tempDir());
    const store = open(dir);
    expect(await store.launches().list()).toEqual([]);
    const a = of("aurora", "mise run dev");
    const b = of("nimbus", "sh -c 'cd web && bun run dev'");
    await Promise.all([store.launches().add(a), store.launches().add(b), store.launches().add(a)]);
    expect(await open(dir).launches().list()).toEqual([a, b]);
  });

  test("壊れていれば、許可なしとはせずに投げる", async () => {
    const dir = abs(tempDir());
    writeFileSync(dir.join("launches.json").toString(), "{", { mode: 0o600 });
    const err = await open(dir)
      .launches()
      .list()
      .catch((e: unknown) => e);
    expect((err as Error).message).toStartWith("launches.json が壊れています: ");
  });
});
