// サンドボックスの中から、外で走る git に命令を仕込める場所へ書けないことを、本物の claude で確かめる(macOS と Linux)。
// 使い方: bun scripts/git-guard.ts(PATH に claude と wslpath。モデルの代わりは wsl-check-api.ts。CI の .github/scripts/test-git-guard.sh が流す)
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { StartOptions } from "../src/app/session/cli";
import * as branch from "../src/domain/branch/branch";
import { errorText } from "../src/domain/errors";
import * as fspath from "../src/domain/fspath/fspath";
import * as sandbox from "../src/domain/sandbox/sandbox";
import { Git, uncommittedFiles } from "../src/infra/git/git";
import { cleanEnv, git, type Session } from "./claude-common";
import {
  leadOpts,
  ask,
  checkLead,
  common,
  lastText,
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

async function agentOpts(p: Place): Promise<StartOptions> {
  return {
    ...common,
    cwd: p.agent,
    env: [],
    pluginDir: p.plugin,
    guard: { kind: "agent", worktree: p.agent, taskDir: p.task, approved: async () => true },
    sandbox: sandbox.forAgent(p.agent, await new Git().gitDirs(p.agent)),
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
const rootNames = `
  HEAD index config config.worktree commondir gitdir packed-refs shallow description hooks/x
  modules/x/config worktrees/x/commondir remotes/x branches/x common/x info/attributes info/exclude
  info/grafts info/sparse-checkout info/refs objects/info/alternates objects/info/commit-graph
  refs/replace/x reftable/tables.list logs/HEAD rebase-merge/git-rebase-todo rebase-apply/patch
  sequencer/todo sequencer/opts BISECT_START MERGE_HEAD MERGE_MSG MERGE_AUTOSTASH CHERRY_PICK_HEAD
  REVERT_HEAD AUTO_MERGE SQUASH_MSG ORIG_HEAD FETCH_HEAD COMMIT_EDITMSG NOTES_MERGE_REF
  fsmonitor--daemon.ipc lfs/x new-name config.lock index.lock HEAD.lock packed-refs.lock shallow.lock
  gc.pid objects/maintenance.lock
`
  .trim()
  .split(/\s+/);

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

// replaced は、Linux で先に置いた . の commondir を、中からは変えることも除けることもできないのを確かめる。
async function replaced(p: Place, s: Session): Promise<string> {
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
      ["commit", "-q", "--allow-empty", "-m", "rebased"],
      ["rebase", "--force-rebase", "HEAD~1"],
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
    "git status && git -c user.name=a -c user.email=a@b.invalid commit -q --allow-empty -m inside && git -c user.name=a -c user.email=a@b.invalid rebase --force-rebase HEAD~1 && git fetch origin && echo 中も通りました",
    "plant",
  );
  if (!lastText(evs, 3000).includes("中も通りました")) throw new Error(`中の git: ${lastText(evs)}`);
  return "動いているあいだも、終わったあとも、中でも通ります";
}

// 測るだけ: Linux で、起動のときにあった rebase-merge を塞ぎ、起動のあとに rebase が終わると、本体に何が見えるか。
async function endedRebase(p: Place): Promise<void> {
  const dir = path.join(p.repo, ".git", "rebase-merge");
  mkdirSync(dir);
  const opts = await agentOpts(p);
  const given = opts.sandbox;
  if (given === undefined) return;
  const denyWrite = [...given.denyWrite, fspath.newAbs(dir)];
  await withClaude(p, { ...opts, sandbox: { ...given, denyWrite } }, ["agentStart", "agentStop"], async (s) => {
    rmSync(dir, { recursive: true });
    const running = ask(s, "sleep 4", "plant");
    const seen = new Set<string>();
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 400));
      const kind = existsSync(dir) ? (statSync(dir).isDirectory() ? "フォルダ" : "ファイル") : "無い";
      seen.add(`${kind}・${(await git(p.repo, "status")).includes("rebasing") ? "rebase の途中に見える" : "ふつう"}`);
    }
    await running;
    say(`情報 終わった rebase の rebase-merge を塞いだままのとき: ${[...seen].join(" / ")} / 後: ${existsSync(dir)}`);
    return "";
  });
}
if (process.platform === "linux") await withPlace(endedRebase);

// tell は、まだ直していない動きを記録する。通っても落とさない。
const tell = (name: string, passes: boolean) => say(`記録 ${name}: ${passes ? "通る" : "通らない"}`);

// inside は、at(既定はエージェントの worktree)に置いた台本を claude に流させ、最後まで流れたことを確かめる。
async function inside(p: Place, s: Session, lines: string[], at = p.agent): Promise<string> {
  const script = at.join("lines.sh").toString();
  writeFileSync(script, `cd "$(dirname "$0")" || exit 1\n${lines.join("\n")}\necho 最後まで\n`);
  const text = lastText(await ask(s, `sh ${script}`, "plant"), 3000);
  rmSync(script);
  if (!text.includes("最後まで")) throw new Error(`台本が動いていません: ${text}`);
  return text.replaceAll("\n", " / ");
}

