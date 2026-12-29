// 署名付きのコミット、アプリからの push、参照の削除を、本物の claude と bubblewrap で通しで確かめる(CI の Linux 専用)。
// 使い方: bun scripts/host-git-guard.ts(PATH に claude と wslpath。モデルの代わりは wsl-check-api.ts。CI の .github/scripts/test-git-guard.sh が流す)
// origin は一時フォルダのリポで、ssh は、つながずにそこで命令を流す偽物。鍵はその場で作る。外のサービスには何も作らない。
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { Serial } from "../src/app/internal/serial";
import type { Deps } from "../src/app/task/deps";
import { deleteRef, fetch, push, type PushInput } from "../src/app/task/publish";
import * as agent from "../src/domain/agent/agent";
import * as branch from "../src/domain/branch/branch";
import { errorText } from "../src/domain/errors";
import * as fspath from "../src/domain/fspath/fspath";
import * as repo from "../src/domain/repo/repo";
import * as sandbox from "../src/domain/sandbox/sandbox";
import * as task from "../src/domain/task/task";
import * as workspace from "../src/domain/workspace/workspace";
import { Git } from "../src/infra/git/git";
import { run } from "../src/infra/proc/proc";
import { composeHostGit } from "../src/main/hostgit";
import { cleanEnv, git, type Session } from "./claude-common";
import { ask, common, lastText, leadOpts, prepare, withClaude } from "./wsl-check-sandbox";

if (process.env["GITHUB_ACTIONS"] !== "true" || process.platform !== "linux") {
  throw new Error("この台本は GitHub Actions の Linux でだけ流せます");
}

cleanEnv();
let ok = true;
// 実行の要約にも出す(ログを開かなくても結果が分かるように)
const say = (line: string) =>
  console.log(`::notice::${line.replaceAll("%", "%25").replaceAll("\n", "%0A").replaceAll(homedir(), "~")}`);
async function step(name: string, fn: () => Promise<string>): Promise<void> {
  try {
    say(`OK  ${name}: ${await fn()}`);
  } catch (e) {
    say(`NG  ${name}: ${errorText(e)}`);
    ok = false;
  }
}

// out は偽の利用者の設定でコマンドを流し、標準出力を返す。
async function out(command: string, ...args: string[]): Promise<string> {
  const r = await run(command, args);
  if (r.code !== 0) throw new Error(`${command} ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trimEnd();
}

async function inside(s: Session, command: string): Promise<string> {
  return lastText(await ask(s, command, "plant"), 1500).replaceAll(/[\r\n]+/g, " / ");
}

// executable は、動かせる台本を置く。
function executable(file: string, body: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${body}`);
  chmodSync(file, 0o755);
}

