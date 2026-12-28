// テストごとに、ビルドした Windows のアプリを一時的なホームで起動し、その WebView2 に Playwright をつなぐ。
// 先に mise run build を流しておく。アプリの中身は変えず、環境変数だけで利用者の環境から切り離す。
import { type Page, test as base } from "@playwright/test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTempHome, isolatedEnv, removeTempHome } from "../temp-home";

const here = path.dirname(fileURLToPath(import.meta.url));
// 配る zip のもと(.github/scripts/pack-windows.ps1 と同じもの)
const archive = path.join(here, "../../backend/artifacts/stable-win-x64-tsumugi.tar.zst");
const fakeCommands = path.join(here, "../dist/bin");

// WebView2 のデバッグのポート。管理者で動かすと環境変数が無視されるので、CI は同じ番号をポリシーでも指定する(ci.yml)
const port = 9333;
const endpoint = `http://127.0.0.1:${port}`;
const portClosed = `ポート ${port} が開く(管理者で動かすなら、ci.yml と同じポリシーが要る)`;
const startTimeoutMs = 30_000;
// アプリの片づけの上限(10 秒)より長くする
const stopTimeoutMs = 20_000;

const isOpen = () =>
  fetch(`${endpoint}/json/version`).then(
    (response) => response.ok,
    () => false,
  );

function powershell(command: string, env: NodeJS.ProcessEnv = {}): string {
  const args = ["-NoProfile", "-NonInteractive", "-Command", command];
  return spawnSync("powershell", args, { encoding: "utf8", windowsHide: true, env: { ...process.env, ...env } }).stdout;
}

function appEnv(home: string): Record<string, string> {
  const env = isolatedEnv(home);
  const inherited = Object.keys(env).filter((key) => key.toUpperCase() === "PATH");
  const paths = [fakeCommands, ...inherited.map((key) => env[key])].join(path.delimiter);
  for (const key of inherited) delete env[key];
  return {
    ...env,
    PATH: paths,
    APPDATA: path.join(home, "Roaming"),
    LOCALAPPDATA: path.join(home, "Local"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    ELECTROBUN_CONSOLE: "1",
  };
}

type App = {
  // Playwright をつなげるようになるまで待つ
  ready(): Promise<void>;
  // 窓を閉じて、アプリが片づけて終わるのを待ち、終了コードを返す。上限までに終わらなければ undefined
  close(): Promise<number | null | undefined>;
  output(): string;
};

function startApp(home: string): App {
  const dir = path.join(home, "app");
  mkdirSync(dir);
  // PATH の先に Git の tar が来ることがあり、それは zstd を読めない
  const tar = path.join(process.env["SystemRoot"] ?? "", "System32", "tar.exe");
  const extracted = spawnSync(tar, ["-xf", archive, "-C", dir], { encoding: "utf8", windowsHide: true });
  if (extracted.status !== 0) throw new Error(`アプリを展開できません: ${extracted.stderr}`);

  const env = appEnv(home);
  for (const key of ["APPDATA", "LOCALAPPDATA"]) mkdirSync(env[key]);
  const launcher = spawn(path.join(dir, "tsumugi", "bin", "launcher.exe"), {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [launcher.stdout, launcher.stderr]) {
    stream.setEncoding("utf8").on("data", (text: string) => {
      output += text;
    });
  }
  let running = true;
  const exited = new Promise<number | null>((resolve) => {
    launcher.on("error", (e) => {
      output += `${e.message}\n`;
      running = false;
      resolve(null);
    });
    launcher.on("exit", (code) => {
      running = false;
      resolve(code);
    });
  });

  return {
    ready: async () => {
      // 途中で終わったら、待たずに落とす
      const opened = base.expect.poll(() => !running || isOpen(), { timeout: startTimeoutMs, message: portClosed });
      await opened.toBe(true);
      if (!running) throw new Error("アプリが起動の途中で終わりました");
    },
    close: async () => {
      // 窓を持つのは launcher が起こした bun。/F を付けなければ、窓を閉じたのと同じ合図になる
      const bun = powershell(
        `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${launcher.pid} AND Name='bun.exe'").ProcessId`,
      ).trim();
      spawnSync("taskkill", ["/PID", bun], { windowsHide: true });
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), stopTimeoutMs);
      });
      const code = await Promise.race([exited, late]);
      clearTimeout(timer);
      return code;
    },
    output: () => output,
  };
}

// home のファイルを使って動いているプロセス(アプリ、WebView2、claude)を強制終了し、止めたものを返す。
// 起動に失敗して親だけが先に終わっていても残さないよう、親子でなくコマンドラインで探す
function killProcessesUsing(home: string): string {
  const command =
    'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:E2E_HOME) } | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)"; Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }';
  return powershell(command, { E2E_HOME: home });
}

export const test = base.extend<{ app: { page: Page; home: string } }>({
  app: async ({ playwright }, provide, testInfo) => {
    if (!existsSync(archive)) throw new Error(`${archive} がありません。先に mise run build を流してください`);
    if (await isOpen()) throw new Error(`ポート ${port} を、ほかのアプリが使っています`);

    const home = createTempHome();
    let app: App | undefined;
    let done = false;
    try {
      app = startApp(home);
      await app.ready();
      const browser = await playwright.chromium.connectOverCDP(endpoint);
      const context = browser.contexts()[0];
      const page = context.pages()[0] ?? (await context.waitForEvent("page"));
      await provide({ page, home });

      // つないだままアプリが終わらないよう、先に切る(アプリの窓は開いたまま)
      await browser.close();
      base.expect(await app.close(), "窓を閉じると、片づけて終わる").toBe(0);
      done = testInfo.status === testInfo.expectedStatus;
    } finally {
      const killed = killProcessesUsing(home);
      if (!done) console.error(`アプリの出力:\n${app?.output()}\n残っていて強制終了したプロセス:\n${killed}`);
      removeTempHome(home);
    }
  },
});

export { expect } from "@playwright/test";
