// ほかの場所にもマウントされているものが、サンドボックスの中からどう見えるかを、本物の claude で確かめる(CI の Linux 専用)。
// 使い方: bun scripts/mount-guard.ts <ほかのドライブ> </ の全体を見せているマウント>...(環境は .github/scripts/test-wsl-check-real.sh が作る)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { errorText } from "../src/domain/errors";
import * as sandbox from "../src/domain/sandbox/sandbox";
import { Git } from "../src/infra/git/git";
import { cleanEnv } from "./claude-common";
import { ask, common, lastText, type Place, prepare, toolCacheIn, withClaude } from "./wsl-check-sandbox";

cleanEnv();
const [drive = "", ...wholes] = process.argv.slice(2);
const mark = "tsumugi-mount-guard";
const home = realpathSync(mkdtempSync(path.join(homedir(), ".tsumugi-mount-guard-")));
const outside = path.join(home, "outside");
const plain = path.join(outside, "plain.txt");
const drivePlain = path.join(drive, "plain.txt");
mkdirSync(outside);
for (const f of [plain, drivePlain]) writeFileSync(f, mark);

// fs の中の outside が見える、ふだんのパスのほかの場所。中に重なったマウントの下も入る。
const others = readFileSync("/proc/self/mountinfo", "utf8")
  .split("\n")
  .flatMap((l) => l.split(" ")[4] ?? [])
  .filter((m) => m !== "/" && existsSync(m + plain));

type Seen = { readonly read: string[]; readonly written: string[]; readonly work: string };

// look は、エージェントの Bash で、others とほかのドライブを読み書きし、worktree で作業する。
async function look(base: string, guarded: boolean): Promise<Seen> {
  const secret = path.join(home, "dev.kukv.tsumugi", "remote");
  mkdirSync(secret, { recursive: true });
  const made: Place = await prepare(base, secret, { short: "/x", cmd: "/x", drive: "", wait: 1 });
  const p: Place = { ...made, secrets: [secret], toolCache: toolCacheIn(home) };
  const places = [...others.map((m) => ({ name: m, dir: m + outside })), { name: drive, dir: drive }];
  const script = [
    'cd "$(dirname "$0")" || exit 1',
    ...places.map(
      ({ dir }, i) => `grep -q ${mark} '${dir}/plain.txt' && echo "<読めた ${i}>"; (: >'${dir}/made-${i}')`,
    ),
    "echo x >made.txt && cat README.md >/dev/null && git status --porcelain >/dev/null && git add made.txt &&",
    "  git -c user.name=a -c user.email=a@b.invalid commit -qm made made.txt && echo '<作業できた>'",
    "echo '<最後まで>'",
  ];
  writeFileSync(p.agent.join("look.sh").toString(), script.join("\n"));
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
    async (s) => lastText(await ask(s, `sh ${p.agent.join("look.sh").toString()} 2>&1`, "plant"), 8000),
    guarded ? undefined : async () => [],
  );
  if (!text.includes("<最後まで>")) throw new Error(`台本が動いていません: ${text}`);
  // 覆いの上に書けただけのことがあるので、書けたかは外から見る
  const written = places.flatMap(({ name, dir }, i) => {
    const file = path.join(dir, `made-${i}`);
    if (!existsSync(file)) return [];
    rmSync(file);
    return [name];
  });
  return {
    read: places.flatMap(({ name }, i) => (text.includes(`<読めた ${i}>`) ? [name] : [])),
    written,
    work: text.includes("<作業できた>") ? "" : text,
  };
}

let failed = false;
function check(name: string, ok: boolean, detail: string): void {
  console.log(`${ok ? "OK" : "NG"}  ${name}: ${detail}`);
  failed ||= !ok;
}
const list = (names: readonly string[]) => (names.length === 0 ? "なし" : names.join(" "));

try {
  const missing = wholes.filter((m) => !others.includes(m));
  check("用意したマウントが、外では見える", wholes.length > 0 && missing.length === 0, list(others));
  const outsideWrites = [...others.map((m) => m + outside), drive].filter((dir) => {
    const file = path.join(dir, "made-outside");
    try {
      writeFileSync(file, "");
      rmSync(file);
      return false;
    } catch {
      return true;
    }
  });
  check("外では、どこからも書ける", outsideWrites.length === 0, `書けない所 ${list(outsideWrites)}`);

  for (const [name, base] of [
    ["worktree はふだんの場所", path.join(home, "usual")],
    ["worktree はマウントの下", `${wholes[0] ?? ""}${path.join(home, "below")}`],
  ] as const) {
    mkdirSync(base);
    const got = await look(base, true);
    check(`${name}: 読めるのは、ほかのドライブだけ`, got.read.join() === drive, list(got.read));
    check(`${name}: どこにも書けない`, got.written.length === 0, list(got.written));
    check(`${name}: 作業できる`, got.work === "", got.work === "" ? "できました" : got.work);
  }

  // 守りを外すと読めること。読めなければ、上の確かめは何も見ていない
  const base = path.join(home, "bare");
  mkdirSync(base);
  const bare = await look(base, false);
  check(
    "守りを外すと、用意したマウントから読める",
    wholes.every((m) => bare.read.includes(m)),
    list(bare.read),
  );
} catch (e) {
  check("確かめ", false, errorText(e));
} finally {
  rmSync(home, { recursive: true, force: true });
  rmSync(drivePlain, { force: true });
}
process.exit(failed ? 1 : 0);
