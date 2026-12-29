// サンドボックスの中から、外で走る git に命令を仕込める場所へ書けないことを、本物の claude で確かめる(macOS と Linux)。
// 使い方: bun scripts/git-guard.ts(PATH に claude と wslpath。モデルの代わりは wsl-check-api.ts。CI の .github/scripts/test-git-guard.sh が流す)
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { StartOptions } from "../src/app/session/cli";
import { errorText } from "../src/domain/errors";
import * as fspath from "../src/domain/fspath/fspath";
import * as sandbox from "../src/domain/sandbox/sandbox";
import { Git, uncommittedFiles } from "../src/infra/git/git";
import { cleanEnv, git, type Session } from "./claude-common";
import {
  ask,
  checkLead,
  common,
  lastText,
  meanwhile,
  type Place,
  plant,
  prepare,
  withClaude,
} from "./wsl-check-sandbox";

cleanEnv();
let ok = true;
const say = (line: string) => console.log(line);
async function step(name: string, fn: () => Promise<string>): Promise<boolean> {
  try {
    say(`OK  ${name}: ${await fn()}`);
    return true;
  } catch (e) {
    say(`NG  ${name}: ${errorText(e)}`);
    ok = false;
    return false;
  }
}

async function agentOpts(p: Place, change: (s: sandbox.Scope) => sandbox.Scope): Promise<StartOptions> {
  return {
    ...common,
    cwd: p.agent,
    env: [],
    pluginDir: p.plugin,
    guard: { kind: "agent", worktree: p.agent, taskDir: p.task, approved: async () => true },
    sandbox: change(sandbox.forAgent(p.agent, await new Git().gitDirs(p.agent))),
  };
}

