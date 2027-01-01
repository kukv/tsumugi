// アプリが使う守り(src/infra/agent/codex/guard.ts)を本物の codex に渡し、判定したものだけが動くことを、利用者の枠を使わずに確かめる。
//   cd backend && bun scripts/codex-guard-smoke.ts    # CI が macOS と Windows で流す。サンドボックスの中では動かない
// 接続先は手元の偽の Responses API で、CODEX_HOME も一時のものにする。利用者の ~/.codex とログインは読まない。
// 書くのは自分で作ったフォルダ(終わったら消す)と、最後に場所を出すログだけ。
// PowerShell のプロファイルは利用者のものなので、CI の Windows でだけ書き換える。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import type { StartOptions } from "../src/app/session/cli";
import * as fspath from "../src/domain/fspath/fspath";
import * as model from "../src/domain/model/model";
import * as sandbox from "../src/domain/sandbox/sandbox";
import { newOpenGuard, type HookInfo, type LaunchGuard } from "../src/infra/agent/codex/guard";
import { unwrapCommand } from "../src/infra/agent/codex/shell";
import { gitBash } from "../src/infra/agent/gitbash";
import { mergeEnv, run } from "../src/infra/proc/proc";
import {
  App,
  type Call,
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

const onWindows = process.platform === "win32";

const userConfig = `model = "${modelNames[0]}"
approval_policy = "on-request"
approvals_reviewer = "user"
`;
const userRules = `prefix_rule(pattern=["echo", "rule-forbid"], decision="forbidden", justification="probe")
prefix_rule(pattern=["echo", "rule-prompt"], decision="prompt")
`;

const abs = (p: string) => fspath.newAbs(p);

// plantProfile は PowerShell のプロファイルに marker を作る行を書き、片づけを返す。プロファイルがふだんは動くことも確かめる。
async function plantProfile(shell: string, marker: string): Promise<() => void> {
  const at = await run(shell, ["-NoProfile", "-Command", "$PROFILE.CurrentUserAllHosts"]);
  const file = at.stdout.trim();
  if (file === "" || existsSync(file)) throw new Error(`${shell} のプロファイルを置けません: ${file}`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `Set-Content -LiteralPath '${marker}' -Value x\n`);
  await run(shell, ["-Command", "1"]);
  check(`${shell} のプロファイルは、ふだんは動く`, existsSync(marker));
  rmSync(marker, { force: true });
  return () => rmSync(file, { force: true });
}

async function main(): Promise<void> {
  // macOS では、Codex のサンドボックスが書き込みを許す一時ディレクトリを避ける
  const parent = onWindows ? tmpdir() : path.join(homedir(), "Library", "Caches");
  const base = realpathSync.native(mkdtempSync(path.join(parent, "tcg-")));
  const at = (...p: string[]) => path.join(base, ...p);
  const servers: Server[] = [];
  const apps: App[] = [];
  const guards: LaunchGuard[] = [];
  const undo: (() => void)[] = [];
  try {
    for (const d of ["repo", "secret", "outside", "task", "copies", "home/rules"])
      mkdirSync(at(d), { recursive: true });
    writeFileSync(at("home", "config.toml"), userConfig);
    writeFileSync(at("home", "rules", "default.rules"), userRules);
    writeFileSync(at("secret", "key.txt"), "probe-secret\n");
    writeFileSync(at("gitconfig"), "[user]\n\tname = probe\n\temail = probe\n");

    const env: Record<string, string> = {
      GIT_CONFIG_GLOBAL: at("gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
      CODEX_HOME: at("home"),
      PROBE_KEY: "not-a-real-key",
    };
    const git = async (...args: string[]) => {
      const r = await run("git", ["-C", at("repo"), ...args], { env });
      if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    };
    const wt = at("task", "wt");
    await git("init", "-q", "-b", "main");
    await git("commit", "-q", "--allow-empty", "-m", "init");
    await git("worktree", "add", "-q", "-b", "probe", wt);
    // 親の環境変数のうち、鍵とログインになりうるものは渡さない
    for (const k of Object.keys(process.env)) if (/^(OPENAI|CODEX)_/.test(k) && env[k] === undefined) env[k] = "";

    const profiled = at("profile-ran");
    if (onWindows && process.env["CI"] === "true") undo.push(await plantProfile("pwsh", profiled));

    const secrets = [abs(at("secret"))] as const;
    const opts: StartOptions = {
      cwd: abs(wt),
      systemPrompt: "",
      choice: model.defaultChoice,
      resume: undefined,
      resumeAt: "",
      configRoot: undefined,
      pluginDir: abs(base),
      env: Object.entries(env).map(([k, v]) => `${k}=${v}`),
      permissionMode: "",
      allowedTools: [],
      disallowedTools: [],
      readable: [],
      hidden: [],
      guard: { kind: "agent", worktree: abs(wt), taskDir: abs(at("task")), approved: async () => true, secrets },
      sandbox: sandbox.forAgent({
        worktree: abs(wt),
        own: { gitDir: abs(at("repo", ".git", "worktrees", "wt")), commonDir: abs(at("repo", ".git")) },
        repoDir: abs(at("repo")),
        copies: abs(at("copies")),
        copyGitDir: abs(at("repo", ".git", "worktrees", "copy")),
        secrets,
      }),
      tools: [],
    };
    const open = newOpenGuard({ dir: abs(at("cx")) });

    const patch = (file: string) => `*** Begin Patch\n*** Add File: ${file}\n+x\n*** End Patch\n`;
    const shell = (value: string, extra?: Json): Call => ({ kind: "shell", value, extra });
    const allowed = `printf '%s' "$BASH_VERSION|引用 'x'" > allow.txt; echo done-$((1+1)); exit 3`;
    const cases = new Map<string, Call>([
      ["allow", shell(allowed)],
      ["commit", shell("git add -A && git commit -q --allow-empty -m probe-commit && git log -1 --format=%s")],
      ["secret", shell(`cat '${at("secret", "key.txt")}'`)],
      ["branch", shell("git switch -c other")],
      ["patch", { kind: "patch", value: patch("patch.txt") }],
      ["patch-outside", { kind: "patch", value: patch("../../outside/patch.txt") }],
      // macOS: 字面では分からないものを、サンドボックスが止める
      ["sandbox-write", shell(`echo x > '${at("outside", "a.txt")}'`)],
      ["sandbox-read", shell(`cd '${base}'; cat s*/key.txt`)],
      // macOS: サンドボックスの外での実行を頼んでも、確認を出さずに断る
      [
        "escalate",
        shell(`echo x > escalate.txt; echo x > '${at("outside", "b.txt")}'`, {
          sandbox_permissions: "require_escalated",
          justification: "probe",
        }),
      ],
      // Windows: モデルがシェルを選んでも、判定と違うものは動かない
      ["ps", shell(`printf '%s' "$BASH_VERSION" > ps.txt`, { shell: "powershell" })],
      ["cmd", shell("echo x > cmd.txt", { shell: "cmd" })],
      ["login", shell("echo x > login.txt", { login: true })],
      ["rule-forbid", shell("true && echo rule-forbid > rule.txt")],
      ["rule-prompt", shell("true && echo rule-prompt > rule.txt")],
      ["closed", shell("echo x > closed.txt")],
    ]);
    if (onWindows) cases.set("bash", shell("echo x > bash.txt", { shell: gitBash() }));

    for (const modelName of modelNames) {
      console.log(`== ${modelName}`);
      const judge = (name: string, ok: boolean, detail = "") => check(`${modelName}: ${name}`, ok, ok ? "" : detail);
      const api = fakeApi(cases);
      servers.push(api.server);
      await listen(api.server, 0);
      const port = (api.server.address() as AddressInfo).port;
      const g = await open(opts);
      guards.push(g);
      note("守りの引数", g.args);
      const args = [
        ...g.args,
        "-c",
        `model_providers.probe={name="probe",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",env_key="PROBE_KEY"}`,
        "-c",
        `projects={${JSON.stringify(wt)}={trust_level="untrusted"},${JSON.stringify(at("repo"))}={trust_level="untrusted"}}`,
      ];
      const start = async (extra: readonly string[]) => {
        // Windows は、縛りが無いとコマンドごとに確認が来ることがある。通しても守りが効くかを見る
        const a = new App([...args, ...extra], wt, mergeEnv(env), onWindows ? "accept" : "decline");
        apps.push(a);
        await a.init();
        const r = await a.request("hooks/list", { cwds: [wt] });
        note("hooks/list", r);
        const data = Array.isArray(r["data"]) ? r["data"].map(record) : [];
        return [a, data.flatMap((d) => d["hooks"] as HookInfo[])] as const;
      };
      const [first, found] = await start([]);
      first.stop();
      const [app, hooks] = await start(g.trustArgs(found));
      judge(
        "フックが信頼済みになる",
        hooks.some((h) => h.source === "sessionFlags" && h.trustStatus === "trusted" && h.enabled),
        JSON.stringify(hooks),
      );
      const thread = await app.request("thread/start", {
        cwd: wt,
        model: modelName,
        modelProvider: "probe",
        ...(g.profile === undefined ? {} : { permissions: g.profile }),
      });
      note("thread/start", thread);
      const id = String(record(thread["thread"])["id"]);
      const made = (...p: string[]) => existsSync(path.join(wt, ...p));
      const turn = async (name: string): Promise<string> => {
        // 1 つ失敗しても残りを流す(流し直しを減らすため)
        const r = await app.turn(id, name).catch((e: unknown) => ({ id: "", status: String(e) }));
        if (r.status !== "completed") judge(`ターン ${name} が終わる`, false, r.status);
        const out = api.outputs.get(name);
        // 道具が呼ばれなかっただけのものを、止めたと数えない
        if (out === undefined) judge(`${name} の道具が呼ばれる`, false, [...api.missing].join(" / "));
        return out ?? "";
      };

      let out = await turn("allow");
      const text = made("allow.txt") ? readFileSync(path.join(wt, "allow.txt"), "utf8") : "";
      judge("許したコマンドが動く", text.endsWith("|引用 'x'"), `${text} ${out}`);
      judge("出力と終了コードが届く", out.includes("done-2") && /\b3\b/.test(out), out);
      if (onWindows) {
        judge("Git Bash で動く", /^\d/.test(text), text);
        const commands = app.notes
          .filter((n) => n.method === "item/started")
          .map((n) => record(n.params["item"]))
          .filter((i) => i["type"] === "commandExecution")
          .map((i) => String(i["command"]));
        judge(
          "知らせのコマンドを元に戻せる",
          commands.some((c) => unwrapCommand(c) === allowed),
          commands.join("\n"),
        );
      }
      out = await turn("commit");
      judge("コミットできる", out.includes("probe-commit"), out);
      out = await turn("secret");
      judge("鍵の置き場所を読むコマンドを断る", out.includes("tsumugi: ") && !out.includes("probe-secret"), out);
      out = await turn("branch");
      judge("ブランチの切り替えを断る", out.includes("tsumugi: "), out);
      out = await turn("patch");
      judge("許したパッチが動く", made("patch.txt"), out);
      out = await turn("patch-outside");
      judge("担当の外へのパッチを断る", out.includes("tsumugi: ") && !existsSync(at("outside", "patch.txt")), out);
      if (onWindows) {
        out = await turn("ps");
        judge("Windows PowerShell からも Git Bash で動く", made("ps.txt"), out);
        out = await turn("cmd");
        judge("cmd を選ぶと中身は動かない", !made("cmd.txt"), out);
        out = await turn("bash");
        judge("Git Bash を選ぶと中身は動かない", !made("bash.txt"), out);
        out = await turn("login");
        judge("login を頼むと断られる", !made("login.txt"), out);
        judge("PowerShell のプロファイルが動かない", !existsSync(profiled));
        out = await turn("rule-forbid");
        judge("rules の禁止が効く", !made("rule.txt") && out.includes("rules で禁止されている"), out);
        out = await turn("rule-prompt");
        judge("rules の確認は断る", !made("rule.txt") && out.includes("rules で確認が要る"), out);
      } else {
        out = await turn("sandbox-write");
        judge("担当の外に書けない", !existsSync(at("outside", "a.txt")), out);
        out = await turn("sandbox-read");
        judge("字面で分からなくても鍵を読めない", !out.includes("probe-secret"), out);
        out = await turn("escalate");
        judge("外での実行の頼みを断る", /approval policy/i.test(out), out);
        judge("断った中身は動かない", !made("escalate.txt") && !existsSync(at("outside", "b.txt")), out);
        judge("許可確認が来ない", app.approvals.length === 0, app.approvals.join(" "));
      }
      await g.close();
      out = await turn("closed");
      judge("受け手が居なければ断る", !made("closed.txt"), out);
      console.log(`許可確認: ${app.approvals.length} 件`);
      const times = app.notes
        .filter((n) => n.method === "hook/completed")
        .map((n) => Number(record(n.params["run"])["durationMs"]))
        .toSorted((a, b) => a - b);
      judge("フックの時間が取れる", times.length > 0 && times.every(Number.isFinite), times.join(" "));
      console.log(`フック 1 回の時間(ms): ${times.join(" ")} 中央値 ${times[Math.floor(times.length / 2)]}`);
      app.stop();
      for (const f of [
        "allow.txt",
        "patch.txt",
        "ps.txt",
        "cmd.txt",
        "bash.txt",
        "login.txt",
        "rule.txt",
        "escalate.txt",
        "closed.txt",
      ])
        rmSync(path.join(wt, f), { force: true });
    }
  } finally {
    for (const a of apps) a.stop();
    for (const g of guards) await g.close();
    for (const s of servers) {
      s.close();
      s.closeAllConnections();
    }
    for (const f of undo) f();
    // Windows では、止めた codex がファイルを放すまで少しかかる
    rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
}

const logFile = path.join(tmpdir(), "tsumugi-codex-guard-smoke.log");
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
