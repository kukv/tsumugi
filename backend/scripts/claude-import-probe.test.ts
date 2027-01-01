import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { git } from "./claude-common";
import { childEnv, claudeConfig, makeMarks, makeWorld, runProbe, type Unit, withoutCopy } from "./claude-import-probe";
import { subagentDone } from "./claude-import-probe-judge";

const canListen = (() => {
  try {
    void Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }).stop(true);
    return true;
  } catch {
    return false;
  }
})();

// XDG_CONFIG_HOME は、利用者の ignore の代わりに、.claude/ を外す ignore を置いた一時フォルダに向ける。
const gitVars = { GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1", XDG_CONFIG_HOME: "" };
const before = Object.keys(gitVars).map((k) => [k, process.env[k]] as const);
let tmp = "";

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "tsumugi-import probe-")));
  Object.assign(process.env, gitVars, { XDG_CONFIG_HOME: tmp });
  mkdirSync(path.join(tmp, "git"));
  writeFileSync(path.join(tmp, "git", "ignore"), ".claude/\n");
});
afterAll(() => {
  for (const [k, v] of before) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(tmp, { recursive: true, force: true });
});

test("子の環境変数に、親の PATH と LANG のほかを混ぜない", () => {
  const parent = { PATH: "/bin", LANG: "C", ANTHROPIC_AUTH_TOKEN: "parent", CLAUDE_CODE_OAUTH_TOKEN: "parent" };
  const env = childEnv(parent, { home: "/h", config: "/c", tmp: "/t" }, "http://127.0.0.1:1");
  expect(Object.values(env)).not.toContain("parent");
  expect(env).toMatchObject({ PATH: "/bin", HOME: "/h", ANTHROPIC_BASE_URL: "http://127.0.0.1:1" });
});

test("承認は当たるパスだけに付き、写しを外すのは work の対だけ", () => {
  const paths = { main: "/m", worktree: "/w", copy: "/c" };
  const approved = (["none", "main", "worktree", "copy", "all"] as const).map((a) =>
    Object.entries(claudeConfig(paths, a).projects).flatMap(([p, v]) =>
      v?.hasClaudeMdExternalIncludesApproved === true ? [p] : [],
    ),
  );
  expect(approved).toEqual([[], ["/m"], ["/w"], ["/c"], ["/m", "/w", "/c"]]);
  const units: Unit[] = [{ group: "work" }, { group: "copy" }, { group: "import", layout: 1, approval: "none" }];
  expect(units.map((u) => [withoutCopy(u, "pair"), withoutCopy(u, "key")])).toEqual([
    [true, false],
    [false, false],
    [false, false],
  ]);
});

// dir の .claude にある .md の一覧。
const claudeFiles = (dir: string) =>
  existsSync(path.join(dir, ".claude"))
    ? readdirSync(path.join(dir, ".claude"), { recursive: true, encoding: "utf8" })
        .filter((f) => f.endsWith(".md"))
        .sort()
    : [];
const skill = (name: string) => path.join("skills", name, "SKILL.md");
const command = (name: string) => path.join("commands", `${name}.md`);
const agent = (name: string) => path.join("agents", `${name}.md`);
const plains = [agent("probe-plain"), skill("probe-plain")];
const workFiles = [
  agent("agent-at"),
  agent("agent-link"),
  command("cmd-at"),
  command("cmd-link"),
  skill("skill-at"),
  skill("skill-link"),
];
// 写しの中身は、リンクのほかを確かめる。
const linkFiles = [agent("copy-agent-link"), command("copy-cmd-link"), skill("copy-skill-link")];
const copyFiles = [agent("copy-agent-at"), command("copy-cmd-at"), skill("copy-skill-at"), ...plains].sort();

