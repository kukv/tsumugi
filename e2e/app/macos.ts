// macOS のアプリの動かし方。prepare-macos.sh が用意したアプリを起動し、アクセシビリティの道具(ax.swift)で操作する。
// WebKit は、画面のデータだけはホームの環境変数によらず、本当のホームの Library に、アプリの ID で分けて書く。
// 手元でふだんのアプリのデータに触れないよう、手元では ID を変えたアプリしか起動しない。
import { expect } from "@playwright/test";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { isolatedEnv } from "../temp-home";
import type { Platform } from "./app";
import { describe, type Part, type Screen, squeeze } from "./screen";

// prepare-macos.sh と package.json が、先に作っておくもの
const dist = path.join(import.meta.dirname, "../dist");
const fakeCommands = path.join(dist, "bin");
const bundle = path.join(dist, "macos/tsumugi.app");
const ax = path.join(dist, "ax");
// CI は配るアプリをそのまま動かす。手元は prepare-macos.sh が ID を変えた写し
const appId = process.env["GITHUB_ACTIONS"] === "true" ? "dev.kukv.tsumugi" : "dev.kukv.tsumugi.e2e";
const library = path.join(userInfo().homedir, "Library");
const webkitData = path.join(library, "WebKit", appId);

// まっさらな環境では、最初の起動に 20 秒ほどかかる
const startTimeoutMs = 60_000;

const noPermission = `画面を操作する許可がありません。
システム設定 → プライバシーとセキュリティ → アクセシビリティ(macOS 27 からは「デバイスの制御とデータへのアクセス」) で、mise を流しているターミナルのアプリを許可してください。
許可したあと、ターミナルを開き直してから、もう一度流してください。`;

// 押したあとの失敗。もう一度押すと 2 回押したことになるので、やり直さない
class AfterPress extends Error {}

// 失敗したら、理由を message にして投げる
async function runAx(...args: string[]): Promise<string> {
  try {
    const { stdout } = await promisify(execFile)(ax, args, { timeout: 30_000, maxBuffer: 1 << 26 });
    return stdout;
  } catch (e) {
    const { stderr, code } = e as { stderr?: string; code?: unknown };
    const message = stderr?.trim() || String(e);
    throw code === 2 ? new AfterPress(message, { cause: e }) : new Error(message, { cause: e });
  }
}

// 失敗しなくなるまで待つ。時間切れなら、最後の理由で落とす
async function waitFor(what: string, run: () => Promise<unknown>, timeout?: number): Promise<void> {
  let final: AfterPress | undefined;
  const attempt = async () => {
    try {
      await run();
    } catch (e) {
      if (!(e instanceof AfterPress)) return e instanceof Error ? e.message : String(e);
      final = e;
    }
    return "";
  };
  await expect.poll(attempt, { message: what, timeout }).toBe("");
  if (final !== undefined) throw final;
}

function checkPrepared(): void {
  if (!existsSync(bundle) || !existsSync(ax)) {
    throw new Error(
      "動かすアプリがありません。先に e2e/app/prepare-macos.sh を流してください(mise run e2e なら自動で流れる)",
    );
  }
  const plist = path.join(bundle, "Contents/Info.plist");
  const id = execFileSync("plutil", ["-extract", "CFBundleIdentifier", "raw", plist], { encoding: "utf8" }).trim();
  if (id !== appId) throw new Error(`アプリの ID が ${appId} ではなく ${id} なので、起動しません`);
}

// アプリはログインシェルの環境変数を取り込む。同じシェルで探して偽物が出なければ、本物を起こすので止める
function fakeEnv(home: string): Record<string, string> {
  writeFileSync(path.join(home, ".zshrc"), `export PATH='${fakeCommands}':"$PATH"\n`);
  const env: Record<string, string> = { ...isolatedEnv(home), SHELL: "/bin/zsh", ELECTROBUN_CONSOLE: "1" };
  // あると、一時的なホームでなく利用者の .zshrc が読まれる
  delete env["ZDOTDIR"];
  for (const name of ["claude", "ghq"]) {
    const script = `printf 'FOUND:%s\\n' "$(command -v ${name})"`;
    const found = execFileSync("/bin/zsh", ["-l", "-i", "-c", script], { env, encoding: "utf8" });
    if (!found.includes(`FOUND:${path.join(fakeCommands, name)}\n`)) {
      throw new Error(`偽の ${name} が使われないので、起動しません: ${found}`);
    }
  }
  return env;
}