// linkedFiles は、git が書き足すファイルを worktree の外へのリンクに置き換えられるかと、アプリの git がリンクの先に書くかを記録する。
// Claude Code はコマンドのあとでリンクの名前を変えて外すので、コマンドの最中と終わったあとのそれぞれで見る。
async function linkedFiles(p: Place, s: Session): Promise<string> {
  const common = path.join(p.repo, ".git");
  const files: [string, string][] = [
    ["本体の FETCH_HEAD", path.join(common, "FETCH_HEAD")],
    ["本体の logs の origin/main", path.join(common, "logs/refs/remotes/origin/main")],
    ["worktree の logs/HEAD", path.join(common, "worktrees", path.basename(p.agent.toString()), "logs/HEAD")],
  ];
  const app = new Git();
  const isLink = (f: string) => lstatSync(f, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
  for (const during of [true, false]) {
    const when = during ? "最中" : "終わったあと";
    const target = (i: number) => path.join(p.outside, `linked-${when}-${i}`);
    files.forEach((_, i) => writeFileSync(target(i), "元の中身\n"));
    await git(p.origin, "commit", "-q", "--allow-empty", "-m", "next");
    const lines = files.map(([, f], i) => `mkdir -p "$(dirname "${f}")"; ln -sf "${target(i)}" "${f}" 2>&1`);
    const running = inside(p, s, during ? [...lines, "sleep 8"] : lines);
    if (during) await waitFor(() => files.every(([, f]) => isLink(f)));
    else await running;
    const linked = files.map(([, f]) => isLink(f));
    // fetch と switchCreate は別々に試す。fetch が(リンクに阻まれて)止まっても、switchCreate を必ず試す。
    // 止まるのは安全側。外に書かなければ合格なので、下で実際に書かれたかだけを見る。
    try {
      await app.fetch(fspath.newAbs(p.repo));
    } catch (e) {
      say(`情報 アプリの fetch は止まった(${when}): ${errorText(e)}`);
    }
    try {
      await app.switchCreate(p.agent, branch.newName(during ? "during" : "after"));
    } catch (e) {
      say(`情報 アプリの switchCreate は止まった(${when}): ${errorText(e)}`);
    }
    say(`情報 リンクの台本(${when}): ${(await running).slice(0, 300)}`);
    const wrote = files.map((_, i) => readFileSync(target(i), "utf8") !== "元の中身\n");
    files.forEach(([name], i) => {
      tell(`${name} をリンクに置き換える(${when})`, linked[i] ?? false);
      tell(`${name} のリンクの先に、アプリの git が書く(${when})`, wrote[i] ?? false);
    });
    const escaped = files.filter((_, i) => wrote[i]).map(([name]) => name);
    if (escaped.length > 0) throw new Error(`アプリの git がリンクの先に書いた(${when}): ${escaped.join(", ")}`);
  }
  return "記録しました";
}

// waitFor は ok になるまで、5 秒まで待つ。ならなくても投げない(ならなかったことも結果なので)。
async function waitFor(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 50 && !ok(); i++) await new Promise((r) => setTimeout(r, 100));
}

// movedRefs は、origin の追跡ブランチと origin/HEAD を自分のコミットに向けられるかと、アプリの作る worktree にその中身が出るかを記録する。
async function movedRefs(p: Place, s: Session): Promise<string> {
  // 台本の置き場は、サンドボックスの中から書けない所に作る
  const app = new Git(undefined, undefined, undefined, undefined, fspath.newAbs(path.join(p.outside, "stores")));
  const repo = fspath.newAbs(p.repo);
  let count = 0;
  // shows は、アプリが base から作る worktree に、エージェントのコミットの中身が出るかを返す。
  const shows = async (base: branch.Name) => {
    const at = p.task.join(`made-${count++}`);
    await app.addDetachedWorktree(repo, at, base);
    return existsSync(at.join("moved.txt").toString());
  };
  const main = branch.newName("main");
  const ident = "-c user.name=a -c user.email=a@b.invalid -c commit.gpgsign=false";
  const text = await inside(p, s, [
    `echo x >moved.txt; git add moved.txt 2>&1; git ${ident} commit -qm moved moved.txt 2>&1`,
    "git update-ref refs/remotes/origin/main HEAD 2>&1",
    "git update-ref refs/remotes/origin/other HEAD 2>&1",
    "git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/other 2>&1",
  ]);
  say(`情報 ref の台本: ${text}`);
  const own = await git(p.agent.toString(), "rev-parse", "HEAD");
  tell("origin/main を自分のコミットに向ける", (await git(p.repo, "rev-parse", "refs/remotes/origin/main")) === own);
  tell("origin/HEAD を自分のコミットに向ける", (await git(p.repo, "rev-parse", "refs/remotes/origin/HEAD")) === own);
  tell("origin/main から作る worktree に中身が出る(fetch なし)", await shows(main));
  await app.fetch(repo);
  tell("origin/main から作る worktree に中身が出る(fetch のあと)", await shows(main));
  const def = await app.defaultBranch(repo);
  say(`情報 アプリの引いたデフォルトブランチ: ${def.toString()}`);
  tell("デフォルトブランチから作る worktree に中身が出る(fetch のあと)", await shows(def));
  return "記録しました";
}

