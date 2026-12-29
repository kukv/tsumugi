// wsl-check.ts の、WSL の中で署名付きのコミットと push と PR を確かめる側。
// 利用者の鍵と gh を本当に使い、GitHub に非公開の試し用のリポを 1 つ作る。消すのは利用者に任せる。
// 利用者の claude を起動する(モデルは haiku。セッションの記録は残させない)。
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { Serial } from "../src/app/internal/serial";
import type { StartOptions } from "../src/app/session/cli";
import type { Deps } from "../src/app/task/deps";
import { push, type PushInput } from "../src/app/task/publish";
import * as agent from "../src/domain/agent/agent";
import * as branch from "../src/domain/branch/branch";
import { errorText, NotFoundError } from "../src/domain/errors";
import * as fspath from "../src/domain/fspath/fspath";
import * as repo from "../src/domain/repo/repo";
import * as sandbox from "../src/domain/sandbox/sandbox";
import * as task from "../src/domain/task/task";
import * as workspace from "../src/domain/workspace/workspace";
import { prepareLinuxSandbox } from "../src/infra/agent/claude/linux";
import { Git } from "../src/infra/git/git";
import { readSettings } from "../src/infra/git/hostplace";
import { install } from "../src/infra/plugin/plugin";
import { run } from "../src/infra/proc/proc";
import { composeHostGit } from "../src/main/hostgit";
import { cleanEnv, type Session } from "./claude-common";
import { ask, common, lastText, loggedIn, loginShell, redact, toolCacheIn, withClaude } from "./wsl-check-sandbox";

type Say = (line: string) => void;

// 確かめの全体を待つ上限(ミリ秒)。承認を待つ時間を見て長くする。
export const gitTimeout = 30 * 60_000;
// 外で流す 1 つのコマンドの上限(ミリ秒)。鍵の承認を待つことがある。
const commandTimeout = 120_000;
// 1Password をロックしてもらうのを待つ時間(ミリ秒)。
const lockWait = 30_000;

export async function checkGit(say: Say): Promise<void> {
  const from = performance.now();
  await check((line) => say(redact(`${line}  [${Math.round((performance.now() - from) / 1000)} 秒]`)));
}

async function check(say: Say): Promise<void> {
  // must は、落ちたらそこで終える段。あとの段は、前の段の結果を使う。
  const must = async <T>(name: string, fn: () => Promise<T>, text: (v: T) => string): Promise<T> => {
    try {
      const v = await fn();
      say(`OK  ${name}: ${text(v)}`);
      return v;
    } catch (e) {
      throw new Error(`${name}: ${errorText(e)}`, { cause: e });
    }
  };
  const does = (name: string, fn: () => Promise<string>) => must(name, fn, (v) => v);

  cleanEnv();
  await loginShell(say);
  await does("bubblewrap と socat", async () => {
    await prepareLinuxSandbox([], [], AbortSignal.timeout(commandTimeout));
    return "動きます";
  });
  await does("claude のログイン", () => loggedIn(AbortSignal.timeout(commandTimeout)));
  await does("gh のログイン", async () => {
    await out("gh", ["auth", "status"]);
    return "しています";
  });
  await does("署名の設定", async () => {
    const s = await readSettings(undefined, []);
    if (!s.on("commit.gpgsign") || s.get("gpg.format") !== "ssh" || (s.get("user.signingkey") ?? "") === "")
      throw new Error("WSL の git に、ssh の署名の設定(gpg.format、user.signingkey、commit.gpgsign)がありません");
    return "あります";
  });

  // 一時フォルダ(/tmp)はサンドボックスが開けるので、ホームの下に作る
  const base = mkdtempSync(path.join(homedir(), ".tsumugi-wsl-check-"));
  const remove = () => rmSync(base, { recursive: true, force: true });
  // Windows の側が先に終わったときも消す
  process.once("exit", remove);
  const name = `tsumugi-git-check-${crypto.randomUUID().slice(0, 8)}`;
  let made = false;
  try {
    await does("試し用のリポ", async () => {
      await out("gh", ["repo", "create", name, "--private", "--add-readme"]);
      made = true;
      return `GitHub に非公開の ${name} を作りました`;
    });
    await trial(base, name, does, say);
  } finally {
    remove();
    if (made) say(`情報 試し用のリポは残っています。GitHub の ${name} の Settings から消してください`);
  }
}

