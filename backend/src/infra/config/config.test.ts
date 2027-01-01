import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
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
    expect(config.appSupportDir().toString()).toBe(path.join(cfg, "dev.kukv.tsumugi"));

    const local = mkdtempSync(path.join(tmpdir(), "tsumugi-config-"));
    try {
      setenv("LOCALAPPDATA", local);
      expect(config.logDir().toString()).toBe(path.join(local, "dev.kukv.tsumugi", "logs"));
      expect(config.remoteDir().dir.toString()).toBe(path.join(local, "dev.kukv.tsumugi", "remote"));
      expect(config.remoteDir().unavailable).toBeUndefined();
    } finally {
      rmSync(local, { recursive: true, force: true });
    }

    setenv("LOCALAPPDATA", "");
    expect(() => config.logDir()).toThrow("環境変数 LOCALAPPDATA が空なので、ログの置き場所が分かりません");
  });

  // 前に置いた鍵が残っていることがありうるので、守りは既定の場所に掛けたままにする
  test.skipIf(process.platform !== "win32").each(["", "relative\\local"])(
    "LOCALAPPDATA が使えない(%p)なら、ホームの下の既定の場所と理由を返す",
    (local) => {
      setenv("LOCALAPPDATA", local);
      const got = config.remoteDir();
      expect(got.dir.toString()).toBe(path.join(homedir(), "AppData", "Local", "dev.kukv.tsumugi", "remote"));
      expect(got.unavailable).toBe(
        "この PC の鍵の置き場所が分からないので、リモート接続を使えません。環境変数 LOCALAPPDATA を確かめて、tsumugi を開き直してください",
      );
      expect(got.others.map(String)).toEqual([
        path.join(homedir(), "AppData", "Local", "dev.kukv.tsumugi.dev", "remote"),
      ]);
    },
  );

  // %AppData% が空のときは、置き場所が分からないので投げる
  test.skipIf(process.platform !== "win32")("APPDATA が空なら投げる", () => {
    setenv("APPDATA", "");
    expect(() => config.appSupportDir()).toThrow("アプリの設定の置き場所が分かりません: %AppData% is not defined");
  });
});

describe("dirs (Windows 以外)", () => {
  test.skipIf(process.platform === "win32")("ホームの Library の下を返す", () => {
    setenv("HOME", "/Users/利用者 さん");
    expect(config.appSupportDir().toString()).toBe("/Users/利用者 さん/Library/Application Support/dev.kukv.tsumugi");
    expect(config.logDir().toString()).toBe("/Users/利用者 さん/Library/Logs/dev.kukv.tsumugi");
    expect(config.remoteDir().dir.toString()).toBe(path.join(config.appSupportDir().toString(), "remote"));
    expect(config.remoteDir().unavailable).toBeUndefined();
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
    expect(config.remoteDir().dir.toString()).toContain("dev.kukv.tsumugi.dev");
  });

  test("鍵の置き場所は、ログの置き場所と同じでも中でもなく、ログも鍵の置き場所の中でない", () => {
    at("");
    const keys = config.remoteDir().dir.toString() + path.sep;
    const log = config.logDir().toString() + path.sep;
    expect(keys.startsWith(log)).toBe(false);
    expect(log.startsWith(keys)).toBe(false);
  });

  test.each([
    ["", ["dev.kukv.tsumugi.dev"]],
    ["dev", ["dev.kukv.tsumugi"]],
    ["foo", ["dev.kukv.tsumugi", "dev.kukv.tsumugi.dev"]],
  ])(
    "印が %p なら、ふだんと開発モードのうち自分でない鍵の置き場所を others で返し、フォルダは作らない",
    (profile, names) => {
      const home = mkdtempSync(path.join(tmpdir(), "tsumugi-config-"));
      try {
        setenv("HOME", home);
        setenv("APPDATA", home);
        setenv("LOCALAPPDATA", home);
        setenv("TSUMUGI_PROFILE", profile);
        const keys = (name: string) =>
          process.platform === "win32"
            ? path.join(home, name, "remote")
            : path.join(home, "Library", "Application Support", name, "remote");
        const got = config.remoteDir();
        expect(got.others.map(String)).toEqual(names.map(keys));
        expect(got.others.map(String)).not.toContain(got.dir.toString());
        expect(readdirSync(home)).toEqual([]);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  test("使えない値は投げ、ふだんの置き場所に落とさない", () => {
    at("../x");
    expect(() => config.appSupportDir()).toThrow(
      "環境変数 TSUMUGI_PROFILE には、英小文字と数字とハイフンだけを使えます",
    );
    expect(() => config.remoteDir()).toThrow("環境変数 TSUMUGI_PROFILE には、英小文字と数字とハイフンだけを使えます");
  });
});
