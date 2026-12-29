import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as fspath from "../../domain/fspath/fspath";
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
    expect(config.appSupportDir().toString()).toBe(path.join(cfg, "dev.kukv.tsumugi"));

    const local = mkdtempSync(path.join(tmpdir(), "tsumugi-config-"));
    try {
      setenv("LOCALAPPDATA", local);
      expect(config.logDir().toString()).toBe(path.join(local, "dev.kukv.tsumugi", "logs"));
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

describe("remoteDir", () => {
  test("状態の置き場所の直下の remote を返す", () => {
    const support = fspath.newAbs(path.join(tmpdir(), "support"));
    expect(config.remoteDir(support).toString()).toBe(path.join(tmpdir(), "support", "remote"));
  });
});

describe("dirs (Windows 以外)", () => {
  test.skipIf(process.platform === "win32")("ホームの Library の下を返す", () => {
    setenv("HOME", "/Users/利用者 さん");
    expect(config.appSupportDir().toString()).toBe("/Users/利用者 さん/Library/Application Support/dev.kukv.tsumugi");
    expect(config.logDir().toString()).toBe("/Users/利用者 さん/Library/Logs/dev.kukv.tsumugi");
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

describe("TSUMUGI_PROFILE", () => {
  const root = path.join(tmpdir(), "home");
  const at = (profile: string) => {
    setenv("HOME", root);
    setenv("APPDATA", root);
    setenv("LOCALAPPDATA", root);
    setenv("TSUMUGI_PROFILE", profile);
  };

  test("状態とログの置き場所を、ふだんのものと分ける", () => {
    at("dev");
    expect(path.basename(config.appSupportDir().toString())).toBe("dev.kukv.tsumugi.dev");
    expect(config.logDir().toString()).toContain("dev.kukv.tsumugi.dev");
  });

  test("使えない値は投げ、ふだんの置き場所に落とさない", () => {
    at("../x");
    expect(() => config.appSupportDir()).toThrow(
      "環境変数 TSUMUGI_PROFILE には、英小文字と数字とハイフンだけを使えます",
    );
  });
});
