// ログを、標準エラーに加えてファイル(infra/logfile)にも出す(Go の main.go の startLog に当たる)。
// Finder や Dock から開いた .app の標準エラーはどこにも残らないため。
// Go の slog の代わりに console を差し替える。Go の debug.SetCrashOutput の代わりに、捕まえ損ねた例外と rejection をログに残す
// (捕まえ損ねた例外では、Go の panic と同じくアプリは終わる。終えるのは Electrobun の受け手)。
import { formatWithOptions } from "node:util";
import { errorText } from "../app/internal/errors";
import type * as fspath from "../domain/fspath/fspath";
import * as logfile from "../infra/logfile/logfile";

// Writer は 1 行ずつ書く先。
export type Writer = { writeString(s: string): void };

// Logging は始めたログ。stop で console と受け手を元に戻し、ファイルを閉じる(テストのため。アプリは終わるまで閉じない)。
export type Logging = { stop(): void };

const methods = ["debug", "log", "info", "warn", "error"] as const;
type Method = (typeof methods)[number];

const levels: Readonly<Record<Method, string>> = {
  debug: "DEBUG",
  log: "INFO",
  info: "INFO",
  warn: "WARN",
  error: "ERROR",
};

const stderrWriter: Writer = { writeString: (s) => process.stderr.write(s) };

// startLog は dir の tsumugi.log を開き、console の出力をファイルと stderr の両方へ流す。開けなければ投げ、何も変えない。
export function startLog(dir: fspath.Abs, stderr: Writer = stderrWriter): Logging {
  const f = logfile.open(dir);
  // 標準エラーに書けなくてもファイルには残るよう、ファイルを先にする。どちらが投げても console は投げない
  const write = (line: string): void => {
    for (const w of [f, stderr]) {
      try {
        w.writeString(line);
      } catch {
        // 書けない先は捨てる(ログのためにアプリを止めない)
      }
    }
  };
  const saved = methods.map((m) => [m, console[m]] as const);
  for (const m of methods) {
    console[m] = (...args: unknown[]) => {
      write(`${new Date().toISOString()} ${levels[m]} ${formatWithOptions({ colors: false, breakLength: Infinity }, ...args)}\n`);
    };
  }
  // Electrobun は読み込んだときに自分の受け手を足している(proc/native.ts)。捕まえ損ねた例外ではそれがログを書いてアプリを終え、
  // rejection ではログを書くだけで動き続ける。どちらも console に書くので、その行もファイルに残る(rejection は自分の行と 2 行になる)。
  // 終える前に積まれた呼び出しを残せるよう、こちらの受け手を前に置く
  const onException = (e: unknown): void => console.error("捕まえ損ねた例外です", { err: stack(e) });
  const onRejection = (e: unknown): void => console.error("捕まえ損ねた rejection です", { err: stack(e) });
  process.prependListener("uncaughtException", onException);
  process.prependListener("unhandledRejection", onRejection);
  console.info("起動しました", { pid: process.pid });
  return {
    stop: () => {
      process.off("uncaughtException", onException);
      process.off("unhandledRejection", onRejection);
      for (const [m, fn] of saved) console[m] = fn;
      f.close();
    },
  };
}

// stack は原因を追えるよう、Error なら積まれた呼び出しまで含めた文にする。
function stack(e: unknown): string {
  return e instanceof Error && e.stack !== undefined ? e.stack : errorText(e);
}
