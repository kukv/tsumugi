// 試し。ID を変えたアプリだけを起動し、WebKit の書き込み先が分かれるか(A)と、隠れたボタンを見分けられるか(B)を見る。
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { createTempHome, isolatedEnv, removeTempHome } from "../temp-home";

if (process.env["GITHUB_ACTIONS"] !== "true") throw new Error("使い捨ての CI でだけ動かします");
const records = process.argv[2] ?? "";
const dist = path.join(import.meta.dir, "../dist");
const bin = path.join(dist, "bin");
mkdirSync(records, { recursive: true });
const began = Date.now();
function log(message: string): void {
  const line = `${((Date.now() - began) / 1000).toFixed(1)}s ${message}`;
  console.log(line);
  appendFileSync(path.join(records, "log.txt"), `${line}\n`);
}
function ax(...args: string[]): { ok: boolean; out: string; error: string } {
  const r = spawnSync(path.join(dist, "ax"), args, { encoding: "utf8", timeout: 30_000, maxBuffer: 1 << 26 });
  return { ok: r.status === 0, out: r.stdout.trim(), error: r.stderr.trim() };
}
async function until(what: string, ok: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`時間切れ: ${what}`);
    await Bun.sleep(100);
  }
}
// 本当のホームの ~/Library にある、tsumugi の名前のもの全部
function written(): string {
  const library = path.join(userInfo().homedir, "Library");
  const r = spawnSync("find", [library, "-iname", "*kukv*", "-prune"], { encoding: "utf8", timeout: 60_000 });
  return r.stdout.trim().replaceAll(library, "Library").split("\n").join(" ") || "なし";
}
let pid = "";
type Found = { text: string; value: string; enabled: boolean }[];
const read = (...at: string[]): Found => JSON.parse(ax("read", pid, ...at).out || "[]") as Found;
async function press(...at: string[]): Promise<void> {
  const end = Date.now() + 15_000;
  const seen: string[] = [];
  for (;;) {
    const r = ax("press", pid, ...at);
    if (r.ok) break;
    if (seen.at(-1) !== r.error) seen.push(r.error);
    if (Date.now() > end) throw new Error(`押せない ${at.join(" ")}: ${seen.join(" → ")}`);
    await Bun.sleep(100);
  }
  log(`押した ${at.join(" ")}${seen.length > 0 ? ` 待ったあいだ: ${seen.join(" → ")}` : ""}`);
}
async function fill(text: string, ...at: string[]): Promise<void> {
  await until(`使える: ${at.join(" ")}`, () => read(...at)[0]?.enabled === true);
  const r = ax("fill", pid, text, ...at);
  log(`入れる ${at.join(" ")}: ${r.ok ? "入った" : r.error} ${JSON.stringify(read(...at))}`);
  if (!r.ok) throw new Error(r.error);
}

log(
  `ID: ${execFileSync("plutil", ["-extract", "CFBundleIdentifier", "raw", path.join(dist, "macos/tsumugi.app/Contents/Info.plist")], { encoding: "utf8" }).trim()}`,
);
log(`起動の前: ${written()}`);
const home = createTempHome();
const env = { ...isolatedEnv(home), SHELL: "/bin/zsh", ELECTROBUN_CONSOLE: "1" };
writeFileSync(path.join(home, ".zshrc"), `export PATH='${bin}':"$PATH"\n`);
for (const name of ["claude", "ghq"]) {
  const found = execFileSync("/bin/zsh", ["-l", "-i", "-c", `printf 'FOUND:%s\\n' "$(command -v ${name})"`], {
    env,
    encoding: "utf8",
  });
  if (!found.includes(`FOUND:${path.join(bin, name)}\n`)) throw new Error(`偽の ${name} が使われません`);
}
let output = "";
let code: number | null | undefined;
const launcher = spawn(path.join(dist, "macos/tsumugi.app/Contents/MacOS/launcher"), {
  env,
  stdio: ["ignore", "pipe", "pipe"],
});
launcher.on("exit", (c) => (code = c));
for (const s of [launcher.stdout, launcher.stderr]) s.on("data", (b: Buffer) => (output += b.toString()));
try {
  await until(
    "窓",
    () => {
      pid = spawnSync("pgrep", ["-P", String(launcher.pid)], { encoding: "utf8" })
        .stdout.trim()
        .split("\n")[0];
      return pid !== "" && ax("windows", pid).out === '{"count":1}';
    },
    30_000,
  );
  await until("はじめに", () => read("heading", "はじめに").length > 0, 30_000);
  log(`窓が出たあと: ${written()}`);
  await press("button", `候補: ${path.join(home, "repos")}`);
  await fill(path.join(home, "workspaces"), "textbox", "ワークスペースの置き場所");
  await press("button", "開始");
  await press("button", "ワークスペースを作成");
  const ws = ["dialog", "新しいワークスペース"];
  await fill("work", ...ws, "textbox", "名前");
  await press(...ws, "button", "作成");
  await until("新しいタスク", () => read("button", "新しいタスク").length > 0);
  await until("設定", () => read("button", "設定").length > 0);
  log(`B 隠す前後の「設定」: ${ax("probe-covered", pid, "button", "設定", "button", "新しいタスク").out}`);
  log(`B 隠れた「設定」を名前で押す: ${ax("press", pid, "button", "設定").error}`);
  const task = ["dialog", "work に新しいタスク"];
  await fill("greet", ...task, "textbox", "タスク名");
  await fill("app", ...task, "textbox", "リポジトリ");
  await until("検索結果", () => read(...task, "list", "検索結果", "button", "").length > 0);
  for (const wait of [0, 1_000, 3_000]) {
    await Bun.sleep(wait);
    log(`位置(+${wait}ms):\n${ax("probe-frames", pid, ...task).out}`);
  }
  log(`押す前: ${ax("press", pid, ...task, "list", "検索結果", "button", "").error || "押せた"}`);
  log(`位置(送ったあと):\n${ax("probe-frames", pid, ...task).out}`);
  await press(...task, "list", "検索結果", "button", "");
  await press(...task, "button", "作成");
  await fill("こんにちは", "textbox", "あなたとして リード に送信");
  await press("button", "送信");
  await until("返事", () => read("article", "リード").some((a) => a.text.includes("受け取りました: こんにちは")));
  log(`返事: ${JSON.stringify(read("article", "リード"))}`);
  // メニューの中のボタンも、見分けられるか
  await press("button", "greet のメニュー");
  await until("メニュー", () => read("dialog", "greet").length > 0);
  writeFileSync(path.join(records, "menu.txt"), ax("dump", pid).out);
  await press("dialog", "greet", "button", "アーカイブ");
  await press("button", "アーカイブ済み 1");
  await press("button", "greet を戻す");
  await until("戻った", () => read("button", "greet のメニュー").length > 0);
  await press("menuitem", "tsumugi を終了");
  await until("終わる", () => code !== undefined, 20_000);
  log(`終了コード ${code}`);
} catch (e) {
  log(`止まった: ${e instanceof Error ? e.message : String(e)}`);
  writeFileSync(path.join(records, "failed.txt"), ax("dump", pid).out);
  process.exitCode = 1;
} finally {
  spawnSync("screencapture", ["-x", path.join(records, "last.png")]);
  spawnSync("pkill", ["-KILL", "-f", path.join(dist, "macos/tsumugi.app")]);
  spawnSync("pkill", ["-KILL", "-f", bin]);
  writeFileSync(path.join(records, "app-output.txt"), output);
  // 設定の書き出しは遅れることがある
  await Bun.sleep(5_000);
  log(`A 終わったあと: ${written()}`);
  removeTempHome(home);
}