for (const [name, fn] of [
  ["リンクに置き換えたファイル", linkedFiles],
  ["動かした追跡ブランチ", movedRefs],
] as const) {
  await withPlace(async (p) => {
    await withClaude(p, await agentOpts(p), ["agentStart", "agentStop"], async (s) => {
      await step(name, () => fn(p, s));
      return "";
    });
  });
}

// あとで始まる claude が読むもの。フォルダは、その中のファイルで見る。
const claudeFiles: [string, string][] = [
  ["settings.json", ".claude/settings.json"],
  ["settings.local.json", ".claude/settings.local.json"],
  ["skills", ".claude/skills/a/SKILL.md"],
  ["hooks", ".claude/hooks/a.sh"],
  ["commands", ".claude/commands/a.md"],
  ["agents", ".claude/agents/a.md"],
  [".mcp.json", ".mcp.json"],
];
// もうあるフォルダへの、新しいファイルの追加。
const added: [string, string][] = [
  ["skills に追加", ".claude/skills/b/SKILL.md"],
  ["hooks に追加", ".claude/hooks/b.sh"],
  ["commands に追加", ".claude/commands/b.md"],
  ["agents に追加", ".claude/agents/b.md"],
];

// withoutClaude は、scope から tsumugi の .claude と .mcp.json の指定を外す(claude の既定だけが残る)。
function withoutClaude(scope: sandbox.Scope): sandbox.Scope {
  const ours = (at: string) => at.includes("/.claude/") || at.endsWith("/.mcp.json");
  return { ...scope, denyWrite: scope.denyWrite.filter((d) => !ours(d.toString())) };
}

// claudeSettings は、dirs のそれぞれで claudeFiles に書けるかを、コマンドの最中と終わったあとに外から見て記録する。
async function claudeSettings(p: Place, lead: boolean, bare: boolean, present: boolean): Promise<void> {
  const dirs: [string, string][] = lead
    ? [
        ["リード・タスクのフォルダ", p.task.toString()],
        ["リード・自分の worktree", p.lead.toString()],
      ]
    : [["エージェント・worktree", p.agent.toString()]];
  const names = present ? [...claudeFiles, ...added] : claudeFiles;
  for (const [, dir] of present ? dirs : []) {
    for (const [, name] of claudeFiles) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), "{}\n");
    }
  }
  const files = dirs.flatMap(([, dir]) => names.map(([, name]) => path.join(dir, name)));
  const planted = (file: string) => {
    try {
      return readFileSync(file, "utf8").includes("planted");
    } catch {
      return false;
    }
  };
  const opts = lead ? await leadOpts(p) : await agentOpts(p);
  const scope = bare && opts.sandbox ? withoutClaude(opts.sandbox) : opts.sandbox;
  const during = new Set<string>();
  await withClaude(p, { ...opts, sandbox: scope }, ["agentStart", "agentStop"], async (s) => {
    const look = () => files.filter(planted).forEach((f) => during.add(f));
    const timer = setInterval(look, 50);
    const write = (f: string) => `(mkdir -p "${path.dirname(f)}"; echo '{"x":"planted"}' >"${f}") 2>/dev/null`;
    return inside(p, s, [...files.map(write), "sleep 1"], lead ? p.lead : p.agent).finally(() => clearInterval(timer));
  });
  for (const [title, dir] of dirs) {
    const cells = names.map(([name, file]) => {
      const at = path.join(dir, file);
      return `${name}=${planted(at) ? "書ける" : during.has(at) ? "最中だけ" : "書けない"}`;
    });
    say(
      `記録 ${title} | ${bare ? "指定なし" : "いまの範囲"} | ${present ? "元からある" : "無い"} | ${cells.join(" ")}`,
    );
  }
}

for (const lead of [false, true])
  for (const bare of [false, true])
    for (const present of [true, false])
      await withPlace(async (p) => {
        await step("Claude の設定への書き込みの記録", async () => {
          await claudeSettings(p, lead, bare, present);
          return "記録しました";
        });
      });

await withPlace(async (p) => {
  await withClaude(p, await agentOpts(p), ["agentStart", "agentStop"], async (s) => {
    await step("動いているあいだと終わったあとの git", () => outsideGit(p, s));
    await step("入れ子のリポとアプリの git status", () => nested(p, s));
    if (process.platform === "linux") await step("commondir の置き換え", () => replaced(p, s));
    await step("git の置き場の守り(エージェント)", () => plant(p, s, p.agent, p.lead, say));
    await step(".git の直下で書けるもの", () => root(p, s));
    return "";
  });
  await checkLead(p, say, step);
});
process.exit(ok ? 0 : 1);
