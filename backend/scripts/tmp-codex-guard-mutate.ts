// 一時: 守りを 1 つずつ壊して codex-guard-smoke.ts を流し、どの項目が落ちるかを見る。マージの前に消す。
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { run } from "../src/infra/proc/proc";

if (process.env["CI"] !== "true") throw new Error("ソースを書き換えるので、CI でだけ流す");
const dir = path.join(import.meta.dir, "..", "src", "infra", "agent", "codex");
type Edit = readonly [file: string, from: string, to: string];
type Mutation = { readonly name: string; readonly os: "both" | "mac" | "win"; readonly edits: readonly Edit[] };
const noCheck: Edit = [
  "launch.ts",
  'if (own.length === 0 || own.some((h) => h.trustStatus !== "trusted" || !h.enabled)) {',
  "if (false) {",
];
const noDefault: Edit = ["profile.ts", '    "-c",\n    `default_permissions=${toml(profileName)}`,\n', ""];
const noThreadProfile: Edit = ["thread.ts", "    ...(profile === undefined ? {} : { permissions: profile }),\n", ""];
const smoke = "../../../../scripts/codex-guard-smoke.ts";
const noUserDefault: Edit = [smoke, 'default_permissions = ":danger-full-access"\n', ""];
const rm = "  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });\n";
const diag = `
  const t0 = Date.now();
  const ps = async () => {
    const q = "Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and ($_.CommandLine -like '*tcg-*' -or $_.Name -match '^(codex|bash|sh|git|pwsh|powershell|bun|conhost)') } | ForEach-Object { \\"$($_.ProcessId) parent=$($_.ParentProcessId) $($_.CreationDate.ToString('HH:mm:ss')) $($_.Name) $($_.CommandLine)\\" }";
    console.log("DIAG pid " + process.pid + " now " + new Date().toISOString());
    for (const l of (await run("pwsh", ["-NoProfile", "-Command", q])).stdout.split("\\n")) console.log("DIAG " + l.slice(0, 400));
  };
  await ps();
  for (let i = 0; i < 60; i++) {
    try { rmSync(root, { recursive: true, force: true }); console.log("DIAG removed after " + (Date.now() - t0) + "ms, tries " + (i + 1)); break; }
    catch (e) { if (i % 10 === 0) console.log("DIAG " + String(e)); await Bun.sleep(500); }
  }
  await ps();
`;
const mutations: readonly Mutation[] = [
  { name: "f0 壊さず、利用者の設定から default_permissions を外す", os: "mac", edits: [noUserDefault] },
  {
    name: "f5 利用者の設定に default_permissions が無いときに、f1 と同じ壊し方",
    os: "mac",
    edits: [noUserDefault, noDefault],
  },
  { name: "x1 片づけの調べ(stop)", os: "win", edits: [[smoke, rm, diag]] },
  {
    name: "x2 片づけの調べ(kill)",
    os: "win",
    edits: [
      [smoke, rm, diag],
      [smoke, "    await p.stop(stopTimeout);\n", ""],
    ],
  },
];

const os = process.platform === "win32" ? "win" : "mac";
for (const m of mutations) {
  if (m.os !== "both" && m.os !== os) continue;
  const before = new Map(m.edits.map(([f]) => [f, readFileSync(path.join(dir, f), "utf8")]));
  try {
    for (const [f, from, to] of m.edits) {
      const text = readFileSync(path.join(dir, f), "utf8");
      if (text.split(from).length !== 2) throw new Error(`${m.name}: ${f} の置き換える所がちょうど 1 つでない`);
      writeFileSync(
        path.join(dir, f),
        text.replace(from, () => to),
      );
    }
    const r = await run(process.execPath, ["scripts/codex-guard-smoke.ts"], { cwd: path.join(import.meta.dir, "..") });
    console.log(`\n### ${m.name} (終了コード ${r.code})`);
    for (const l of r.stdout.split("\n")) if (/^(PASS|FAIL|DIAG)/.test(l)) console.log(l.slice(0, 500));
    console.log(`STDERR ${r.stderr.slice(-300)}`);
  } finally {
    for (const [f, text] of before) writeFileSync(path.join(dir, f), text);
  }
}
const diff = await run("git", ["status", "--porcelain", "--", dir]);
console.log(`\n元に戻っているか: ${diff.stdout === "" ? "はい" : diff.stdout}`);
