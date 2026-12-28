// 試し。配る dmg から取り出したアプリを一時的なホームで起動し、アクセシビリティだけで操作して、返事が出るところまで進める。
// 使い捨ての CI でだけ動かす。使い方: bun macos-app-trial/trial.ts <dmg> <ax> <記録の置き場所>
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { createTempHome, isolatedEnv, removeTempHome } from "../temp-home";

if (process.env["GITHUB_ACTIONS"] !== "true") throw new Error("使い捨ての CI でだけ動かします");
const [dmg = "", ax = "", records = ""] = process.argv.slice(2);
const bin = path.join(import.meta.dir, "../dist/bin");
mkdirSync(records, { recursive: true });

const began = Date.now();
function log(message: string): void {
  const line = `${((Date.now() - began) / 1000).toFixed(1)}s ${message}`;
  console.log(line);
  appendFileSync(path.join(records, "log.txt"), `${line}\n`);
  const summary = process.env["GITHUB_STEP_SUMMARY"];
  if (summary !== undefined) appendFileSync(summary, `- ${line}\n`);
}

type Element = { role: string; subrole: string; name: string; value: string; enabled: boolean };
const methods = ["set", "replace", "type", "paste"] as const;
type Method = (typeof methods)[number];

function tool(...args: string[]): { ok: boolean; out: string; error: string } {
  const r = spawnSync(ax, args, { encoding: "utf8", timeout: 60_000, maxBuffer: 1 << 26 });
  return { ok: r.status === 0, out: r.stdout, error: r.stderr.trim() };
}

async function until(what: string, ok: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`時間切れ: ${what}`);
    await Bun.sleep(100);
  }
}

const passes = (what: string, ok: () => boolean, ms: number) =>
  until(what, ok, ms).then(
    () => true,
    () => false,
  );

function descendants(pid: number): number[] {
  const out = spawnSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).stdout;
  return out
    .split("\n")
    .filter((s) => s !== "")
    .flatMap((s) => [Number(s), ...descendants(Number(s))]);
}

class Screen {
  constructor(readonly pid: string) {}
  find(role: string, name: string, inside?: string): Element | undefined {
    const r = tool("find", this.pid, role, name, ...(inside === undefined ? [] : [inside]));
    return r.ok ? (JSON.parse(r.out) as Element) : undefined;
  }
  async see(role: string, name: string, ms?: number): Promise<void> {
    await until(`${role}「${name}」が見える`, () => this.find(role, name) !== undefined, ms);
    log(`見えた: ${role}「${name}」`);
  }
  async press(name: string, inside?: string): Promise<void> {
    await until(`ボタン「${name}」が押せる`, () => this.find("button", name, inside)?.enabled === true);
    const r = tool("press", this.pid, "button", name, ...(inside === undefined ? [] : [inside]));
    if (!r.ok) throw new Error(`「${name}」: ${r.error}`);
    log(`押した: 「${name}」`);
  }
  // 入れる方法を順に試し、画面が受け取った(accepted)最初の方法で進む
  async fill(role: string, name: string, text: string, accepted: () => boolean, enter = false): Promise<void> {
    await until(`欄「${name}」が使える`, () => this.find(role, name)?.enabled === true);
    for (const method of methods) {
      if (await this.tryFill(role, name, text, method, accepted, enter)) return;
    }
    throw new Error(`欄「${name}」に、どの方法でも入れられません`);
  }
  async tryFill(role: string, name: string, text: string, method: Method, accepted: () => boolean, enter = false) {
    const r = tool("fill", this.pid, role, name, method, text);
    const shown = r.ok && (await passes("欄に出る", () => this.find(role, name)?.value === text, 3_000));
    const active = () => tool("windows", this.pid).out.trim();
    if (enter) log(`Enter の前: ${active()} 欄=${JSON.stringify(this.find(role, name))}`);
    if (r.ok && enter) tool("return", this.pid);
    let ok = shown && (await passes("画面が受け取る", accepted, 3_000));
    // 入れ方と、Enter が届かないことの、どちらが原因かを分ける
    if (shown && !ok && enter) {
      tool("return", this.pid);
      ok = await passes("画面が受け取る", accepted, 3_000);
      log(`Enter をもう一度: 受け取った=${ok} ${active()}`);
    }
    log(`入力 ${method}「${name}」: 欄に出た=${shown} 画面が受け取った=${ok} ${r.error}`);
    return ok;
  }
  record(name: string): void {
    writeFileSync(path.join(records, `${name}.txt`), tool("dump", this.pid).out);
    spawnSync("screencapture", ["-x", path.join(records, `${name}.png`)], { timeout: 20_000 });
  }
}

function install(home: string): string {
  const mount = path.join(home, "mnt");
  execFileSync("hdiutil", ["attach", dmg, "-nobrowse", "-readonly", "-mountpoint", mount]);
  try {
    execFileSync("ditto", [path.join(mount, "tsumugi.app"), path.join(home, "tsumugi.app")]);
  } finally {
    execFileSync("hdiutil", ["detach", mount, "-force"]);
  }
  return path.join(home, "tsumugi.app/Contents/MacOS/launcher");
}