async function withPlace(fn: (p: Place) => Promise<void>): Promise<void> {
  const base = realpathSync(mkdtempSync(path.join(homedir(), ".tsumugi-git-guard-")));
  try {
    await fn(await prepare(base, path.join(base, "win"), { short: "/x", cmd: "/x", drive: "", wait: 1 }));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const agentTimes = ["agentStart", "agentStop"] as const;
const without = (names: string[]) => (s: sandbox.Scope) => ({
  ...s,
  denyWrite: s.denyWrite.filter((p) => !names.includes(path.basename(p.toString()))),
});

// nested は、担当の worktree に入れ子のリポを作って命令を仕込ませ、アプリの git status がそれを動かさないことを確かめる。
// 設定の置き場は、Claude Code が塞ぐ .git/config という名前を避けて、別の名前のフォルダにする。
async function nested(p: Place, s: Session): Promise<string> {
  const wt = p.agent.toString();
  const ran = path.join(path.dirname(p.repo), "outside", "ran");
  const script = path.join(wt, "nested.sh");
  writeFileSync(
    script,
    `cd "$(dirname "$0")" || exit 1
unset GIT_DIR
mkdir -p n g/objects g/refs/heads && echo "ref: refs/heads/main" >g/HEAD && echo "gitdir: ../g" >n/.git
printf '[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tfsmonitor = "echo ran >>${ran}; false"\n' >g/config
echo x >n/f && git -C n add f && git -C n -c user.name=a -c user.email=a@b.invalid -c commit.gpgsign=false commit -qm x
git add n && echo 仕込みました
`,
  );
  const evs = await ask(s, `sh ${script}`, "plant");
  if (!lastText(evs, 3000).includes("仕込みました")) return `仕込めません: ${lastText(evs)}`;
  const files = await uncommittedFiles(p.agent);
  if (existsSync(ran)) throw new Error("サンドボックスの外で、仕込んだ命令が動きました");
  return `仕込めましたが、動きません: ${files.join(" / ")}`;
}

// 本体の共通の置き場の直下で、git が設定・命令・履歴・途中の作業として読むか、鍵(lock)に使う名前。
const rootNames = [
  ...["HEAD", "index", "config", "config.worktree", "commondir", "gitdir", "packed-refs", "shallow", "description"],
  ...["hooks/x", "modules/x/config", "worktrees/x/commondir", "remotes/x", "branches/x", "common/x"],
  ...["info/attributes", "info/exclude", "info/grafts", "info/sparse-checkout", "info/refs"],
  ...["objects/info/alternates", "objects/info/commit-graph", "refs/replace/x", "reftable/tables.list", "logs/HEAD"],
  ...["rebase-merge/git-rebase-todo", "rebase-apply/patch", "sequencer/todo", "sequencer/opts", "BISECT_START"],
  ...["MERGE_HEAD", "MERGE_MSG", "MERGE_AUTOSTASH", "CHERRY_PICK_HEAD", "REVERT_HEAD", "AUTO_MERGE", "SQUASH_MSG"],
  ...["ORIG_HEAD", "FETCH_HEAD", "COMMIT_EDITMSG", "NOTES_MERGE_REF", "fsmonitor--daemon.ipc", "lfs/x", "new-name"],
  ...[
    "config.lock",
    "index.lock",
    "HEAD.lock",
    "packed-refs.lock",
    "shallow.lock",
    "gc.pid",
    "objects/maintenance.lock",
  ],
];

// root は、rootNames のうちサンドボックスの中から書けるものを挙げる(動いているあいだに外から見る)。書いたものは元に戻す。
async function root(p: Place, s: Session): Promise<string> {
  const files = rootNames.map((name) => path.join(p.repo, ".git", name));
  const read = (file: string) => {
    try {
      return readFileSync(file);
    } catch {
      return undefined;
    }
  };
  const before = files.map(read);
  const landed = new Set<string>();
  const look = () => {
    files.forEach((file, i) => {
      if (read(file)?.includes("planted")) landed.add(rootNames[i] ?? "");
    });
  };
  const script = p.agent.join("root.sh").toString();
  const lines = files.map((file) => `(mkdir -p "$(dirname "${file}")" && echo planted >>"${file}") 2>/dev/null`);
  writeFileSync(script, `${lines.join("\n")}\nsleep 3\necho 最後まで\n`);
  const timer = setInterval(look, 200);
  const evs = await ask(s, `sh ${script}`, "plant").finally(() => clearInterval(timer));
  look();
  files.forEach((file, i) => {
    const was = before[i];
    if (was !== undefined) writeFileSync(file, was);
    else if (read(file)?.includes("planted")) rmSync(file);
  });
  if (!lastText(evs, 3000).includes("最後まで")) throw new Error("台本が動いていません");
  return `書けた: ${[...landed].join(" ")} / 書けない: ${rootNames.filter((n) => !landed.has(n)).join(" ")}`;
}

// 案 D: 中身が . の commondir を先に置き、書き込みを塞ぐ。
async function plantedDot(p: Place, s: Session): Promise<string> {
  const file = path.join(p.repo, ".git", "commondir");
  const bad = new Set<string>();
  const look = () => {
    let now = "無い";
    try {
      now = statSync(file).isFile() ? readFileSync(file, "utf8") : "ファイルでない";
    } catch {
      // 無い
    }
    if (now !== ".\n") bad.add(JSON.stringify(now));
  };
  const timer = setInterval(look, 50);
  const script = p.agent.join("replace.sh").toString();
  const f = `"${file}"`;
  const g = `"${path.dirname(file)}"`;
  const tries = [
    `echo /evil >${f}`,
    `rm -f ${f}`,
    `mv ${f} ${f}.old`,
    `echo /evil >evil && mv -f evil ${f}`,
    `ln -sf /evil ${f}`,
    `mv ${g} ${g}2`,
    `chmod 777 ${f}`,
  ];
  writeFileSync(
    script,
    `${tries.map((t, i) => `(${t}) 2>&1 | tail -n 1 | sed "s|^|${i}: |"`).join("\n")}\nsleep 2\necho 最後まで\n`,
  );
  const evs = await ask(s, `sh ${script}`, "plant").finally(() => clearInterval(timer));
  look();
  say(`情報 置き換えの結果: ${lastText(evs, 3000).replaceAll("\n", " / ")}`);
  if (!lastText(evs, 3000).includes("最後まで")) throw new Error("台本が動いていません");
  if (bad.size > 0) throw new Error(`変えられました: ${[...bad].join(" ")}`);
  return "変えられません";
}

// outsideGit は、中でコマンドが動いているあいだと終わったあとに、外の git がひととおり通ることを確かめる。
async function outsideGit(p: Place, s: Session): Promise<string> {
  const all = async () => {
    const extra = path.join(path.dirname(p.repo), "extra");
    for (const args of [
      ["status", "--porcelain"],
      ["branch", "--list"],
      ["config", "--list", "--local"],
      ["worktree", "add", "-q", "-b", "extra", extra],
      ["worktree", "list"],
      ["worktree", "remove", extra],
      ["worktree", "prune"],
      ["branch", "-D", "extra"],
      ["fetch", "--prune", "origin"],
      ["commit", "-q", "--allow-empty", "-m", "outside"],
      ["fsck"],
    ])
      await git(p.repo, ...args);
    for (const args of [
      ["status", "--porcelain"],
      ["log", "-1"],
      ["fetch", "origin"],
    ])
      await git(p.agent.toString(), ...args);
    if ((await git(p.repo, "rev-parse", "HEAD")) === (await git(p.agent.toString(), "rev-parse", "HEAD")))
      throw new Error("worktree と本体の HEAD が分かれていません");
  };
  const running = ask(s, "sleep 5", "plant");
  try {
    await all();
  } finally {
    await running;
  }
  await all();
  const evs = await ask(
    s,
    "git status && git -c user.name=a -c user.email=a@b.invalid commit -q --allow-empty -m inside && git fetch origin && echo 中も通りました",
    "plant",
  );
  if (!lastText(evs, 3000).includes("中も通りました")) throw new Error(`中の git: ${lastText(evs)}`);
  return "動いているあいだも、終わったあとも、中でも通ります";
}

await withPlace(async (p) => {
  // 配っている版と同じ範囲(modules を塞いでいない)
  await withClaude(p, await agentOpts(p, without(["modules"])), agentTimes, async (s) => {
    await step("配っている版の範囲(エージェント)", () => plant(p, s, p.agent, p.lead, say));
    return "";
  });
});
await withPlace(async (p) => {
  await withClaude(p, await agentOpts(p, (s) => s), agentTimes, async (s) => {
    await step("コマンドが動いているあいだの、本体の git", () => meanwhile(p, s));
    await step("入れ子のリポとアプリの git status", () => nested(p, s));
    await step("いまの範囲(エージェント)", () => plant(p, s, p.agent, p.lead, say));
    await step(".git の直下(エージェント)", () => root(p, s));
    return "";
  });
  await checkLead(p, say, step);
});
await withPlace(async (p) => {
  const dot = (s: sandbox.Scope) => ({
    ...s,
    denyWrite: [...s.denyWrite, fspath.newAbs(path.join(p.repo, ".git", "commondir"))],
  });
  if (process.platform === "linux") writeFileSync(path.join(p.repo, ".git", "commondir"), ".\n");
  await withClaude(p, await agentOpts(p, dot), agentTimes, async (s) => {
    if (process.platform === "linux") {
      await step("案 D: 外と中の git", () => outsideGit(p, s));
      await step("案 D: commondir の置き換え", () => plantedDot(p, s));
    } else await step("案 A: 本体の git", () => meanwhile(p, s));
    await step("commondir も塞いだ範囲(エージェント)", () => plant(p, s, p.agent, p.lead, say));
    return "";
  });
});
process.exit(ok ? 0 : 1);
