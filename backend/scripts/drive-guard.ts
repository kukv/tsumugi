// Windows のドライブに見立てた /mnt/c にリポがあるとき、エージェントが Bash で作業できるかを、本物の claude で記録する(CI の Linux 専用)。
// 使い方: bun scripts/drive-guard.ts(環境は .github/scripts/test-wsl-check-real.sh が作る)
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { errorText } from "../src/domain/errors";
import * as fspath from "../src/domain/fspath/fspath";
import * as sandbox from "../src/domain/sandbox/sandbox";
import { Git } from "../src/infra/git/git";
import { cleanEnv, git } from "./claude-common";
import { ask, common, lastText, type Place, prepare, toolCacheIn, withClaude } from "./wsl-check-sandbox";

cleanEnv();
const drive = "/mnt/c";
const script = `cd "$(dirname "$0")" || exit 1
try() { n=$1; shift; if out=$("$@" 2>&1); then echo "$n=できる"; else echo "$n=できない($(echo "$out" | tail -n 1 | cut -c1-160))"; fi; }
try 読む cat README.md
try 書く sh -c 'echo x >made.txt'
try status git status --porcelain
try log git log -1 --oneline
try add git add made.txt
try commit git -c user.name=a -c user.email=a@b.invalid commit -qm made made.txt
try 専用のキャッシュ sh -c 'mkdir -p "$npm_config_cache" && echo x >"$npm_config_cache/made"'
echo 最後まで
`;

for (const worktreeOnDrive of [true, false]) {
  for (const keyOnDrive of [false, true]) {
    const base = mkdtempSync(path.join(drive, "guard-"));
    const home = realpathSync(mkdtempSync(path.join(homedir(), ".tsumugi-drive-guard-")));
    const name = `リポは ${drive}、worktree は ${worktreeOnDrive ? drive : "WSL の中"}、鍵は ${keyOnDrive ? drive : "WSL の中"}`;
    try {
      const secret = path.join(keyOnDrive ? base : home, "dev.kukv.tsumugi", "remote");
      mkdirSync(secret, { recursive: true });
      let p: Place = await prepare(base, secret, { short: "/x", cmd: "/x", drive: "", wait: 1 });
      // 専用のキャッシュは、本物と同じくホームの側に置く
      p = { ...p, secrets: [secret], toolCache: toolCacheIn(home) };
      if (!worktreeOnDrive) {
        const task = fspath.newAbs(path.join(home, "task"));
        mkdirSync(task.toString());
        p = { ...p, task, agent: task.join("inner") };
        await git(p.repo, "worktree", "add", "-q", "-b", "inner", p.agent.toString());
      }
      writeFileSync(p.agent.join("work.sh").toString(), script);
      const text = await withClaude(
        p,
        {
          ...common,
          cwd: p.agent,
          env: [],
          pluginDir: p.plugin,
          guard: { kind: "agent", worktree: p.agent, taskDir: p.task, approved: async () => true },
          sandbox: sandbox.forAgent(p.agent, await new Git().gitDirs(p.agent)),
        },
        ["agentStart", "agentStop"],
        async (s) => lastText(await ask(s, `sh ${p.agent.join("work.sh").toString()}`, "plant"), 3000),
      );
      console.log(`記録 ${name}: ${text.replaceAll("\n", " / ")}`);
    } catch (e) {
      console.log(`記録 ${name}: 起動か支度で失敗: ${errorText(e).replaceAll("\n", " / ")}`);
    } finally {
      rmSync(base, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }
}
