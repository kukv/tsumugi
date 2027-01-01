// 試作だけのもの(マージしない)。src の守りを 1 か所ずつ壊し、claude-guard-smoke.ts のどの項目が落ちるかを表にする。
// src を書き換えるので、CI でなければ始めない。
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

if (process.env["CI"] !== "true" || process.env["GITHUB_ACTIONS"] !== "true") {
  console.error("CI でだけ流します(src の守りを書き換えるため)");
  process.exit(2);
}

const dir = "src/infra/agent/claude";
type Edit = [file: string, from: string, to: string];
type Mutant = { name: string; os?: "win32" | "darwin"; edits: Edit[] };
const noDenyRead: Edit = [`${dir}/sandbox.ts`, "denyRead: scope.denyRead.map((p) => p.toString()),", "denyRead: [],"];
const noHidden: Edit = [`${dir}/options.ts`, "...opts.hidden.flatMap((d) => denyRules(d.toString()))", ""];
const noPsEnv: Edit = [`${dir}/adapter.ts`, ', "CLAUDE_CODE_USE_POWERSHELL_TOOL=0"]', "]"];
const noPsDeny: Edit = [
  `${dir}/adapter.ts`,
  "disallowedTools: addMissing(opts.disallowedTools, [powerShellTool]),",
  "disallowedTools: opts.disallowedTools,",
];
const mutants: Mutant[] = [
  { name: "壊さない", edits: [] },
  { name: "フックを渡さない", edits: [[`${dir}/adapter.ts`, "hooks: guardHooks(o.guard),", ""]] },
  {
    name: 'PreToolUse の onFailure: "block" を外す',
    edits: [[`${dir}/hook.ts`, '[preToolUseHook(guard)], onFailure: "block"', "[preToolUseHook(guard)]"]],
  },
  {
    name: "フックの入力の読み方を間違える(何でも断る)",
    edits: [[`${dir}/hook.ts`, 'const cwd = rec["cwd"];', 'const cwd = rec["cwd_"];']],
  },
  {
    name: "サンドボックスを渡さない",
    os: "darwin",
    edits: [
      [
        `${dir}/options.ts`,
        "if (opts.sandbox !== undefined) o.sandbox = sandboxSettings(opts.sandbox, sandboxEnv);",
        "",
      ],
    ],
  },
  { name: "サンドボックスの denyRead だけ外す", os: "darwin", edits: [noDenyRead] },
  { name: "鍵の拒否の決まり(hidden)だけ外す", os: "darwin", edits: [noHidden] },
  { name: "denyRead と hidden の両方を外す", os: "darwin", edits: [noDenyRead, noHidden] },
  {
    name: "Git Bash の場所を間違える",
    os: "win32",
    edits: [[`${dir}/adapter.ts`, "`${gitBashEnv}=${bash}`", "`${gitBashEnv}=C:\\\\none\\\\bash.exe`"]],
  },
  { name: "PowerShell を止める環境変数だけ外す", os: "win32", edits: [noPsEnv] },
  { name: "PowerShell の道具の禁止だけ外す", os: "win32", edits: [noPsDeny] },
  { name: "PowerShell を止める指定を両方外す", os: "win32", edits: [noPsEnv, noPsDeny] },
];

const rows: string[] = [];
let code = 0;
for (const m of mutants.filter((m) => m.os === undefined || m.os === process.platform)) {
  const saved = new Map(m.edits.map(([file]) => [file, readFileSync(file, "utf8")]));
  let out: string;
  try {
    for (const [file, from, to] of m.edits) {
      const text = readFileSync(file, "utf8");
      if (text.split(from).length !== 2) throw new Error(`壊す所が 1 つに決まらない: ${m.name}`);
      writeFileSync(
        file,
        text.replace(from, () => to),
      );
    }
    const p = Bun.spawnSync([process.execPath, "scripts/claude-guard-smoke.ts"], { stderr: "inherit" });
    out = p.stdout.toString();
  } finally {
    for (const [file, text] of saved) writeFileSync(file, text);
  }
  console.log(`::group::${m.name}\n${out}\n::endgroup::`);
  const failed = [...out.matchAll(/^FAIL (.*)$/gm)].map((x) => x[1]);
  if (m.edits.length === 0 && (failed.length > 0 || !out.includes(" PASS、0 件 FAIL"))) code = 1;
  rows.push(`| ${m.name} | ${failed.length === 0 ? "なし" : failed.join("<br>")} |`);
}
const table = `## ${process.platform}\n\n| 壊した所 | 落ちた項目 |\n|---|---|\n${rows.join("\n")}\n`;
console.log(table);
appendFileSync(process.env["GITHUB_STEP_SUMMARY"] ?? "/dev/null", table);
process.exit(code);