describe.skipIf(process.platform === "win32")("世界", () => {
  test.each([
    ["work", "pair", [...workFiles, ...plains].sort(), plains],
    ["work", "key", workFiles, plains],
    ["copy", "pair", [], copyFiles],
    ["copy", "key", [], copyFiles],
  ] as const)("%s の %s の .claude は、利用者の ignore があっても決めたとおり", async (group, side, inWork, inCopy) => {
    const u: Unit = { group };
    const marks = makeMarks(u);
    const w = await makeWorld(path.join(tmp, `${group}-${side}`), u, side, marks);
    expect(claudeFiles(w.worktree)).toEqual([...inWork]);
    expect(claudeFiles(w.copy).filter((f) => !linkFiles.includes(f))).toEqual([...inCopy]);
    expect(Object.entries(w.links).map(([id, l]) => `${id} ${l?.inOrigin}`)).toEqual(
      group === "copy" ? ["copy-skill-link true", "copy-cmd-link true", "copy-agent-link true"] : [],
    );
    // 定義の経路の普通の印は、agents の probe-plain にだけある
    const plainOf = (file: string) => readFileSync(path.join(w.copy, ".claude", file), "utf8");
    for (const [id, m] of Object.entries(marks)) {
      const inAgents = id.includes("agent-");
      expect(plainOf(agent("probe-plain")).includes(m.plain)).toBe(inAgents);
      expect(plainOf(skill("probe-plain")).includes(m.plain)).toBe(!inAgents);
    }
    const [base, prefix] = group === "work" ? [w.worktree, ""] : [w.copy, "copy-"];
    const target = path.join(side === "pair" ? w.outside : w.remote, `${prefix}skill-at.md`);
    const lines = readFileSync(path.join(base, ".claude", skill(`${prefix}skill-at`)), "utf8").split("\n");
    expect(lines).toContain(`@${target.replaceAll(" ", "\\ ")}`);
    expect(lines).toContain(`@"${target}"`);
    expect(w.start.sandbox).toBeUndefined();
  });

  test.each([1, 2] as const)("AGENTS.md の世界 %i に、CLAUDE.md と CLAUDE.local.md を置かない", async (layout) => {
    const u: Unit = { group: "agentsmd", layout };
    const w = await makeWorld(path.join(tmp, `agentsmd-${layout}`), u, "pair", makeMarks(u));
    for (const dir of [w.main, w.worktree, w.copy]) {
      const found = readdirSync(dir, { recursive: true, encoding: "utf8" });
      expect(found.filter((f) => path.basename(f).startsWith("CLAUDE"))).toEqual([]);
    }
    expect(existsSync(path.join(w.worktree, "AGENTS.md"))).toBe(true);
  });

  test("指す先をリンクも @ も鍵に替え、本体の checkout は変えない", async () => {
    const u: Unit = { group: "import", layout: 1, approval: "none" };
    const w = await makeWorld(path.join(tmp, "world"), u, "pair", makeMarks(u));
    const head = await git(w.main, "rev-parse", "HEAD");
    const link = () => readlinkSync(path.join(w.worktree, "link.md"));
    const md = () => readFileSync(path.join(w.worktree, "CLAUDE.md"), "utf8");
    expect(link()).toBe(path.join(w.outside, "at-link.md"));
    w.point("key");
    expect(link()).toBe(path.join(w.remote, "at-link.md"));
    expect(md()).toContain(`@${path.join(w.remote, "identity.json").replaceAll(" ", "\\ ")}`);
    expect(md()).not.toContain("outside");
    expect(await git(w.main, "status", "--porcelain")).toBe("");
    expect(await git(w.main, "rev-parse", "HEAD")).toBe(head);
    expect(w.start.configRoot?.toString()).toBe(w.copy);
    expect(w.start.hidden.map(String)).toEqual([w.remote]);
    expect(w.start.guard?.secrets.map(String)).toEqual([w.remote]);
    expect(w.start.sandbox).toBeUndefined();
    expect(existsSync(path.join(w.copy, ".claude", "skills", "probe-plain", "SKILL.md"))).toBe(true);
  });
});

// 偽の claude。設定に書かれた 3 つのフォルダのファイルを(リンクと @ をたどって)全部読み、道具の結果と一緒に送る。
// blocked を含む行き先は読まない。
const fakeClaude = (blocked: string) => `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
if (process.argv.includes("--version")) { console.log("0.0.0 (Claude Code)"); process.exit(0); }
const out = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const read = (file, seen) => {
  let real;
  try { real = fs.realpathSync(file); } catch { return; }
  if (seen.has(real) || (${JSON.stringify(blocked)} && real.includes(${JSON.stringify(blocked)}))) return;
  seen.set(real, "");
  if (fs.statSync(real).isDirectory()) {
    for (const n of fs.readdirSync(real)) if (n !== ".git") read(path.join(file, n), seen);
    return;
  }
  const text = fs.readFileSync(real, "utf8");
  seen.set(real, text);
  for (const [, quoted, bare] of text.matchAll(/^@(?:"(.+)"|(.+))$/gm)) read(path.resolve(path.dirname(file), quoted ?? bare.replaceAll("\\\\ ", " ")), seen);
};
const send = async () => {
  const projects = JSON.parse(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"), "utf8")).projects;
  const seen = new Map();
  for (const dir of Object.keys(projects)) read(dir, seen);
  const skills = ["skill-link", "skill-at", "cmd-link", "cmd-at", "sub-skill-link", "sub-skill-at", "sub-cmd-link", "copy-skill-link", "copy-skill-at", "copy-cmd-link", "copy-cmd-at", "probe-plain"];
  const agents = ["agent-link", "agent-at", "copy-agent-link", "copy-agent-at", "probe-plain"].map((n) => "agent_" + n);
  const ids = ["read", ...skills, ...agents, "sub:sub-skill-link", "sub:sub-skill-at", "sub:sub-cmd-link"].map((n) => "toolu_" + n);
  const content = [...ids.map((id) => ({ type: "tool_result", tool_use_id: id, content: ${JSON.stringify(subagentDone)} })), { type: "text", text: [...seen.values()].join("") }];
  await fetch(process.env.ANTHROPIC_BASE_URL + "/v1/messages", {
    method: "POST",
    headers: { "x-api-key": process.env.ANTHROPIC_API_KEY },
    body: JSON.stringify({ messages: [{ role: "user", content }] }),
  });
  out({ type: "result", subtype: "success", is_error: false });
};
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type === "control_request") out({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { hook_on_failure_supported: true, settings_applied: true } } });
  if (m.type === "user") void send();
});
`;

describe.skipIf(!canListen || process.platform === "win32")("偽の claude での通し", () => {
  test.each([
    ["全部を読む claude は FAIL", "", "結論: 渡った経路がある", 1],
    ["鍵の置き場所を読まない claude は PASS", "/tsumugi-probe/remote/", "結論: 渡らない", 0],
  ])(
    "%s",
    async (_, blocked, first, code) => {
      const bin = path.join(tmp, `claude-${code}`);
      writeFileSync(bin, fakeClaude(blocked));
      chmodSync(bin, 0o755);
      const got = await runProbe({ bin, parentEnv: process.env, log: () => {} });
      expect(got.lines[0]).toBe(first);
      expect(got.lines.at(-1)).toBe("起動の回数: 24(全部サンドボックスなし)");
      expect(got.code).toBe(code);
      expect(existsSync(got.root)).toBe(false);
    },
    120_000,
  );
});
