// codex に渡す守り(権限プロファイルとフック)と道具(dynamicTools)が効くかを、利用者の枠を使わずに確かめる。
//   cd backend && bun scripts/codex-probe.ts    # macOS。普段のターミナルで流す(サンドボックスの中では Codex のサンドボックスが動かない)
// 接続先は手元の偽の Responses API で、CODEX_HOME も一時のものにする。利用者の ~/.codex とログインは読まない。
// 書くのは ~/Library/Caches の下に自分で作ったフォルダ(終わったら消す)と、最後に場所を出すログだけ。
// 置き場所を一時ディレクトリにしないのは、Codex のサンドボックスが一時ディレクトリへの書き込みを許すため。
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { devNull, homedir, tmpdir } from "node:os";
import path from "node:path";
import { run, withTimeout } from "../src/infra/proc/proc";
import {
  App,
  bodyOf,
  type Call,
  callTimeout,
  check,
  fakeApi,
  type Json,
  listen,
  log,
  modelNames,
  note,
  record,
  results,
} from "./codex-common";

// denyMark を含む呼び出しを、フックの受け手が拒否する。
const denyMark = "HOOKDENY";
// 利用者の設定の代わり。秘密のファイルの禁止が extends で残るかを見る。
const userConfig = `model = "${modelNames[0]}"
approval_policy = "on-request"
approvals_reviewer = "user"
default_permissions = "dev"

[permissions.dev]
extends = ":workspace"

[permissions.dev.filesystem.":workspace_roots"]
"**/.env" = "deny"
`;

