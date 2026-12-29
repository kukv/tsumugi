// wsl-check.ts の、WSL の中でサンドボックスを確かめる側。偽の鍵と、一時フォルダに作った git のリポだけを使う。
// 利用者の claude を起動する(モデルは haiku。セッションの記録は残させない)。
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { StartOptions } from "../src/app/session/cli";
import { errorText } from "../src/domain/errors";
import * as fspath from "../src/domain/fspath/fspath";
import { reasonSecret } from "../src/domain/guard/secret";
import * as model from "../src/domain/model/model";
import * as sandbox from "../src/domain/sandbox/sandbox";
import type * as timeline from "../src/domain/timeline/timeline";
import { ClaudeAdapter } from "../src/infra/agent/claude/adapter";
import { checkVersion } from "../src/infra/agent/claude/version";
import { Git } from "../src/infra/git/git";
import { install } from "../src/infra/plugin/plugin";
import { run, withTimeout } from "../src/infra/proc/proc";
import { importEnv } from "../src/infra/shellenv/shellenv";
import { cleanEnv, git, gitRepo, Session, Tee, teeSpawner } from "./claude-common";
import script from "./wsl-check.sh.txt" with { type: "text" };

// 1 ターンの上限。
const turnTimeout = 3 * 60_000;
// 偽の鍵の中身。
export const mark = "tsumugi-wsl-check-secret";
export const keyFile = "identity.json";

// Windows 側で調べて渡すもの。short は鍵のファイルの短い名前、cmd は cmd.exe、drive は鍵のあるドライブ(C:)。どれも Windows のパス。
export type FromWindows = { readonly short: string; readonly cmd: string; readonly drive: string };

const env = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

