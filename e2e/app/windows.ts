// Windows のアプリの動かし方。配る zip と同じ中身を起動し、WebView2 に Playwright をつなぐ。先に mise run build を流しておく。
import { chromium, expect, type Locator, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isolatedEnv } from "../temp-home";
import type { Platform } from "./app";
import { type Part, type Screen, squeeze } from "./screen";

// 配る zip のもと(.github/scripts/pack-windows.ps1 と同じもの)
const archive = path.join(import.meta.dirname, "../../backend/artifacts/stable-win-x64-tsumugi.tar.zst");
const fakeCommands = path.join(import.meta.dirname, "../dist/bin");

// WebView2 のデバッグのポート。管理者で動かすと環境変数が無視されるので、CI は同じ番号をポリシーでも指定する(ci.yml)
const port = 9333;
const endpoint = `http://127.0.0.1:${port}`;
// まっさらな環境では、最初の起動だけがとても遅いことがある
const startTimeoutMs = 60_000;

const isOpen = () =>
  fetch(`${endpoint}/json/version`).then(
    (response) => response.ok,
    () => false,
  );

function powershell(command: string, env: NodeJS.ProcessEnv = {}): string {
  const args = ["-NoProfile", "-NonInteractive", "-Command", command];
  return spawnSync("powershell", args, { encoding: "utf8", windowsHide: true, env: { ...process.env, ...env } }).stdout;
}

// home で動かしているプロセスと、使った CPU の時間。2 度の記録で増えていれば遅いだけ、ほとんど増えていなければ止まっている
function processes(home: string): string {
  const command =
    'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:E2E_HOME) } | ForEach-Object { $type = if ($_.CommandLine -match "--type=(\\S+)") { $Matches[1] }; "$($_.ProcessId) $($_.Name) $type CPU $(($_.UserModeTime + $_.KernelModeTime) / 1e7) 秒" }';
  return powershell(`[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${command}`, { E2E_HOME: home });
}

// ポートが開くまで待ち、かかった時間を出す。遅ければ、途中と時間切れのときのプロセスも出す
async function waitForPort(home: string): Promise<void> {
  const started = Date.now();
  const log = (what: string) => console.log(`起動から ${((Date.now() - started) / 1000).toFixed(1)} 秒: ${what}`);
  const logProcesses = () => log(`ポート ${port} が開いていない\n${processes(home)}`);
  const slow = setTimeout(logProcesses, startTimeoutMs / 2);
  const message = `ポート ${port} が開く(管理者で動かすなら、ci.yml と同じポリシーが要る)`;
  try {
    await expect.poll(isOpen, { timeout: startTimeoutMs, message }).toBe(true);
    log(`ポート ${port} が開いた`);
  } catch (e) {
    logProcesses();
    throw e;
  } finally {
    clearTimeout(slow);
  }
}

// 起動し直したときは、前の WebView2 が少しのあいだ残る。空かなければ、何が残っているかを出す
async function waitForPortClosed(home: string): Promise<void> {
  const started = Date.now();
  try {
    await expect.poll(isOpen, { message: `ポート ${port} が空く(ほかのアプリが使っていない)` }).toBe(false);
    console.log(`ポート ${port} が空くまで ${((Date.now() - started) / 1000).toFixed(1)} 秒`);
  } catch (e) {
    console.log(`ポート ${port} が空かない\n${processes(home)}`);
    throw e;
  }
}

// 画面の読み込みが expect の既定の 15 秒より遅いことがあるので、ここで長めに待つ。
// 出なくても投げない。投げると Connection が返らず、画面の写真と要素の一覧が残らない(シナリオの最初の確認が落とす)
async function waitForScreen(page: Page, connected: number): Promise<void> {
  const log = (what: string) => console.log(`つないでから ${((Date.now() - connected) / 1000).toFixed(1)} 秒: ${what}`);
  try {
    // main は初回の設定の画面とふだんの画面にあり、読み込み中とエラーの表示には無い
    await expect(page.getByRole("main")).toBeVisible({ timeout: startTimeoutMs });
    log("画面が出た");
  } catch (e) {
    log(`画面が出ない: ${e instanceof Error ? e.message : String(e)}`);
  }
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

function extract(dir: string): void {
  if (!existsSync(archive)) throw new Error(`${archive} がありません。先に mise run build を流してください`);
  mkdirSync(dir);
  // PATH の先に Git の tar が来ることがあり、それは zstd を読めない
  const tar = path.join(process.env["SystemRoot"] ?? "", "System32", "tar.exe");
  const extracted = spawnSync(tar, ["-xf", archive, "-C", dir], { encoding: "utf8", windowsHide: true });
  if (extracted.status !== 0) throw new Error(`アプリを展開できません: ${extracted.stderr}`);
}

function screenOf(page: Page): Screen {
  const locate = (at: Part[]) =>
    at.reduce<Page | Locator>((root, { role, name }) => root.getByRole(role, { name, exact: true }), page) as Locator;
  return {
    press: (...at) => locate(at).click(),
    fill: async (text, ...at) => {
      await locate(at).fill(text);
      await locate(at).blur();
    },
    see: (...at) => expect(locate(at).first()).toBeVisible(),
    gone: (...at) => expect(locate(at)).toHaveCount(0),
    read: async (...at) => {
      const texts = await locate(at).evaluateAll((elements) =>
        elements.map((e) =>
          e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement ? e.value : (e as HTMLElement).innerText,
        ),
      );
      return texts.map(squeeze);
    },
  };
}

export const windows: Platform = {
  prepare: async (home) => {
    await waitForPortClosed(home);
    const dir = path.join(home, "app");
    if (!existsSync(dir)) extract(dir);
    const env = appEnv(home);
    for (const key of ["APPDATA", "LOCALAPPDATA"]) mkdirSync(env[key], { recursive: true });
    return { file: path.join(dir, "tsumugi", "bin", "launcher.exe"), env };
  },

  connect: async (pid, home) => {
    await waitForPort(home);
    const browser = await chromium.connectOverCDP(endpoint);
    const connected = Date.now();
    const context = browser.contexts()[0];
    const page = context.pages()[0] ?? (await context.waitForEvent("page"));
    await waitForScreen(page, connected);
    const taskkill = async (...options: string[]) => {
      // つないだままアプリが終わらないよう、先に切る(アプリの窓は開いたまま)
      await browser.close();
      // 窓を持つのは launcher が起こした bun
      const query = `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid} AND Name='bun.exe'").ProcessId`;
      spawnSync("taskkill", [...options, "/PID", powershell(query).trim()], { windowsHide: true });
    };
    return {
      screen: screenOf(page),
      // /F を付けなければ、窓を閉じたのと同じ合図になる
      quit: () => taskkill(),
      kill: () => taskkill("/F"),
      record: async (dir) => {
        await page.screenshot({ path: path.join(dir, "screen.png") });
        writeFileSync(path.join(dir, "screen.txt"), await page.locator("body").ariaSnapshot());
      },
    };
  },

  // 起動に失敗して親だけが先に終わっていても残さないよう、親子でなく、コマンドラインに home があるかで探す
  killAll: (home) => {
    const command =
      'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:E2E_HOME) } | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)"; Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }';
    return powershell(command, { E2E_HOME: home });
  },

  // 一時的なホームの中にあるので、ホームと一緒に消える
  clearPreferences: () => {},
};
