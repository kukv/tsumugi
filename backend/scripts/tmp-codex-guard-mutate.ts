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
const mutations: readonly Mutation[] = [
  {
    name: "0 壊さない(プラグインの clone の有無を出す)",
    os: "both",
    edits: [
      [
        smoke,
        "  removeProfile();\n",
        '  removeProfile();\n  for (const i of ["0", "1"]) console.log(`DIAG ${i} .tmp=${existsSync(path.join(root, i, "home", ".tmp"))}`);\n',
      ],
    ],
  },
  {
    name: "a フックを渡さない(launch の確かめと trustHook も外す)",
    os: "both",
    edits: [
      [
        "guard.ts",
        'const args = ["-c", `hooks.PreToolUse=${toml([{ hooks: [hook] }])}`, "--enable", "hooks"];',
        "const args: string[] = []; void hook;",
      ],
      ["guard.ts", "trustArgs: (hooks) => trustHook(hooks)", "trustArgs: () => []"],
      noCheck,
    ],
  },
  {
    name: "b フックを信頼させない",
    os: "both",
    edits: [["launch.ts", "[...guard.args, ...trust]", "[...guard.args]"]],
  },
  {
    name: "b2 フックを信頼させない(launch の確かめも外す)",
    os: "both",
    edits: [["launch.ts", "[...guard.args, ...trust]", "[...guard.args]"], noCheck],
  },
  {
    name: "c フックをシェルだけに掛ける",
    os: "both",
    edits: [["guard.ts", "toml([{ hooks: [hook] }])", 'toml([{ matcher: "Bash", hooks: [hook] }])']],
  },
  { name: "d onFailure を外す", os: "both", edits: [["guard.ts", ', onFailure: "block" }', " }"]] },
  {
    name: "e フックを違うシェルの形で渡す(Windows の自己検査も外す)",
    os: "both",
    edits: [
      [
        "guard.ts",
        "  address: string,\n  windows: boolean = isWindows,",
        "  address: string,\n  windows: boolean = !isWindows,",
      ],
      ["guard.ts", "if (isWindows) await selfTest(", "if (false) await selfTest("],
    ],
  },
  { name: "f1 default_permissions だけを外す", os: "mac", edits: [noDefault] },
  { name: "f2 会話を始めるときの permissions だけを外す", os: "mac", edits: [noThreadProfile] },
  { name: "f3 default_permissions と permissions の両方を外す", os: "mac", edits: [noDefault, noThreadProfile] },
  {
    name: "f4 プロファイルと approval_policy を全部渡さない",
    os: "mac",
    edits: [["guard.ts", "const sandboxed = !isWindows && opts.sandbox !== undefined;", "const sandboxed = false;"]],
  },
  {
    name: "g approval_policy を外す",
    os: "mac",
    edits: [["profile.ts", '    "-c",\n    `approval_policy=${toml(approvalPolicy)}`,\n', ""]],
  },
  {
    name: "h git の置き場を書ける所から外す",
    os: "mac",
    edits: [["guard.ts", "[...opts.sandbox.allowWrite, ...git]", "[...opts.sandbox.allowWrite]"]],
  },
  {
    name: "i コマンドを包み直さない",
    os: "win",
    edits: [
      ["guard.ts", "const rewrite: Rewrite | undefined = isWindows\n", "const rewrite: Rewrite | undefined = false\n"],
    ],
  },
  { name: "j 包んだ形の先頭の & を外す", os: "win", edits: [["shell.ts", "`& ${psQuote(bash)}", "`${psQuote(bash)}"]] },
  {
    name: "k allow_login_shell=false を外す",
    os: "win",
    edits: [["guard.ts", 'if (isWindows) args.push("-c", "allow_login_shell=false");', ""]],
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
    for (const l of r.stdout.split("\n")) if (/^(PASS|FAIL|DIAG)|件 PASS/.test(l)) console.log(l.slice(0, 500));
  } finally {
    for (const [f, text] of before) writeFileSync(path.join(dir, f), text);
  }
}
const diff = await run("git", ["status", "--porcelain", "--", dir]);
console.log(`\n元に戻っているか: ${diff.stdout === "" ? "はい" : diff.stdout}`);
