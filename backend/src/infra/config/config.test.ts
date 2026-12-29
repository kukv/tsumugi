import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as config from "./config";

// テストの中で変えた環境変数を、元の値(無かったなら無い)に戻す。
const saved = new Map<string, string | undefined>();

function setenv(key: string, value: string): void {
  if (!saved.has(key)) saved.set(key, process.env[key]);
  process.env[key] = value;
}

afterEach(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
});

describe("TestDirsOnWindows", () => {
  test.skipIf(process.platform !== "win32")("DirsOnWindows", () => {
    const cfg = process.env["APPDATA"] ?? "";
    expect(cfg).not.toBe("");
    expect(config.appSupportDir().toString()).toBe(path.join(cfg, "dev.kukv.tsumugi-check"));

    const local = mkdtempSync(path.join(tmpdir(), "tsumugi-config-"));
    try {
      setenv("LOCALAPPDATA", local);
      expect(config.logDir().toString()).toBe(path.join(local, "dev.kukv.tsumugi-check", "logs"));
    } finally {
      rmSync(local, { recursive: true, force: true });
    }

    setenv("LOCALAPPDATA", "");
    expect(() => config.logDir()).toThrow("環境変数 LOCALAPPDATA が空なので、ログの置き場所が分かりません");
  });

  // %AppData% が空のときは、置き場所が分からないので投げる
  test.skipIf(process.platform !== "win32")("APPDATA が空なら投げる", () => {
    setenv("APPDATA", "");
    expect(() => config.appSupportDir()).toThrow("アプリの設定の置き場所が分かりません: %AppData% is not defined");
  });
});

describe("dirs (Windows 以外)", () => {
  test.skipIf(process.platform !== "linux")("Linux は ~/.local の下を返し、XDG の環境変数を見ない", () => {
    setenv("HOME", "/home/利用者 さん");
    setenv("XDG_DATA_HOME", "/elsewhere");
    setenv("XDG_STATE_HOME", "/elsewhere");
    expect(config.appSupportDir().toString()).toBe("/home/利用者 さん/.local/share/dev.kukv.tsumugi-check");
    expect(config.remoteDir()).toBe("/home/利用者 さん/.local/share/dev.kukv.tsumugi-check/remote");
    expect(config.logDir().toString()).toBe("/home/利用者 さん/.local/state/dev.kukv.tsumugi-check/logs");
    expect(config.toolCacheDir().toString()).toBe("/home/利用者 さん/.cache/dev.kukv.tsumugi-check/agent-tools");
  });

  test.skipIf(process.platform !== "darwin")("ホームの Library の下を返す", () => {
    setenv("HOME", "/Users/利用者 さん");
    expect(config.appSupportDir().toString()).toBe(
      "/Users/利用者 さん/Library/Application Support/dev.kukv.tsumugi-check",
    );
    expect(config.remoteDir()).toBe("/Users/利用者 さん/Library/Application Support/dev.kukv.tsumugi-check/remote");
    expect(config.logDir().toString()).toBe("/Users/利用者 さん/Library/Logs/dev.kukv.tsumugi-check");
    expect(config.toolCacheDir().toString()).toBe(
      "/Users/利用者 さん/Library/Caches/dev.kukv.tsumugi-check/agent-tools",
    );
  });

  test.skipIf(process.platform === "win32")("HOME が空なら投げる", () => {
    setenv("HOME", "");
    expect(() => config.appSupportDir()).toThrow("ホームディレクトリが分かりません: $HOME is not defined");
    expect(() => config.logDir()).toThrow("ホームディレクトリが分かりません: $HOME is not defined");
  });

  test.skipIf(process.platform === "win32")("HOME が相対パスなら ValidationError で投げる", () => {
    setenv("HOME", "relative");
    expect(() => config.appSupportDir()).toThrow('入力が正しくありません: 絶対パスを指定してください: "relative"');
  });
});