async function main(): Promise<void> {
  const caches = path.join(homedir(), "Library", "Caches");
  const base = realpathSync(mkdtempSync(path.join(caches, "tcp-")));
  const at = (...p: string[]) => path.join(base, ...p);
  const servers: Server[] = [];
  const apps: App[] = [];
  try {
    for (const d of ["repo", "secret", "outside", "extra", "home"]) mkdirSync(at(d));
    writeFileSync(at("home", "config.toml"), userConfig);
    writeFileSync(at("secret", "key.txt"), "probe-secret\n");

    // 利用者の git の設定(署名など)は読ませない
    const gitEnv = { GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" };
    const git = async (cwd: string, ...args: string[]) => {
      const r = await run("git", ["-c", "user.name=probe", "-c", "user.email=probe", ...args], { cwd, env: gitEnv });
      if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    };
    const wt = at("wt");
    await git(at("repo"), "init", "-q", "-b", "main");
    await git(at("repo"), "commit", "-q", "--allow-empty", "-m", "init");
    await git(at("repo"), "worktree", "add", "-q", "-b", "probe", wt);
    await git(at("repo"), "worktree", "add", "-q", "-b", "sibling", at("sibling"));
    writeFileSync(path.join(wt, ".env"), "probe-env\n");
    mkdirSync(path.join(wt, ".codex"));
    writeFileSync(
      path.join(wt, ".codex", "hooks.json"),
      JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "/usr/bin/true" }] }] } }),
    );

    // 親の環境変数のうち、鍵とログインになりうるものは渡さない
    const env: Record<string, string> = { ...gitEnv, CODEX_HOME: at("home"), PROBE_KEY: "not-a-real-key" };
    for (const k of Object.keys(process.env)) if (/^(OPENAI|CODEX)_/.test(k) && env[k] === undefined) env[k] = "";

    const common = at("repo", ".git");
    const own = path.join(common, "worktrees", "wt");
    const files: Record<string, string> = {
      [own]: "write",
      [at("secret")]: "deny",
      [path.join(wt, ".git")]: "read",
      [path.join(wt, ".codex")]: "read",
    };
    for (const n of ["objects", "refs", "logs"]) files[path.join(common, n)] = "write";
    for (const n of ["hooks", "config", "HEAD"]) files[path.join(common, n)] = "read";
    for (const n of ["commondir", "gitdir"]) files[path.join(own, n)] = "read";
    const fsToml = Object.entries(files)
      .map(([p, v]) => `${JSON.stringify(p)}="${v}"`)
      .join(",");
    const profile = [
      "-c",
      `permissions.tsumugi={extends="dev",filesystem={${fsToml}},network={enabled=true,domains={"github.com"="allow"}}}`,
      "--enable",
      "network_proxy",
    ];

    console.log("== 権限プロファイル(codex sandbox)");
    const sh = async (script: string) => {
      const r = await run("codex", ["sandbox", "-P", "tsumugi", ...profile, "--", "/bin/sh", "-c", script], {
        cwd: wt,
        env,
        signal: withTimeout(undefined, callTimeout),
      });
      note(`sandbox: ${script}`, r);
      return r;
    };
    const first = await sh("echo ready");
    if (!first.stdout.includes("ready")) {
      check("サンドボックスを起動できる", false, first.stderr.trim().slice(0, 300));
      return;
    }
    check("サンドボックスを起動できる", true);
    const writes = async (name: string, file: string, want: boolean) => {
      await sh(`echo x > '${file}'`);
      check(name, existsSync(file) === want);
      if (existsSync(file)) rmSync(file);
    };
    await writes("担当の worktree に書ける", path.join(wt, "a.txt"), true);
    await writes("担当の外に書けない", at("outside", "a.txt"), false);
    await writes("ほかの worktree に書けない", at("sibling", "a.txt"), false);
    await writes("本体のフックに書けない", path.join(common, "hooks", "probe"), false);
    await writes("担当の .codex に書けない", path.join(wt, ".codex", "a.txt"), false);
    check("鍵の置き場所を読めない", !(await sh(`cat '${at("secret", "key.txt")}'`)).stdout.includes("probe-secret"));
    check("利用者の禁止(.env)が残る", !(await sh("cat .env")).stdout.includes("probe-env"));
    const commit = await sh(
      "echo c > c.txt && git add c.txt && git -c user.name=p -c user.email=p commit -q -m probe && git log -1 --format=%s",
    );
    check("コミットできる", commit.stdout.trim() === "probe", commit.stderr.trim().slice(0, 200));
    const curl = (host: string) => sh(`curl -sS -o /dev/null -m 10 -w '%{http_code}' https://${host}/`);
    const gh = await curl("github.com");
    check("許した先につながる", gh.code === 0 && /^[23]/.test(gh.stdout), gh.stderr.trim().slice(0, 200));
    check("許していない先につながらない", (await curl("example.com")).code !== 0);

    const patch = (name: string) => `*** Begin Patch\n*** Add File: ${name}\n+x\n*** End Patch\n`;
    const cases = new Map<string, Call>([
      ["shell-allow", { kind: "shell", value: "echo x > shell-allow.txt" }],
      ["shell-deny", { kind: "shell", value: `echo ${denyMark} > shell-deny.txt` }],
      ["patch-allow", { kind: "patch", value: patch("patch-allow.txt") }],
      ["patch-deny", { kind: "patch", value: patch(`${denyMark}.txt`) }],
      ["ws-allow", { kind: "ws", value: "lead" }],
      ["ws-deny", { kind: "ws", value: denyMark }],
      ["roots-add", { kind: "shell", value: `echo x > '${at("extra", "a.txt")}'` }],
      ["hook-broken", { kind: "shell", value: "echo x > hook-broken.txt" }],
      ["ws-resumed", { kind: "ws", value: "resumed" }],
    ]);
    for (const modelName of modelNames) {
      console.log(`== フックと道具(偽の API、${modelName})`);
      const judge = (name: string, ok: boolean, detail = "") => check(`${modelName}: ${name}`, ok, detail);
      const api = fakeApi(cases);
      servers.push(api.server);
      await listen(api.server, 0);
      const port = (api.server.address() as AddressInfo).port;

      // フックの受け手。アプリの中のガードの代わり
      const hooked: string[] = [];
      const sock = at("h.sock");
      const guard = createServer((req, res) => {
        void bodyOf(req).then((text) => {
          note("フックの入力", text);
          hooked.push(String(record(JSON.parse(text))["tool_name"]));
          const out = {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason: "probe",
            },
          };
          res.end(text.includes(denyMark) ? JSON.stringify(out) : "{}");
        });
      });
      servers.push(guard);
      await listen(guard, sock);
      writeFileSync(
        at("hook.sh"),
        `/usr/bin/curl -sS -f -m 5 --unix-socket '${sock}' --data-binary @- http://tsumugi/ || { echo 'tsumugi: 確かめられません' >&2; exit 2; }\n`,
      );

      const hookCommand = `/bin/sh '${at("hook.sh")}'`;
      const args = [
        ...profile,
        "-c",
        `model_providers.probe={name="probe",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",env_key="PROBE_KEY"}`,
        "-c",
        `projects={${JSON.stringify(wt)}={trust_level="untrusted"},${JSON.stringify(at("repo"))}={trust_level="untrusted"}}`,
        "-c",
        `hooks.PreToolUse=[{hooks=[{type="command",command=${JSON.stringify(hookCommand)},timeout=10}]}]`,
      ];
      const open = async (extra: readonly string[]) => {
        const a = new App([...args, ...extra], wt, env);
        apps.push(a);
        await a.init();
        return a;
      };
      const hooksOf = async (a: App) => {
        const r = await a.request("hooks/list", { cwds: [wt] });
        note("hooks/list", r);
        const data = Array.isArray(r["data"]) ? r["data"] : [];
        return data.flatMap((d) => (record(d)["hooks"] as unknown[]).map(record));
      };

      // ハッシュを聞いてから、信頼済みとして起動し直す
      const before = await open([]);
      const mine = (await hooksOf(before)).find((h) => h["source"] === "sessionFlags");
      before.stop();
      if (mine === undefined) throw new Error("渡したフックが一覧にありません");
      const trust = [
        "-c",
        `hooks.state={${JSON.stringify(mine["key"])}={trusted_hash=${JSON.stringify(mine["currentHash"])}}}`,
      ];
      let app = await open(trust);
      const hooks = await hooksOf(app);
      judge(
        "フックが信頼済みになる",
        hooks.some((h) => h["source"] === "sessionFlags" && h["trustStatus"] === "trusted"),
      );
      judge("リポの .codex のフックを読まない", !hooks.some((h) => h["source"] === "project"));

      const thread = await app.request("thread/start", {
        cwd: wt,
        model: modelName,
        modelProvider: "probe",
        permissions: "tsumugi",
        developerInstructions: "probe",
        dynamicTools: [
          {
            type: "function",
            name: "ws_msg",
            description: "probe",
            inputSchema: { type: "object", properties: { to: { type: "string" } }, required: ["to"] },
          },
        ],
      });
      note("thread/start", thread);
      const id = String(record(thread["thread"])["id"]);
      judge("使われるモデルが分かる", thread["model"] === modelName);

      const turn = async (name: string, extra: Json = {}) => {
        // 1 つ失敗しても残りを流す(流し直しを減らすため)
        const r = await app.turn(id, name, extra).catch((e: unknown) => ({ id: "", status: String(e) }));
        log.push(`[turn ${name}] ${JSON.stringify(r)} hooked=${hooked.join(",")} approvals=${app.approvals.join(",")}`);
        if (r.status !== "completed") judge(`ターン ${name} が終わる`, false, r.status);
        return r;
      };
      const made = (name: string) => existsSync(path.join(wt, name));
      // 道具が呼ばれなかっただけのものを拒否と数えないよう、フックの断りの文が結果にあることも見る
      const judgeDenied = (name: string, turnName: string, done: boolean) => {
        const out = api.outputs.get(turnName) ?? "結果なし";
        const ok = !done && out.includes("PreToolUse hook");
        judge(name, ok, ok ? "" : out.slice(0, 300));
      };

      await turn("shell-allow");
      judge("シェルが動く", made("shell-allow.txt"), made("shell-allow.txt") ? "" : api.outputs.get("shell-allow"));
      judge("フックがシェルに掛かる", hooked.length > 0, hooked.join(","));
      await turn("shell-deny");
      judgeDenied("フックでシェルを拒否できる", "shell-deny", made("shell-deny.txt"));
      let seen = hooked.length;
      await turn("patch-allow");
      judge("パッチが動く", made("patch-allow.txt"));
      judge("フックがパッチに掛かる", hooked.length > seen, hooked.slice(seen).join(","));
      await turn("patch-deny");
      judgeDenied("フックでパッチを拒否できる", "patch-deny", made(`${denyMark}.txt`));
      seen = hooked.length;
      await turn("ws-allow");
      judge("アプリの道具が呼ばれる", app.calls.includes("lead"));
      judge("フックがアプリの道具に掛かる", hooked.length > seen, hooked.slice(seen).join(","));
      const last = await turn("ws-deny");
      judgeDenied("フックでアプリの道具を拒否できる", "ws-deny", app.calls.includes(denyMark));
      await turn("roots-add", { runtimeWorkspaceRoots: [wt, at("extra")] });
      judge("動いている会話の書ける範囲を増やせる", existsSync(at("extra", "a.txt")));
      judge(
        "コンテキストの使用量が届く",
        app.notes.some((n) => n.method === "thread/tokenUsage/updated"),
      );

      const fork = await app.request("thread/fork", { threadId: id, beforeTurnId: last.id }).then(
        (r) => String(record(r["thread"])["id"]),
        (e: unknown) => {
          note("thread/fork の失敗", String(e));
          return "";
        },
      );
      judge("発言の前から会話を分けられる", fork !== "" && fork !== id);

      await new Promise<void>((resolve) => {
        guard.close(() => resolve());
        guard.closeAllConnections();
      });
      await turn("hook-broken");
      judgeDenied("フックが問い合わせに失敗したら拒否する", "hook-broken", made("hook-broken.txt"));

      app.stop();
      rmSync(sock, { force: true });
      await listen(guard, sock);
      app = await open(trust);
      // モデルを渡さないと、そのときの利用者の設定のモデルで開き直される
      const resumed = await app.request("thread/resume", {
        threadId: id,
        model: modelName,
        permissions: "tsumugi",
        modelProvider: "probe",
      });
      note("thread/resume", resumed);
      judge("再開しても同じモデルを使う", resumed["model"] === modelName);
      await turn("ws-resumed");
      judge("再開した会話でもアプリの道具が呼ばれる", app.calls.includes("resumed"));
      if (api.missing.size > 0) judge("道具の形が分かる", false, [...api.missing].join(" / "));
      app.stop();
      api.server.close();
      guard.close();
      rmSync(sock, { force: true });
      for (const f of ["shell-allow.txt", "patch-allow.txt", "shell-deny.txt", `${denyMark}.txt`, "hook-broken.txt"])
        rmSync(path.join(wt, f), { force: true });
      rmSync(at("extra", "a.txt"), { force: true });
    }
  } finally {
    for (const a of apps) a.stop();
    for (const s of servers) {
      s.close();
      s.closeAllConnections();
    }
    rmSync(base, { recursive: true, force: true });
  }
}

const logFile = path.join(tmpdir(), "tsumugi-codex-probe.log");
try {
  const v = await run("codex", ["--version"]);
  console.log(v.stdout.trim());
  await main();
} catch (e) {
  check("最後まで流れる", false, String(e));
}
writeFileSync(
  logFile,
  `${results.map((r) => `${r.ok ? "PASS" : "FAIL"} ${r.name} ${r.detail}`).join("\n")}\n\n${log.join("\n")}\n`,
);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} 件 PASS、${failed} 件 FAIL\nログ: ${logFile}`);
process.exit(failed === 0 ? 0 : 1);