function screenOf(pid: string): Screen {
  const args = (at: Part[]) => at.flatMap(({ role, name }) => [role, name ?? ""]);
  type Found = { text: string; value: string }[];
  const find = async (at: Part[]) => JSON.parse(await runAx("read", pid, ...args(at))) as Found;
  const count = (at: Part[]) => find(at).then((found) => found.length);
  return {
    press: (...at) => waitFor(`${describe(at)} を押す`, () => runAx("press", pid, ...args(at))),
    fill: (text, ...at) => waitFor(`${describe(at)} に入れる`, () => runAx("fill", pid, text, ...args(at))),
    see: (...at) => expect.poll(() => count(at), { message: `${describe(at)} が見える` }).toBeGreaterThan(0),
    gone: (...at) => expect.poll(() => count(at), { message: `${describe(at)} が消える` }).toBe(0),
    read: async (...at) => {
      const isField = at.at(-1)?.role === "textbox";
      return (await find(at)).map(({ text, value }) => squeeze(isField ? value : text));
    },
  };
}

// 動かすアプリと偽のコマンドは e2e/dist/ にあり、アプリが起動したものは引数に home がある。ふだんのアプリには当たらない
function running(home: string): string[] {
  const ps = spawnSync("ps", ["-axww", "-o", "pid=,time=,command="], { encoding: "utf8" });
  if (ps.error) return [`プロセスを調べられません: ${ps.error.message}`];
  const marks = [`${bundle}/`, `${fakeCommands}/`, home];
  return ps.stdout.split("\n").filter((line) => marks.some((mark) => line.includes(mark)));
}

export const macos: Platform = {
  prepare: async (home) => {
    checkPrepared();
    if (!(JSON.parse(await runAx("trusted")) as { trusted: boolean }).trusted) throw new Error(noPermission);
    return { file: path.join(bundle, "Contents/MacOS/launcher"), env: fakeEnv(home) };
  },

  connect: async (launcher) => {
    // 窓を持つのは launcher が起こした bun
    let pid = "";
    const isReady = async () => {
      pid = spawnSync("pgrep", ["-P", String(launcher)], { encoding: "utf8" })
        .stdout.trim()
        .split("\n")[0];
      if (pid === "") throw new Error("アプリの本体がまだ起きていません");
      await runAx("settle", pid);
      // ここに無ければ、ふだんのアプリの場所に書いているかもしれないので、操作を始めない
      if (!existsSync(webkitData)) throw new Error(`画面のデータが ${webkitData} に書かれません`);
    };
    await waitFor("アプリの画面を操作できる", isReady, startTimeoutMs);
    return {
      screen: screenOf(pid),
      quit: async () => {
        await runAx("press", pid, "menuitem", "tsumugi を終了");
      },
      kill: async () => {
        process.kill(Number(pid), "SIGKILL");
      },
      record: async (dir) => {
        spawnSync("screencapture", ["-x", path.join(dir, "screen.png")], { timeout: 20_000 });
        writeFileSync(path.join(dir, "screen.txt"), await runAx("dump", pid));
      },
    };
  },

  places: (home) => ({
    data: path.join(home, "Library", "Application Support", "dev.kukv.tsumugi"),
    log: path.join(home, "Library", "Logs", "dev.kukv.tsumugi"),
  }),

  processes: (home) => running(home).join("\n"),

  killAll: (home) => {
    const left = running(home);
    for (const line of left) {
      try {
        process.kill(Number.parseInt(line, 10), "SIGKILL");
      } catch {
        // もう終わっている
      }
    }
    return left.join("\n");
  },

  clearPreferences: () => {
    for (const dir of ["WebKit", "Caches", "HTTPStorages"]) {
      rmSync(path.join(library, dir, appId), { recursive: true, force: true });
    }
    // ファイルを消すだけだと、覚えている値を OS が書き戻すので、先に値を消す。無ければ失敗するが、それでよい
    spawnSync("defaults", ["delete", appId]);
    rmSync(path.join(library, "Preferences", `${appId}.plist`), { force: true });
  },
};
