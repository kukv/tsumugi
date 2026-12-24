import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as fspath from "../domain/fspath/fspath";
import { type Logging, startLog } from "./log";

// Go に無いテスト: Go は slog の出力先を変え、debug.SetCrashOutput で panic をファイルに残していた。
// TS は console をファイルと標準エラーに流し、捕まえ損ねた例外と rejection をログに残す。

let dir: string;
let logging: Logging | undefined;
let stderr: string[];

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tsumugi-log-"));
  stderr = [];
});

afterEach(() => {
  logging?.stop();
  logging = undefined;
  rmSync(dir, { recursive: true, force: true });
});

function start(): Logging {
  logging = startLog(fspath.newAbs(dir), { writeString: (s) => stderr.push(s) });
  return logging;
}

function file(): string {
  return readFileSync(path.join(dir, "tsumugi.log"), "utf8");
}

describe("startLog", () => {
  test("console の出力を、ファイルと標準エラーの両方に書く", () => {
    start();
    console.log("ふつうのログ");
    console.info("知らせ", { pid: 1 });
    console.warn("警告", { err: "壊れた" });
    console.error("エラー");
    const text = file();
    for (const want of ["INFO ふつうのログ", "INFO 知らせ { pid: 1 }", "WARN 警告 { err: '壊れた' }", "ERROR エラー"]) {
      expect(text).toContain(want);
      expect(stderr.join("")).toContain(want);
    }
  });

  test("始めたときに、起動したことと pid を残す", () => {
    start();
    expect(file()).toContain(`INFO 起動しました { pid: ${process.pid} }`);
  });

  test("捕まえ損ねた例外と rejection をログに残す", () => {
    start();
    process.emit("uncaughtException", new Error("落ちた"), "uncaughtException");
    process.emit("unhandledRejection", "断られた", Promise.resolve());
    const text = file();
    expect(text).toContain("ERROR 捕まえ損ねた例外です");
    expect(text).toContain("落ちた");
    expect(text).toContain("ERROR 捕まえ損ねた rejection です");
    expect(text).toContain("断られた");
  });

  // Electrobun は読み込んだときに自分の受け手(ログを書いてアプリを終える)を足すので、こちらの受け手をその前に置く
  test("受け手は、先に足された受け手より前に置く", () => {
    const electrobun = (): void => {};
    process.on("uncaughtException", electrobun);
    process.on("unhandledRejection", electrobun);
    try {
      start();
      expect(process.listeners("uncaughtException")[0]).not.toBe(electrobun);
      expect(process.listeners("unhandledRejection")[0]).not.toBe(electrobun);
      expect(process.listeners("uncaughtException")).toContain(electrobun);
    } finally {
      process.off("uncaughtException", electrobun);
      process.off("unhandledRejection", electrobun);
    }
  });

  test("標準エラーに書けなくても、ファイルには残し、console は投げない", () => {
    logging = startLog(fspath.newAbs(dir), {
      writeString: () => {
        throw new Error("閉じている");
      },
    });
    expect(() => console.error("それでも残す")).not.toThrow();
    expect(file()).toContain("ERROR それでも残す");
  });

  test("stop で console と受け手を元に戻す", () => {
    const before = { log: console.log, error: console.error };
    const listeners = process.listenerCount("uncaughtException");
    start().stop();
    logging = undefined;
    expect(console.log).toBe(before.log);
    expect(console.error).toBe(before.error);
    expect(process.listenerCount("uncaughtException")).toBe(listeners);
  });

  test("ファイルを開けなければ投げ、console は変えない", () => {
    // ログの置き場所にファイルがあるので、ディレクトリを作れない
    const blocked = path.join(dir, "blocked");
    writeFileSync(blocked, "");
    const before = console.error;
    expect(() => startLog(fspath.newAbs(blocked), { writeString: () => {} })).toThrow("ログのディレクトリを作れません");
    expect(console.error).toBe(before);
  });
});