const base = realpathSync(mkdtempSync(path.join(homedir(), ".tsumugi-host-git-")));
try {
  const p = await prepare(base, path.join(base, "win"), { short: "/x", cmd: "/x", drive: "", wait: 1 });
  await git(p.repo, "remote", "set-url", "origin", "git@host.invalid:origin");

  // ここから、利用者の環境の代わり
  const key = path.join(base, "user", "key");
  const signer = path.join(base, "user", "signer");
  mkdirSync(path.dirname(key));
  await out("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "check", "-f", key);
  const signers = path.join(base, "user", "signers");
  writeFileSync(signers, `check@example.invalid ${readFileSync(`${key}.pub`, "utf8")}`);
  executable(
    signer,
    `for f; do :; done
if grep -q check-refused "$f"; then echo '承認が断られました' >&2; exit 1; fi
exec ssh-keygen "$@"
`,
  );
  executable(path.join(base, "user", "bin", "ssh"), `for c; do :; done\ncd '${base}' && exec sh -c "$c"\n`);
  const config = path.join(base, "user", "gitconfig");
  writeFileSync(
    config,
    `[user]
	name = check
	email = check@example.invalid
	signingkey = ${key}.pub
[gpg]
	format = ssh
[gpg "ssh"]
	program = ${signer}
[commit]
	gpgsign = true
`,
  );
  process.env["GIT_CONFIG_GLOBAL"] = config;
  process.env["PATH"] = `${path.join(base, "user", "bin")}:${process.env["PATH"] ?? ""}`;

  // prepare の 2 つの worktree を、エージェントのものと、リードのものとしたタスク
  const repoDir = fspath.newAbs(p.repo);
  const main = branch.newName("main");
  const place = { repo: repo.newPath(p.repo), repoDir, base: main };
  const a = agent.newAgent(
    agent.newID(),
    agent.newName("agent"),
    place.repo,
    repoDir,
    p.agent,
    branch.newName("agent"),
    main,
    "approved",
  );
  const lead = agent.newLead(agent.newID(), p.task);
  const ws = workspace.open(workspace.newName("check"), fspath.newAbs(path.join(base, "ws")), []);
  const own = { ...place, name: agent.newName("lead"), worktree: p.lead, branch: branch.newName("lead") };
  const t = task.createWithLead(task.newID(), ws, task.newName("git"), lead, [own]).with({ dir: p.task, agents: [a] });
  const tasks = { list: async () => [t], find: async () => t, findByAgent: async () => t };
  const host = composeHostGit(fspath.newAbs(path.join(base, "support")), tasks);
  // push と deleteRef が使うのは tasks と hostGit だけ
  const deps = { tasks, hostGit: host.git } as unknown as Deps;
  const lock = new Serial();
  const wt = p.agent.toString();
  const head = () => out("git", "-C", wt, "rev-parse", "HEAD");
  const send = async (want: Partial<PushInput>) => {
    const input = { worktree: undefined, branch: undefined, tag: undefined, force: false, hooksPassed: false, ...want };
    return (await push(deps, () => lock, t.id, a.id, input)).sha;
  };
  const sent = async (ref: string, sha: string) => {
    const got = (await git(p.origin, "rev-parse", ref)).trim();
    if (got !== sha) throw new Error(`origin の ${ref} が ${got} です`);
    await out("git", "-C", p.origin, "-c", `gpg.ssh.allowedSignersFile=${signers}`, "verify-commit", `${ref}^{commit}`);
  };

  try {
    // prepare は、clone のあとに origin の main を進めてある
    await step("取得", async () => {
      await fetch(deps, () => lock, t.id, a.id, { worktree: undefined, remote: "origin" });
      const got = (await git(p.repo, "rev-parse", "refs/remotes/origin/main")).trim();
      if (got !== (await git(p.origin, "rev-parse", "main")).trim()) throw new Error("origin/main が進んでいません");
      return "できました";
    });
    const signing = await host.signing.prepare(a.id.toString());
    const scope = sandbox.forAgent(p.agent, await new Git().gitDirs(p.agent));
    const opts = {
      ...common,
      cwd: p.agent,
      env: [...signing.env],
      pluginDir: p.plugin,
      guard: { kind: "agent", worktree: p.agent, taskDir: p.task, approved: async () => true, hostGit: true } as const,
      sandbox: { ...scope, allowWrite: [...scope.allowWrite, signing.requests] },
    };
    await withClaude(p, opts, ["agentStart", "agentStop"], async (s) => {
      const changes = async (command: string) => {
        const before = await head();
        const got = await inside(s, command);
        if ((await head()) === before) throw new Error(`進みません: ${got}`);
      };
      await step("署名付きのコミットの push", async () => {
        await changes("git commit --allow-empty -m check-1");
        await changes("git commit --allow-empty -m check-2");
        await sent("agent", await send({}));
        return "送れました";
      });
      await step("rebase -i のあとの force での push", async () => {
        // コミットの日時は秒までなので、同じ 1 秒のうちに作り直すと SHA が変わらない
        await Bun.sleep(1100);
        await changes("GIT_SEQUENCE_EDITOR=true git rebase -i --no-ff origin/main");
        await sent("agent", await send({ force: true }));
        return "送れました";
      });
      await step("タグの push", async () => {
        const got = await inside(s, "git tag -s check-tag -m check");
        await sent("check-tag", await send({ tag: branch.newName("check-tag") })).catch((e: unknown) => {
          throw new Error(`${errorText(e)}(git tag の出力: ${got})`, { cause: e });
        });
        return "送れました";
      });
      await step("承認を断ったときのコミット", async () => {
        const before = await head();
        const got = await inside(s, "git commit --allow-empty -m check-refused");
        if ((await head()) !== before) throw new Error("署名なしでコミットされました");
        if (!got.includes("署名できません")) throw new Error(`理由が返りません: ${got}`);
        return "失敗しました";
      });
      return "";
    });

    await withClaude(p, await leadOpts(p), ["leadStart", "leadStop"], async (s) => {
      const names = { branch: undefined, tag: undefined, force: false, worktree: own.name };
      const value = async (ref: string) =>
        (await git(p.repo, "for-each-ref", "--format=%(objectname)", ref)).trim() || undefined;
      const cases = [
        { ref: "refs/heads/old", command: "branch -D old", input: { ...names, branch: branch.newName("old") } },
        { ref: "refs/tags/v1", command: "tag -d v1", input: { ...names, tag: branch.newName("v1") } },
      ];
      await git(p.repo, "branch", "old", "main");
      await git(p.repo, "tag", "-a", "v1", "-m", "v1", "main");
      await git(p.repo, "pack-refs", "--all");
      for (const { ref, command, input } of cases) {
        await step(`リードの ${ref} の削除`, async () => {
          const before = await value(ref);
          const got = await inside(s, `git -C ${p.lead.toString()} ${command}`);
          if ((await value(ref)) !== before)
            throw new Error("サンドボックスの中から消せました。道具が要るかを見直します");
          say(`情報 中の git ${command}: ${got}`);
          const { restore } = await deleteRef(deps, () => lock, t.id, lead.id, input);
          if ((await value(ref)) !== undefined) throw new Error("消えていません");
          const back = await inside(s, restore);
          if ((await value(ref)) !== before) throw new Error(`返したコマンドで戻りません: ${back}`);
          return "消せて、返したコマンドで、中から戻せました";
        });
      }
      return "";
    });
  } finally {
    await host.signing.close();
  }
} catch (e) {
  say(`NG  確かめの途中で失敗しました: ${errorText(e)}`);
  ok = false;
} finally {
  rmSync(base, { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);
