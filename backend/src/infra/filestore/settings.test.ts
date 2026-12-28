import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { DomainError } from "../../domain/errors";
import * as settings from "../../domain/settings/settings";
import * as fspathtest from "../../fspathtest/fspathtest";
import { abs, jsonPaths, open, setup, tempDir } from "./helpers.test";

setup();

describe("TestSettingsLocationsRoundTrip", () => {
  test("SettingsLocationsRoundTrip", async () => {
    const dir = abs(tempDir());

    let got = await open(dir).settings().load();
    expect(got.ready()).toBe(false);

    const l = settings.newLocations([fspathtest.abs("/src"), fspathtest.abs("/ghq")], fspathtest.abs("/w"));
    const want = new settings.Settings({ locations: l });
    await open(dir).settings().save(want);
    got = await open(dir).settings().load();
    expect(got).toEqual(want);
  });
});

describe("TestSettingsLoad", () => {
  const load = (row: string) => {
    const dir = abs(tempDir());
    const body = `{"version":2,"settings":${jsonPaths(row)}}`;
    writeFileSync(dir.join("state.json").toString(), body, { mode: 0o600 });
    return open(dir).settings().load();
  };

  test("置き場所が片方だけなら未設定", async () => {
    for (const row of [`{"repoRoots":[],"workspaceRoot":"/w"}`, `{"repoRoots":["/src"],"workspaceRoot":""}`]) {
      const got = await load(row);
      expect(got.ready()).toBe(false);
    }
  });
  test("相対パスは壊れた保存データ", async () => {
    for (const row of [`{"repoRoots":["src"],"workspaceRoot":"/w"}`, `{"repoRoots":["/src"],"workspaceRoot":"w"}`]) {
      const err = await load(row).then(
        () => undefined,
        (e: unknown) => e,
      );
      // ドメインエラーでないエラー
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(DomainError);
      expect((err as Error).message).toStartWith("state.json の設定が壊れています: ");
    }
  });
});

describe("TestSettingsIgnoresLegacyTerminalCommand", () => {
  test("SettingsIgnoresLegacyTerminalCommand", async () => {
    // 前の版が書いた terminalCommand が残っていても、読めて置き場所が保たれ、保存し直せる
    const dir = abs(tempDir());
    const body = `{"version":2,"settings":${jsonPaths(`{"terminalCommand":"open -a Terminal {script}","repoRoots":["/src"],"workspaceRoot":"/w"}`)}}`;
    writeFileSync(dir.join("state.json").toString(), body, { mode: 0o600 });
    const repo = open(dir).settings();

    const got = await repo.load();
    expect(got.locations?.repoRoots).toEqual([fspathtest.abs("/src")]);
    expect(got.locations?.workspaceRoot).toEqual(fspathtest.abs("/w"));
    await repo.save(got);
  });
});