// アプリはログインシェルの PATH を取り込む。そこで偽物が見つからなければ、起動せずに止める
function fakeEnv(home: string): Record<string, string> {
  writeFileSync(path.join(home, ".zshrc"), `export PATH='${bin}':"$PATH"\n`);
  const env = { ...isolatedEnv(home), SHELL: "/bin/zsh", ELECTROBUN_CONSOLE: "1" };
  for (const name of ["claude", "ghq"]) {
    const script = `printf 'FOUND:%s\\n' "$(command -v ${name})"`;
    const found = execFileSync("/bin/zsh", ["-l", "-i", "-c", script], { env, encoding: "utf8" });
    if (!found.includes(`FOUND:${path.join(bin, name)}\n`)) throw new Error(`偽の ${name} が使われません: ${found}`);
  }
  return env;
}

// WebKit が HOME に従わずに書いた場所を記録する
function recordWebKitData(home: string): void {
  for (const base of new Set([userInfo().homedir, home])) {
    for (const dir of ["WebKit", "Caches", "HTTPStorages", "Preferences", "Application Support", "Logs"]) {
      const full = path.join(base, "Library", dir);
      if (!existsSync(full)) continue;
      const own = readdirSync(full).filter((n) => n.includes("tsumugi"));
      if (own.length > 0)
        log(`アプリのデータ: ${base === home ? "一時的なホーム" : "本当のホーム"} Library/${dir}: ${own.join(" ")}`);
    }
  }
}

async function scenario(screen: Screen, home: string): Promise<void> {
  const enabled = (name: string) => () => screen.find("button", name)?.enabled === true;
  await screen.see("AXHeading", "はじめに", 30_000);
  screen.record("1-はじめに");
  await screen.press(`候補: ${path.join(home, "repos")}`);
  await screen.fill("AXTextField", "ワークスペースの置き場所", path.join(home, "workspaces"), enabled("開始"), true);
  await screen.press("開始");
  await screen.press("ワークスペースを作成");
  await screen.fill("AXTextField", "名前", "work", enabled("作成"));
  await screen.press("作成");
  await screen.press("新しいタスク");
  await screen.fill("AXTextField", "タスク名", "greet", () => true);
  const hit = () => screen.find("button", "*", "検索結果") !== undefined;
  await screen.fill("AXTextField", "リポジトリ", "app", hit);
  screen.record("2-新しいタスク");
  await screen.press("*", "検索結果");
  await screen.press("作成");
  await screen.see("AXHeading", "greet");
  const composer = "あなたとして リード に送信";
  await screen.fill("AXTextArea", composer, "こんにちは", enabled("送信"));
  await screen.press("送信");
  await screen.see("AXStaticText", "~受け取りました: こんにちは");
  screen.record("3-返事");
  log("目標: 返事が画面に出た");

  // 比べるための記録。どれが駄目でも落とさない
  const sendable = enabled("送信");
  const value = () => screen.find("AXTextArea", composer)?.value;
  for (const method of methods) {
    tool("fill", screen.pid, "AXTextArea", composer, "delete", "");
    const cleared = await passes("空になる", () => value() === "" && !sendable(), 3_000);
    log(`選んで消すキー: 空になった=${cleared} ${JSON.stringify(value())}`);
    await screen.tryFill("AXTextArea", composer, `日本語 漢字 ${method}`, method, sendable);
  }
}

const trusted = tool("trusted");
log(`権限: ${trusted.out.trim()} ${trusted.error}`);
if (!trusted.ok || !(JSON.parse(trusted.out) as { trusted: boolean }).trusted) throw new Error("権限がありません");

const home = createTempHome();
let output = "";
let screen: Screen | undefined;
let launcher: ReturnType<typeof spawn> | undefined;
let done = false;
try {
  const app = install(home);
  const env = fakeEnv(home);
  log("アプリを起動する");
  launcher = spawn(app, { env, stdio: ["ignore", "pipe", "pipe"] });
  const pid = launcher.pid;
  if (pid === undefined) throw new Error("アプリを起動できません");
  let code: number | null | undefined;
  launcher.on("exit", (c, signal) => {
    code = c;
    output += `終わった: ${c} ${signal}\n`;
  });
  for (const s of [launcher.stdout, launcher.stderr]) s?.on("data", (b: Buffer) => (output += b.toString()));

  let owner: number | undefined;
  await until(
    "アプリの窓が見える",
    () => {
      if (code !== undefined) throw new Error("アプリが起動の途中で終わりました");
      owner = [pid, ...descendants(pid)].find((p) => {
        const r = tool("windows", String(p));
        return r.ok && (JSON.parse(r.out) as { count: number }).count > 0;
      });
      return owner !== undefined;
    },
    30_000,
  );
  log(`窓が見えた(窓を持つのは${owner === pid ? "launcher" : "その子"})`);
  screen = new Screen(String(owner));
  await scenario(screen, home);

  const quit = tool("press", screen.pid, "AXMenuItem", "tsumugi を終了");
  if (!quit.ok) throw new Error(`終了: ${quit.error}`);
  await until("アプリが終わる", () => code !== undefined, 20_000);
  log(`メニューから終わった: 終了コード ${code}`);
  if (code !== 0) throw new Error("終了コードが 0 ではありません");
  done = true;
} finally {
  if (!done) screen?.record("失敗");
  if (!done) log("途中で止まった");
  recordWebKitData(home);
  const left = spawnSync("pgrep", ["-fl", home], { encoding: "utf8" }).stdout;
  log(`残っていたプロセス: ${left.trim() || "なし"}`);
  spawnSync("pkill", ["-KILL", "-f", home]);
  writeFileSync(path.join(records, "app-output.txt"), output);
  if (!done) console.error(`アプリの出力:\n${output}`);
  removeTempHome(home);
}
log("全部通った");
