/* oxlint-disable -- 試しだけの JS なので型のルールを掛けない */
// 試し。マージしない。ビルドした Windows のアプリを起動し、WebView2 に Playwright をつないで画面の文字を 1 つ読む。
// 使い方: node trial/webview2.mjs <展開したアプリのフォルダ>
import { chromium } from "@playwright/test";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const app = path.resolve(process.argv[2]);
const launcher = path.join(app, "bin", "launcher.exe");
const policy = String.raw`HKLM\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments`;
const portArg = (port) => `--remote-debugging-port=${port}`;

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8", windowsHide: true });
  return `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ?? ""}`.trim();
}

function setPolicy(name, port) {
  console.log(run("reg", ["add", policy, "/v", name, "/t", "REG_SZ", "/d", portArg(port), "/f"]));
}

// ポートが開くまで待ち、/json/version の中身を返す。開かなければ undefined
async function waitPort(port, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      return await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    } catch {
      await sleep(200);
    }
  }
  return undefined;
}

// アプリのフォルダから動いているものと、WebView2 のプロセスを出す
function processes() {
  const query = `Get-CimInstance Win32_Process | Where-Object { $_.Name -in 'launcher.exe','bun.exe','msedgewebview2.exe' } | ForEach-Object { "$($_.ProcessId) <- $($_.ParentProcessId) $($_.CommandLine)" }`;
  return run("powershell", ["-NoProfile", "-Command", query]);
}

function files(dir) {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => !/EBWebView/.test(f));
}

// name の条件で起動し、つないで見出しを読む。読めたら true
async function attempt({ name, port, env = {}, before, after, viaRunas = false }) {
  console.log(`\n===== ${name}(ポート ${port})`);
  const home = realpathSync.native(mkdtempSync(path.join(tmpdir(), "tsumugi-trial-")));
  const dirs = { USERPROFILE: home, APPDATA: path.join(home, "Roaming"), LOCALAPPDATA: path.join(home, "Local") };
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
  before?.();
  const started = Date.now();
  const [cmd, args] = viaRunas ? ["runas", ["/trustlevel:0x20000", launcher]] : [launcher, []];
  let out = "";
  const child = spawn(cmd, args, {
    env: { ...process.env, ...dirs, ELECTROBUN_CONSOLE: "1", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const s of [child.stdout, child.stderr]) s.setEncoding("utf8").on("data", (d) => (out += d));
  child.on("error", (e) => (out += `${e}\n`));
  child.on("exit", (code) => (out += `(終了コード ${code})\n`));

  let ok = false;
  try {
    const version = await waitPort(port, 30_000);
    if (version === undefined) throw new Error("30 秒待ってもポートが開かない");
    console.log(`ポートが開いた: ${Date.now() - started} ms`, version.Browser);
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const page = browser.contexts()[0].pages()[0] ?? (await browser.contexts()[0].waitForEvent("page"));
    const heading = page.getByRole("heading", { name: "はじめに" });
    await heading.waitFor({ timeout: 30_000 });
    console.log(`読めた: 「${await heading.textContent()}」 ${page.url()} ${Date.now() - started} ms`);
    ok = true;
    await browser.close();
  } catch (e) {
    console.log(`だめ: ${e}`);
    console.log(processes());
    console.log(`--- アプリの出力\n${out}`);
  }
  console.log(`--- 一時フォルダに書かれたもの\n${files(home).join("\n")}`);
  if (viaRunas) {
    for (const image of ["launcher.exe", "msedgewebview2.exe"]) run("taskkill", ["/IM", image, "/T", "/F"]);
  } else {
    run("taskkill", ["/PID", String(child.pid), "/T", "/F"]);
  }
  after?.();
  try {
    rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch (e) {
    console.log(`一時フォルダを消せない: ${e}`);
  }
  console.log(`結果: ${ok ? "OK" : "NG"} ${name}`);
  return ok;
}

const byPolicy = (value, port) => ({
  name: `HKLM のポリシー(値の名前 ${value})`,
  port,
  before: () => setPolicy(value, port),
  after: () => console.log(run("reg", ["delete", policy, "/f"])),
});

const byEnv = (port) => ({ WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: portArg(port) });
const results = {};
results.env = await attempt({ name: "環境変数だけ(対照)", port: 9301, env: byEnv(9301) });
results.bun = await attempt(byPolicy("bun.exe", 9302));
results.launcher = await attempt(byPolicy("launcher.exe", 9303));
results.any = await attempt(byPolicy("*", 9304));
if (!results.bun && !results.any) {
  results.runas = await attempt({ name: "runas /trustlevel と環境変数", port: 9305, env: byEnv(9305), viaRunas: true });
}
console.log("\nまとめ", results);
process.exit(results.bun || results.any || results.runas ? 0 : 1);