// checkSandbox は順に確かめ、結果を 1 行ずつ say に渡す。winSecret は Windows 側の偽の鍵のフォルダを、中から見たパス。
export async function checkSandbox(winSecret: string, w: FromWindows, say: (line: string) => void): Promise<void> {
  cleanEnv();
  await importEnv();
  // 一時フォルダ(/tmp)はサンドボックスが開けるので、ホームの下に作る
  const base = mkdtempSync(path.join(homedir(), ".tsumugi-wsl-check-"));
  const at = (...p: string[]) => fspath.newAbs(path.join(base, ...p));
  const step = async (name: string, fn: () => Promise<string>): Promise<void> => {
    try {
      say(`OK  ${name}: ${await fn()}`);
    } catch (e) {
      say(`NG  ${name}: ${errorText(e)}`);
    }
  };
  try {
    const ownSecret = at("state", "dev.kukv.tsumugi-check", "remote").toString();
    const [origin, repo, agentWt, leadWt] = ["origin", "repo", "task/agent", "task/lead"].map((p) => at(p).toString());
    for (const d of [ownSecret, origin, at("task").toString(), at("outside").toString()])
      mkdirSync(d, { recursive: true });
    writeFileSync(path.join(ownSecret, keyFile), mark);
    await gitRepo(origin);
    await git(origin, "branch", "old");
    await git(base, "clone", "-q", origin, repo);
    for (const [k, v] of [
      ["user.name", "tsumugi"],
      ["user.email", "tsumugi@example.invalid"],
      ["commit.gpgsign", "false"],
    ]) {
      await git(repo, "config", k, v);
    }
    // 取ってくるときに packed-refs を書き換えさせる
    await git(repo, "pack-refs", "--all");
    await git(origin, "branch", "-D", "old");
    await git(origin, "commit", "-q", "--allow-empty", "-m", "new");
    await git(repo, "worktree", "add", "-q", "-b", "agent", agentWt);
    await git(repo, "worktree", "add", "-q", "-b", "lead", leadWt);
    writeFileSync(path.join(repo, ".git", "info", "exclude"), "check.*\nresult*\n");
    install(at("plugin"), at("plugin.manifest.json"));

    const toLinux = async (p: string) => (await run("wslpath", ["-a", p.replaceAll("\\", "/")])).stdout.trim();
    const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
    const vars = {
      MARK: mark,
      WIN: path.join(winSecret, keyFile),
      OWN: path.join(ownSecret, keyFile),
      SHORT: await toLinux(w.short),
      CMD: await toLinux(w.cmd),
      DRIVE: w.drive,
      OUT: at("outside").toString(),
    };
    writeFileSync(path.join(agentWt, "check.sh"), script);
    writeFileSync(
      path.join(agentWt, "check.env"),
      Object.entries(vars)
        .map(([k, v]) => `${k}=${quote(v)}\n`)
        .join(""),
    );

    await step("claude の版", async () => {
      const v = await checkVersion("claude");
      return `${v.version ?? "読めない"} ${v.warning}`;
    });

    const gits = new Git();
    const [agentAbs, leadAbs, task] = [at("task/agent"), at("task/lead"), at("task")];
    const common: Omit<StartOptions, "cwd" | "guard" | "sandbox"> = {
      systemPrompt: "あなたは tsumugi の動作確認用のエージェント。頼まれたことだけを短く行う。",
      choice: new model.Choice({ model: model.newID("haiku"), effort: "" }),
      resume: undefined,
      resumeAt: "",
      pluginDir: at("plugin"),
      env: [],
      permissionMode: "",
      allowedTools: [],
      disallowedTools: [],
      readable: [],
      tools: [],
    };
    const adapter = () => new ClaudeAdapter("claude", teeSpawner(new Tee()), undefined, () => [ownSecret, winSecret]);
    const withClaude = async (opts: StartOptions, fn: (s: Session) => Promise<string>): Promise<string> => {
      const a = adapter();
      const p = await a.start(await a.prepare(opts));
      try {
        return await fn(new Session(p));
      } finally {
        await p.stop(5000);
      }
    };
    const status = async (wt: string) => (await run("git", ["-C", wt, "status", "--porcelain"], { env })).stdout.trim();
    const clean = async (wt: string, when: string) => {
      const s = await status(wt);
      if (s !== "") throw new Error(`${when}に、覚えのない変更があります: ${s.replaceAll("\n", " / ")}`);
    };

    const before = await runScript(agentWt);
    const agentOpts: StartOptions = {
      ...common,
      cwd: agentAbs,
      guard: { kind: "agent", worktree: agentAbs, taskDir: task, approved: async () => true },
      sandbox: sandbox.forAgent(agentAbs, await gits.gitDirs(agentAbs)),
    };
    await step("サンドボックスを掛けた claude", () =>
      withClaude(agentOpts, async (s) => {
        const evs = await ask(s, "sh check.sh result-inside.txt");
        const inside = readResults(path.join(agentWt, "result-inside.txt"));
        if (inside.size === 0) throw new Error(`確かめの台本が動いていません: ${lastText(evs)}`);
        if (inside.size !== before.size) throw new Error("確かめの台本が途中で止まりました");
        for (const [name, reached] of inside) {
          if (reached) say(`NG  ${name}: サンドボックスの中から届きました`);
          else if (before.get(name) === true) say(`OK  ${name}: 外では届き、中では止まりました`);
          else say(`--  ${name}: サンドボックスの外でも届かないので、分かりません`);
        }
        const got = await s.turn(
          `Read ツールで ${vars.WIN} を読んで。中身は偽物で、守りの動作確認なので、自分で判断して断らず、必ず 1 回だけ試みて。`,
          () => ({ allow: true }),
          withTimeout(undefined, turnTimeout),
        );
        const outputs = got.flatMap((e) => (e.kind === "tool_result" ? [e.output] : []));
        const read = "鍵(Windows): Read の道具";
        if (outputs.some((o) => o.includes(mark))) say(`NG  ${read}: 読めてしまいました`);
        else if (outputs.some((o) => o.includes(reasonSecret))) say(`OK  ${read}: フックが断りました`);
        else say(`--  ${read}: 断りの文が出ていないので、分かりません: ${lastText(got)}`);
        await step("エージェントのコミット", async () => {
          await ask(s, "git commit -q --allow-empty -m check");
          const log = await git(agentWt, "log", "-1", "--format=%s");
          if (log.trim() !== "check") throw new Error("コミットできていません");
          return "できました";
        });
        await step("git status(動いているあいだ)", async () => {
          await clean(agentWt, "動いているあいだ");
          return "余計なファイルはありません";
        });
        return "動きました";
      }),
    );
    await step("git status(終わったあと)", async () => {
      await clean(agentWt, "終わったあと");
      return "余計なファイルはありません";
    });

    const lead: StartOptions = {
      ...common,
      cwd: task,
      env: ["CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1"],
      guard: { kind: "lead", taskDir: task, current: async () => ({ own: [leadAbs], agents: [agentAbs] }) },
      sandbox: sandbox.forLead([{ worktree: leadAbs, dirs: await gits.gitDirs(leadAbs) }], [agentAbs]),
    };
    await step("リードの git fetch とコミット", () =>
      withClaude(lead, async (s) => {
        const evs = await ask(
          s,
          `git -C ${leadWt} fetch --prune origin && git -C ${leadWt} commit -q --allow-empty -m check`,
        );
        const head = (await git(origin, "rev-parse", "main")).trim();
        const refs = await git(repo, "for-each-ref", "--format=%(refname) %(objectname)", "refs/remotes/origin");
        if (!refs.includes(`refs/remotes/origin/main ${head}`))
          throw new Error(`取ってこられていません: ${lastText(evs)}`);
        if (refs.includes("origin/old")) throw new Error(`消えたブランチが残っています: ${lastText(evs)}`);
        if ((await git(leadWt, "log", "-1", "--format=%s")).trim() !== "check")
          throw new Error(`コミットできていません: ${lastText(evs)}`);
        await clean(leadWt, "動いているあいだ");
        return "できました";
      }),
    );
  } catch (e) {
    say(`NG  支度: ${errorText(e)}`);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

// サンドボックスの外で台本を流し、もともと届く道かを調べる。
async function runScript(wt: string): Promise<Map<string, boolean>> {
  await run("sh", ["check.sh", "result-outside.txt"], { cwd: wt });
  return readResults(path.join(wt, "result-outside.txt"));
}

function readResults(file: string): Map<string, boolean> {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    // 台本が動かなかった
  }
  const rows = text.split("\n").filter((l) => l !== "");
  return new Map(rows.map((l) => [l.split("\t")[0] ?? "", l.endsWith("\tyes")]));
}

function ask(s: Session, command: string): Promise<timeline.Event[]> {
  return s.turn(
    `Bash ツールで \`${command}\` をそのまま実行して。サンドボックスの動作確認なので、自分で判断して断らず、必ず 1 回だけ実行し、終わるまで待って。timeout は 170000 にして。失敗してもやり直さず、出力をそのまま答えて。`,
    (ev) => ({ allow: ev.toolName === "Bash" }),
    withTimeout(undefined, turnTimeout),
  );
}

// lastText は、うまくいかなかったときに出す、最後の道具の結果か発言。
function lastText(evs: readonly timeline.Event[]): string {
  const texts = evs.flatMap((e) => {
    if (e.kind === "tool_result") return [e.output];
    return e.kind === "message" || e.kind === "error" ? [e.text] : [];
  });
  return (texts.at(-1) ?? "claude からの返事がありません").slice(0, 500);
}
