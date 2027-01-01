import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DomainError } from "../../domain/errors";
import * as model from "../../domain/model/model";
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

test("クローズ済みを残す数は、初期値でなければ書き、読み直しても残る", async () => {
  const dir = tempDir();
  const save = (keepClosed: number) =>
    open(abs(dir))
      .settings()
      .save(new settings.Settings({ locations: undefined, keepClosed }));
  const text = () => readFileSync(path.join(dir, "state.json"), "utf8");
  await save(0);
  expect((await open(abs(dir)).settings().load()).keepClosed).toBe(0);
  await save(settings.defaultKeepClosed);
  expect(text()).not.toContain("keepClosed");
  expect((await open(abs(dir)).settings().load()).keepClosed).toBe(5);
});

describe("AI の設定", () => {
  const def = settings.defaultAISettings;
  const file = (dir: string) => path.join(dir, "state.json");
  const savedSettings = (dir: string) =>
    (JSON.parse(readFileSync(file(dir), "utf8")) as { settings: Record<string, unknown> }).settings;
  const choice = (ai: model.AI, id: string, effort: model.Effort) =>
    new model.Choice({ ai, model: model.parseID(id), effort });

  test("変えた設定を読み戻せる。初期値なら ai を書かない", async () => {
    const dir = tempDir();
    const ai = settings.newAISettings({
      claude: { ...def.claude, model: model.newID("sonnet"), effort: "low" },
      openai: { ...def.openai, enabled: true },
      lead: choice("claude", "opus", "high"),
      agent: choice("openai", "", ""),
      preferred: "openai",
      threshold: 50,
    });
    await open(abs(dir))
      .settings()
      .save(new settings.Settings({ locations: undefined, ai }));
    expect((await open(abs(dir)).settings().load()).ai).toEqual(ai);
    expect(savedSettings(dir)["ai"]).toEqual({
      claude: { enabled: true, model: "sonnet", effort: "low" },
      openai: { enabled: true, model: "", effort: "" },
      lead: { ai: "claude", model: "opus", effort: "high" },
      agent: { ai: "openai", model: "", effort: "" },
      preferred: "openai",
      threshold: 50,
    });
    await open(abs(dir))
      .settings()
      .save(new settings.Settings({ locations: undefined }));
    expect(Object.keys(savedSettings(dir))).toEqual(["repoRoots", "workspaceRoot"]);
  });

  test("自動は agentAuto だけを足して書き、agent は既定のままにする", async () => {
    const dir = tempDir();
    const ai = settings.newAISettings({ ...def, agent: "auto" });
    await open(abs(dir))
      .settings()
      .save(new settings.Settings({ locations: undefined, ai }));
    expect((await open(abs(dir)).settings().load()).ai).toEqual(ai);
    expect(savedSettings(dir)["ai"]).toMatchObject({
      agent: { ai: "claude", model: "", effort: "" },
      agentAuto: true,
    });
  });

  test("作業の種類の表は、変えた行だけを書く。オフの AI の表も残る", async () => {
    const dir = tempDir();
    const kinds = {
      ...settings.defaultKinds,
      design: { model: model.newID("gpt"), effort: "high" },
      review: { model: undefined, effort: "low" },
    } as const;
    const ai = settings.newAISettings({ ...def, openai: { ...def.openai, kinds } });
    await open(abs(dir))
      .settings()
      .save(new settings.Settings({ locations: undefined, ai }));
    expect((await open(abs(dir)).settings().load()).ai).toEqual(ai);
    expect(savedSettings(dir)["ai"]).toMatchObject({
      claude: { enabled: true, model: "", effort: "" },
      openai: {
        enabled: false,
        model: "",
        effort: "",
        kinds: { design: { model: "gpt", effort: "high" }, review: { model: "", effort: "low" } },
      },
    });
    expect(JSON.stringify(savedSettings(dir)["ai"]).match(/kinds/g)).toHaveLength(1);
  });

  test("無い項目は初期値と読む", async () => {
    for (const [row, want] of [
      ["{}", def],
      [`{"threshold":50}`, settings.newAISettings({ ...def, threshold: 50 })],
      [`{"openai":{"enabled":true}}`, settings.newAISettings({ ...def, openai: { ...def.openai, enabled: true } })],
    ] as const) {
      const dir = tempDir();
      writeFileSync(file(dir), `{"version":2,"settings":{"ai":${row}}}`, { mode: 0o600 });
      expect((await open(abs(dir)).settings().load()).ai).toEqual(want);
    }
  });
});
