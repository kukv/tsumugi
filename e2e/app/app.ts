// テストごとに、ビルドした本物のアプリを一時的なホームで起動し、終わったら片づける。
// アプリの中身は変えず、環境変数だけで利用者の環境から切り離す。偽物は claude と ghq のコマンド(fakes/)だけ。
import { test as base, type TestInfo } from "@playwright/test";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createTempHome, removeTempHome } from "../temp-home";
import { macos } from "./macos";
import type { Screen } from "./screen";
import { windows } from "./windows";

// アプリの片づけの上限(10 秒)より長くする
const stopTimeoutMs = 20_000;
// 起動がこれより遅ければ、この間隔で、何が動いているかも出す
const slowStartMs = 5_000;
const late = "終わらない";

// 動いているアプリの窓につないだもの
export type Connection = {
  screen: Screen;
  // 利用者が終わらせるのと同じ合図を送る。終わるのは待たない
  quit(): Promise<void>;
  // アプリの本体(launcher が起こした bun)だけを強制終了する。claude などは止めない
  kill(): Promise<void>;
  // 失敗を調べるための記録(画面の写真と、見えている要素)を dir に残す
  record(dir: string): Promise<void>;
};

// OS で違うところ
export type Platform = {
  // 動かしてよいかを確かめ、起動するものと環境変数を返す。1 つのテストの中の起動し直しでも呼ぶ
  prepare(home: string): Promise<{ file: string; env: Record<string, string> }>;
  // home で起動したアプリ(pid)の窓を操作できるようになるまで待つ
  connect(pid: number): Promise<Connection>;
  // アプリが状態とログを置く、その OS の決まった場所
  places(home: string): { data: string; log: string };
  // テストのアプリと、それが起こしたものの一覧。使った CPU の時間も入れる
  processes(home: string): string;
  // テストのアプリと、それが起こしたものを強制終了し、止めたものを返す
  killAll(home: string): string;
  // 一時的なホームの外に残る、画面の好みを消す
  clearPreferences(): void;
};

const platform: Platform = process.platform === "win32" ? windows : macos;

class App {
  readonly home: string;
  readonly places: { data: string; log: string };
  #connection: Connection | undefined;
  #launcher: ChildProcess | undefined;
  #exited: Promise<number | null> = Promise.resolve(null);
  output = "";

  constructor(home: string) {
    this.home = home;
    this.places = platform.places(home);
  }

  // 起動し直すとつなぎ直すので、使うたびに今の窓へ渡す
  readonly screen: Screen = {
    press: (...at) => this.#connected().screen.press(...at),
    fill: (text, ...at) => this.#connected().screen.fill(text, ...at),
    see: (...at) => this.#connected().screen.see(...at),
    gone: (...at) => this.#connected().screen.gone(...at),
    read: (...at) => this.#connected().screen.read(...at),
  };

  #connected(): Connection {
    if (this.#connection === undefined) throw new Error("アプリが動いていません");
    return this.#connection;
  }

  async start(): Promise<void> {
    const { file, env } = await platform.prepare(this.home);
    const started = Date.now();
    const log = (what: string) => console.log(`起動から ${((Date.now() - started) / 1000).toFixed(1)} 秒: ${what}`);
    // 記録のあいだに CPU の時間が増えていれば遅いだけ、ほとんど増えていなければ止まっている
    const logProcesses = () => log(`まだ画面を操作できない\n${platform.processes(this.home)}`);
    const launcher = spawn(file, { env, stdio: ["ignore", "pipe", "pipe"] });
    this.#launcher = launcher;
    for (const stream of [launcher.stdout, launcher.stderr]) {
      stream.setEncoding("utf8").on("data", (text: string) => {
        this.output += text;
      });
    }
    this.#exited = new Promise((resolve, reject) => {
      launcher.on("error", reject);
      launcher.on("exit", resolve);
    });
    // 途中で終わったら、待たずに落とす
    const early = this.#exited.then((code) => {
      throw new Error(`アプリが起動の途中で終わりました(終了コード ${code})`);
    });
    const connecting = platform.connect(launcher.pid ?? 0);
    // 負けたほうがあとで投げても、処理されない reject にしない
    for (const p of [early, connecting]) p.catch(() => {});
    const slow = setInterval(logProcesses, slowStartMs);
    try {
      this.#connection = await Promise.race([connecting, early]);
      log("画面を操作できる");
    } catch (e) {
      logProcesses();
      throw e;
    } finally {
      clearInterval(slow);
    }
  }

  async stop(): Promise<void> {
    await this.#connected().quit();
    this.#connection = undefined;
    base.expect(await this.#exitCode(), "終わらせると、片づけて終了コード 0 で終わる").toBe(0);
  }

  // 片づけをさせずに落とす。開き直すには start を呼ぶ
  async crash(): Promise<void> {
    await this.#connected().kill();
    this.#connection = undefined;
    this.#launcher?.kill("SIGKILL");
    base.expect(await this.#exitCode(), "強制終了すると、終わる").not.toBe(late);
  }

  // 起動したアプリが終わるまで待ち、終了コードを返す。終わらなければ late
  async #exitCode(): Promise<number | null | typeof late> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<typeof late>((resolve) => {
      timer = setTimeout(() => resolve(late), stopTimeoutMs);
    });
    const code = await Promise.race([this.#exited, timeout]);
    clearTimeout(timer);
    return code;
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  async record(testInfo: TestInfo): Promise<void> {
    mkdirSync(testInfo.outputDir, { recursive: true });
    writeFileSync(testInfo.outputPath("app-output.txt"), this.output);
    // 記録に失敗しても、元の失敗を隠さない
    await this.#connection?.record(testInfo.outputDir).catch((e) => console.error("画面を記録できません", e));
  }
}

export const test = base.extend<{ app: App }>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright は、使う fixture を引数の分割代入から読む
  app: async ({}, provide, testInfo) => {
    const app = new App(createTempHome());
    let done = false;
    try {
      platform.clearPreferences();
      await app.start();
      await provide(app);
      // 失敗したテストでは、画面を記録するために開いたままにする
      if (testInfo.status === testInfo.expectedStatus) {
        await app.stop();
        done = true;
      }
    } finally {
      if (!done) await app.record(testInfo);
      const killed = platform.killAll(app.home);
      if (!done) console.error(`アプリの出力:\n${app.output}\n残っていて強制終了したプロセス:\n${killed}`);
      platform.clearPreferences();
      removeTempHome(app.home);
    }
  },
});

export { expect } from "@playwright/test";