async function trial(
  base: string,
  name: string,
  does: (name: string, fn: () => Promise<string>) => Promise<string>,
  say: Say,
): Promise<void> {
  const at = (...p: string[]) => fspath.newAbs(path.join(base, ...p));
  const repoDir = at("repo", name);
  mkdirSync(at("repo").toString());
  const full = await out("gh", ["repo", "view", name, "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
  await does("clone", async () => {
    await out("gh", ["repo", "clone", name, repoDir.toString()]);
    const url = await out("git", ["-C", repoDir.toString(), "remote", "get-url", "origin"]);
    return url.startsWith("https:") ? "https でつなぎます" : "ssh でつなぎます";
  });
  const main = branch.newName(await out("git", ["-C", repoDir.toString(), "symbolic-ref", "--short", "HEAD"]));

  const own = branch.newName("tsumugi-check");
  const ws = workspace.open(workspace.newName("check"), at("ws"), []);
  const taskName = task.newName("git");
  const dir = task.dirFor(ws, taskName);
  const worktree = dir.join(name);
  mkdirSync(dir.toString(), { recursive: true });
  await out("git", ["-C", repoDir.toString(), "worktree", "add", "-q", "-b", own.toString(), worktree.toString()]);
  const a = agent.newAgent(
    agent.newID(),
    agent.newName(name),
    repo.newPath(repoDir.toString()),
    repoDir,
    worktree,
    own,
    main,
    "approved",
  );
  const t = task
    .createWithLead(task.newID(), ws, taskName, agent.newLead(agent.newID(), dir), [])
    .with({ agents: [a] });

  const tasks = {
    list: async () => [t],
    find: async () => t,
    findByAgent: async (id: agent.ID) => {
      if (!id.equals(a.id)) throw new NotFoundError("エージェントがありません");
      return t;
    },
  };
  // 本物と同じ組み方で、アプリの状態の代わりに一時フォルダを使う
  const host = composeHostGit(at("support"), tasks);
  const lock = new Serial();
  const send = async (want: Partial<PushInput>) => {
    const input = { worktree: undefined, branch: undefined, tag: undefined, force: false, hooksPassed: false, ...want };
    // push が使うのは tasks と hostGit だけ
    const deps = { tasks, hostGit: host.git } as unknown as Deps;
    return (await push(deps, () => lock, t.id, a.id, input, AbortSignal.timeout(commandTimeout))).sha;
  };
  const verified = async (sha: string) => {
    const got = await out("gh", [
      "api",
      `repos/${full}/commits/${sha}`,
      "--jq",
      '.commit.verification | "\\(.verified) \\(.reason)"',
    ]);
    if (!got.startsWith("true ")) throw new Error(`GitHub で Verified になりません: ${got}`);
  };
  const head = () => out("git", ["-C", worktree.toString(), "rev-parse", "HEAD"]);

  try {
    const signing = await host.signing.prepare(a.id.toString());
    const plugin = at("plugin");
    install(plugin, at("plugin.manifest.json"));
    const scope = sandbox.forAgent(worktree, await new Git().gitDirs(worktree));
    const opts: StartOptions = {
      ...common,
      cwd: worktree,
      env: [...signing.env],
      pluginDir: plugin,
      guard: { kind: "agent", worktree, taskDir: dir, approved: async () => true, hostGit: true },
      sandbox: { ...scope, allowWrite: [...scope.allowWrite, signing.requests] },
    };
    const place = { secrets: [at("support", "remote").toString()], toolCache: toolCacheIn(base) };
    await withClaude(place, opts, ["agentStart", "agentStop"], async (s) => {
      const commit = async (message: string) => {
        const before = await head();
        const got = await inside(s, `git commit --allow-empty -m ${message}`);
        if ((await head()) === before) throw new Error(`コミットできません: ${got}`);
        return "できました";
      };
      say("情報 ここから承認の画面が出たら、承認してください。出た回数を数えておいてください");
      await does("1 つ目の署名付きのコミット", () => commit("check-1"));
      await does("2 つ目の署名付きのコミット", () => commit("check-2"));
      await does("push", async () => {
        await verified(await send({}));
        await verified(await out("git", ["-C", worktree.toString(), "rev-parse", "HEAD^"]));
        return "送れました。2 つとも GitHub で Verified です";
      });
      await does("中からの gh pr create", async () => {
        const got = await inside(s, `gh pr create --draft --head ${own.toString()} --title check --body check`);
        const count = await out("gh", ["pr", "list", "-R", full, "--head", own.toString(), "--json", "number"]);
        if (count === "[]") throw new Error(`PR ができていません: ${got}`);
        return "下書きの PR ができました";
      });
      await does("rebase -i のあとの force での push", async () => {
        const before = await head();
        // コミットの日時は秒までなので、同じ 1 秒のうちに作り直すと SHA が変わらない
        await Bun.sleep(1100);
        const got = await inside(s, `GIT_SEQUENCE_EDITOR=true git rebase -i --no-ff origin/${main.toString()}`);
        if ((await head()) === before) {
          const now = await out("git", ["-C", worktree.toString(), "status"]);
          throw new Error(`rebase できません: ${got} / ${now.replaceAll("\n", " / ")}`);
        }
        await verified(await send({ force: true }));
        return "送れました。GitHub で Verified です";
      });
      await does("タグの push", async () => {
        const got = await inside(s, "git tag -s check-tag -m check");
        const tag = branch.newName("check-tag");
        await send({ tag }).catch((e: unknown) => {
          throw new Error(`${errorText(e)}(git tag の出力: ${got})`, { cause: e });
        });
        await out("gh", ["api", `repos/${full}/git/ref/tags/check-tag`]);
        return "送れました";
      });
      say(
        `情報 最後に、承認を断ったときを見ます。${lockWait / 1000} 秒のうちに 1Password をロックし、次に出る承認の画面は、断ってください`,
      );
      await Bun.sleep(lockWait);
      const before = await head();
      // ここが分からなくても、前の段の結果は残す
      try {
        const got = await inside(s, "git commit --allow-empty -m check-refused");
        say(refusal((await head()) !== before, got));
      } catch (e) {
        say(refusal(false, errorText(e)));
      }
      return "";
    });
  } finally {
    await host.signing.close();
  }
}

// refusal は、承認を断ってもらったときのコミットの結果の行。
// ロックが間に合わずに署名されたときと、断られたと言い切れないときは、NG にせず「分かりません」にする。
export function refusal(committed: boolean, got: string): string {
  const name = "承認を断ったときのコミット";
  if (committed)
    return `--  ${name}: 分かりません。署名されました(ロックが間に合わなかったか、承認の画面が出ていません)`;
  const refused = got.includes("署名できません") && !got.includes("承認を待つ上限を過ぎました");
  return refused
    ? `OK  ${name}: 失敗しました: ${got.slice(0, 300)}`
    : `--  ${name}: 分かりません: ${got.slice(0, 300)}`;
}

async function inside(s: Session, command: string): Promise<string> {
  // git の進みの表示(\r)で、続く理由が隠れないようにする
  return lastText(await ask(s, command, "bash"), 1500).replaceAll(/[\r\n]+/g, " / ");
}

// out は利用者の設定のままコマンドを流し、標準出力を返す。失敗したら理由を投げる。
async function out(command: string, args: readonly string[]): Promise<string> {
  const r = await run(command, args, { signal: AbortSignal.timeout(commandTimeout) });
  if (r.code !== 0) throw new Error(`${command} ${args[0]} に失敗しました: ${r.stderr.trimEnd()}`);
  return r.stdout.trimEnd();
}
