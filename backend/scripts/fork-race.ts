// 一時的なもの。Git Bash が子を作る瞬間に強制で止めると、何がどれだけの間残るかを見る。
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gitBash } from "../src/infra/agent/gitbash";
import { run, spawnGroup } from "../src/infra/proc/proc";

const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "fork-race-")));
const bodies = { dense: "/usr/bin/true", sleep: "sleep 0.25", launch: "bash leaf.sh $1" };
type One = { tag: string; dir: string; win: number; size: number; leaf: number };
const size = (f: string) => {
  try {
    return statSync(f).size;
  } catch {
    return 0;
  }
};
const list = async () => {
  const script =
    "foreach ($p in ([wmisearcher]\"SELECT * FROM Win32_Process WHERE Name='bash.exe' OR Name='true.exe' OR Name='sleep.exe' OR Name='seq.exe' OR Name='cat.exe'\").Get()) { \"$($p['ProcessId']) $($p['ParentProcessId']) $([int64]$p['KernelModeTime'] + [int64]$p['UserModeTime']) $($p['Name']) threads=$($p['ThreadCount']) handles=$($p['HandleCount']) $($p['CommandLine'])\" }";
  const r = await run("powershell", ["-NoProfile", "-Command", script]);
  return r.stdout.split(/\r?\n/).filter((l) => l !== "");
};
const all: One[] = [];
for (const [kind, body] of Object.entries(bodies)) {
  for (let i = 0; i < (kind === "launch" ? 80 : 40); i++) {
    const tag = `${kind}-${i}`;
    const dir = path.join(root, tag);
    mkdirSync(dir);
    writeFileSync(
      path.join(dir, "race.sh"),
      `cat /proc/$$/winpid > pid\nend=$((SECONDS+400))\nwhile [ $SECONDS -lt $end ]; do echo . >> beat; ${body}; done\n`,
    );
    writeFileSync(path.join(dir, "leaf.sh"), "for i in $(seq 1600); do echo . >> leaf; sleep 0.25; done\n");
    const p = spawnGroup(gitBash(), ["-c", `bash race.sh ${tag}; echo end`], {
      cwd: dir,
      env: process.env,
      gitBash: gitBash(),
    });
    const done = new Promise((r) => p.once("exit", r));
    for (
      const end = Date.now() + 10_000;
      size(path.join(dir, "beat")) < (kind === "launch" ? 1 : 2) && Date.now() < end;
    )
      await Bun.sleep(10);
    await Bun.sleep(Math.random() * (kind === "launch" ? 120 : 300));
    p.killSync();
    await done;
    await Bun.sleep(50);
    all.push({
      tag,
      dir,
      win: Number(readFileSync(path.join(dir, "pid"), "utf8")),
      size: size(path.join(dir, "beat")),
      leaf: size(path.join(dir, "leaf")),
    });
  }
}
const at = Date.now();
await Bun.sleep(3000);
const report = async () => {
  const left = await list();
  const grown = all.filter((o) => size(path.join(o.dir, "beat")) > o.size).map((o) => o.tag);
  const leaf = all.filter((o) => size(path.join(o.dir, "leaf")) > o.leaf).map((o) => o.tag);
  const unstarted = all.filter((o) => o.tag.startsWith("launch") && o.leaf === 0).length;
  const busy = all.filter((o) => {
    try {
      // 消さずに、名前を変えられるかで、掴まれているかを見る
      const r = `${o.dir}.x`;
      renameSync(o.dir, r);
      renameSync(r, o.dir);
      return false;
    } catch {
      return true;
    }
  });
  const ps = (await run(path.join(path.dirname(gitBash()), "..", "usr", "bin", "ps.exe"), ["-el"])).stdout;
  console.log(
    `${Math.round((Date.now() - at) / 1000)} 秒後: 残り ${left.length}、印が伸びた ${grown.join(",") || "なし"}、葉の印が伸びた ${leaf.join(",") || "なし"}(止めた時点で葉が未開始 ${unstarted})、掴まれたフォルダ ${busy.map((o) => o.tag).join(",") || "なし"}`,
  );
  for (const l of left) {
    const [pid = "", ppid = ""] = l.split(" ");
    console.log(
      `  ${l} | 親は止めた bash: ${all.some((o) => o.win === Number(ppid))} | Git Bash の一覧に居る: ${new RegExp(`\\s${pid}\\s`).test(ps)}`,
    );
  }
};
await report();
await Bun.sleep(60_000);
await report();
try {
  rmSync(root, { recursive: true, force: true });
} catch (e) {
  console.log(String(e));
}
process.exit(0);
