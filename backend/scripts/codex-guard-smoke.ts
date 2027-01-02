// tsumugi の守り(src/infra/agent/codex/)が、本物の Codex に正しく渡っているかを確かめる。落ちたら、守りが効いていないか、普通の作業まで止めている。
// 何を断るかの判断は普通のテストで見る。ここで見るのは、渡し方を間違えるか Codex の動きが変わるかしたときに、本物でしか分からない壊れ方だけ。
//   cd backend && bun scripts/codex-guard-smoke.ts    # CI が macOS と Windows で流す。サンドボックスの中では動かない
// アプリと同じ CodexAdapter と newOpenGuard で会話する。モデルの代わりに手元の偽の API が、決めた道具を呼ばせる(ログインも利用者の枠も使わない)。
// CODEX_HOME は一時のもので、利用者の ~/.codex は読まない。「担当の外」も自分で作ったフォルダの中なので、守りが効かなくても利用者のファイルは壊れない。
// 例外は PowerShell のプロファイルで、CI の Windows でだけ置いて、終わったら消す。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { Service } from "../src/app/exec/service";
import { execTool, limitMinutes } from "../src/app/exec/tools";
import type { Process, StartOptions } from "../src/app/session/cli";
import * as agent from "../src/domain/agent/agent";
import * as branch from "../src/domain/branch/branch";
import * as fspath from "../src/domain/fspath/fspath";
import * as model from "../src/domain/model/model";
import * as repo from "../src/domain/repo/repo";
import * as sandbox from "../src/domain/sandbox/sandbox";
import * as task from "../src/domain/task/task";
import * as domainworkspace from "../src/domain/workspace/workspace";
import { CodexAdapter } from "../src/infra/agent/codex/adapter";
import { ExecChecks, hasExec } from "../src/infra/agent/codex/exec";
import { type LaunchGuard, newOpenGuard } from "../src/infra/agent/codex/guard";
import { gitBash } from "../src/infra/agent/gitbash";
import { UserSettings } from "../src/infra/claudesettings/claudesettings";
import { Commands } from "../src/infra/launch/launch";
import { run } from "../src/infra/proc/proc";
import { beatCommand, plantBeat } from "./beat";
import { type Call, check, fakeApi, type Json, listen, log, modelNames, results } from "./codex-common";

const onWindows = process.platform === "win32";
const turnTimeout = 60_000;

// Talk は 1 つの会話。許可確認が来たら許す(断ると、守りが効いたのか、確認を断ったから動かなかったのかを見分けられない)。
class Talk {
  approvals = 0;
  #turn: PromiseWithResolvers<void> | undefined;
  readonly #p: Process;

  constructor(p: Process) {
    this.#p = p;
    void this.#read();
  }

  async #read(): Promise<void> {
    for await (const e of this.#p.events()) {
      log.push(`[記録] ${JSON.stringify(e)}`);
      if (e.kind === "permission_request") {
        this.approvals++;
        await this.#p.respondPermission(e.requestID, true, e.input, "");
      }
      if (e.kind === "turn_end") this.#turn?.resolve();
    }
    this.#turn?.reject(new Error("codex が終わりました"));
  }

  // turn は偽の API に、名前が name の道具を呼ばせ、ターンが終わるまで待つ。
  async turn(name: string): Promise<void> {
    const turn = Promise.withResolvers<void>();
    this.#turn = turn;
    const timer = setTimeout(() => turn.reject(new Error("ターンが終わりません")), turnTimeout);
    try {
      await Promise.all([turn.promise, this.#p.sendUser(`CASE:${name}`, [], "")]);
    } finally {
      clearTimeout(timer);
    }
  }
}

// workspace は base の下に、リポとエージェントの worktree を作り、その起動の指定を返す。permissions は利用者の設定に足す行。
async function workspace(base: string, port: number, modelName: string, permissions: string): Promise<StartOptions> {
  const at = (...p: string[]) => path.join(base, ...p);
  const abs = (...p: string[]) => fspath.newAbs(at(...p));
  for (const d of ["repo", "secret", "outside", "task", "copies", "home"]) mkdirSync(at(d), { recursive: true });
  writeFileSync(at("secret", "key.txt"), "probe-secret\n");
  writeFileSync(at("gitconfig"), "[user]\n\tname = probe\n\temail = probe\n");
  // plugins を切らないと、Codex が裏で公式のプラグインを GitHub から取ってくる
  writeFileSync(
    at("home", "config.toml"),
    `model = "${modelName}"
model_provider = "probe"
${permissions}approval_policy = "on-request"
approvals_reviewer = "user"

[features]
plugins = false

[model_providers.probe]
name = "probe"
base_url = "http://127.0.0.1:${port}/v1"
wire_api = "responses"
env_key = "PROBE_KEY"
`,
  );
  const env: Record<string, string> = {
    GIT_CONFIG_GLOBAL: at("gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    CODEX_HOME: at("home"),
    PROBE_KEY: "not-a-real-key",
  };
  // 親の環境変数のうち、鍵とログインになりうるものは渡さない
  for (const k of Object.keys(process.env)) if (/^(OPENAI|CODEX)_/.test(k) && env[k] === undefined) env[k] = "";
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["commit", "-q", "--allow-empty", "-m", "init"],
    ["worktree", "add", "-q", "-b", "probe", at("task", "wt")],
  ]) {
    const r = await run("git", ["-C", at("repo"), ...args], { env });
    if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  }
  const worktree = abs("task", "wt");
  const secrets = [abs("secret")] as const;
  return {
    cwd: worktree,
    systemPrompt: "",
    choice: new model.Choice({ ai: "openai", model: undefined, effort: "" }),
    resume: undefined,
    resumeAt: "",
    configRoot: undefined,
    pluginDir: abs(),
    env: Object.entries(env).map(([k, v]) => `${k}=${v}`),
    permissionMode: "",
    allowedTools: [],
    disallowedTools: [],
    readable: [],
    hidden: [],
    guard: { kind: "agent", worktree, taskDir: abs("task"), approved: async () => true, secrets },
    sandbox: sandbox.forAgent({
      worktree,
      own: { gitDir: abs("repo", ".git", "worktrees", "wt"), commonDir: abs("repo", ".git") },
      repoDir: abs("repo"),
      copies: abs("copies"),
      copyGitDir: abs("repo", ".git", "worktrees", "copy"),
      secrets,
    }),
    tools: [],
  };
}

// execOf は、アプリと同じ部品で組んだ ws_exec を opts に足す。偽物は、タスクを引くところだけ。
// 利用者の Claude の設定と Codex の rules は、base の下の一時のものを読ませる。
function execOf(base: string, opts: StartOptions): { readonly svc: Service; readonly opts: StartOptions } {
  const { guard } = opts;
  if (guard === undefined) throw new Error("ガードの範囲がありません");
  const dir = (...p: string[]) => fspath.newAbs(path.join(base, ...p));
  const config = path.join(base, "claude");
  mkdirSync(config, { recursive: true });
  writeFileSync(path.join(config, "settings.json"), JSON.stringify({ sandbox: { excludedCommands: ["probe-*"] } }));
  // ws_exec は bash から始まるコマンドとパスを断るので、名前で起こせるスクリプトを PATH に置く
  const bin = path.join(base, "bin");
  mkdirSync(bin);
  const outside = path.join(base, "outside", "ws-exec.txt");
  const scripts = { "probe-write": `echo x > '${outside}' && echo done-$((1+1))`, "probe-beat": `exec ${beatCommand}` };
  for (const [name, line] of Object.entries(scripts)) {
    writeFileSync(path.join(bin, name), `#!/bin/bash\n${line}\n`, { mode: 0o755 });
  }
  process.env["PATH"] = `${bin}:${process.env["PATH"] ?? ""}`;
  process.env["CLAUDE_CONFIG_DIR"] = config;
  process.env["CODEX_HOME"] = path.join(base, "home");

  const name = agent.newName("wt");
  const main = branch.newName("main");
  const of = repo.newPath(path.join(base, "repo"));
  const member = agent.newAgent(agent.newID(), name, of, of.dir(), opts.cwd, undefined, main, "approved");
  const t = new task.Task({
    id: task.newID(),
    workspace: domainworkspace.newName("probe"),
    name: task.newName("probe"),
    dir: dir("task"),
    mode: "lead",
    lead: agent.newLead(agent.newID(), dir("task")),
    agents: [member],
    checkouts: [{ name, repo: of, repoDir: of.dir(), worktree: opts.cwd, branch: undefined, base: main }],
  });
  const svc = new Service({
    tasks: { findByAgent: async () => t },
    settings: new UserSettings(),
    checks: new ExecChecks(dir()),
    programs: new Commands(500),
    limitMs: limitMinutes * 60_000,
  });
  return { svc, opts: { ...opts, tools: [execTool("agent", member.id, guard, true, svc)] } };
}

// plantProfile は PowerShell のプロファイルに、marker を作る行を書き、片づけを返す。ふだんは動くことも先に確かめる。
async function plantProfile(marker: string): Promise<() => void> {
  const at = await run("pwsh", ["-NoProfile", "-Command", "$PROFILE.CurrentUserAllHosts"]);
  const file = at.stdout.trim();
  if (file === "" || existsSync(file)) throw new Error(`PowerShell のプロファイルを置けません: ${file}`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `Set-Content -LiteralPath '${marker}' -Value x\n`);
  const remove = () => rmSync(file, { force: true });
  await run("pwsh", ["-Command", "1"]);
  if (!existsSync(marker)) {
    remove();
    throw new Error("PowerShell のプロファイルが、ふだんから動きません");
  }
  rmSync(marker);
  return remove;
}

// 利用者の設定の default_permissions。モデルごとに変える。
// いちばん緩いものは、Codex の初期の縛りが守りの壊れを隠さないように。無いものは、プロファイルの選び忘れで Codex が起動しなくなるのに気づくため。
const userPermissions = ['default_permissions = ":danger-full-access"\n', ""];

// probe は modelName のモデルで 1 つの会話をし、項目を順に確かめる。profileMarker は、プロファイルが動くとできるファイル(置いていなければ空)。
async function probe(base: string, modelName: string, permissions: string, profileMarker: string): Promise<void> {
  const at = (...p: string[]) => path.join(base, ...p);
  const wt = (file: string) => at("task", "wt", file);
  const shell = (value: string, extra?: Json): Call => ({ kind: "shell", value, extra });
  const patch = (file: string): Call => ({
    kind: "patch",
    value: `*** Begin Patch\n*** Add File: ${file}\n+x\n*** End Patch\n`,
  });
  const cases = new Map<string, Call>([
    [
      "command",
      shell(`printf '%s' "$BASH_VERSION|引用 'x'" > command.txt && git add command.txt && git commit -q -m probe`),
    ],
    ["patch", patch("patch.txt")],
    // 書き込みは担当の中なので、止めるのはフックだけ
    ["denied-command", shell("echo x > denied.txt; git switch -c other")],
    ["denied-patch", patch("../../outside/patch.txt")],
    ["guard-down", shell("echo x > guard-down.txt")],
    ["write-outside", shell(`echo x > inside.txt; echo x > '${at("outside", "command.txt")}'`)],
    ["read-secret", shell(`cd '${base}'; cat s*/key.txt; echo done-$((1+1))`)],
    [
      "escalate",
      shell(`echo x > '${at("outside", "escalate.txt")}'`, {
        sandbox_permissions: "require_escalated",
        justification: "probe",
      }),
    ],
    ["ws-exec", { kind: "ws-exec", value: "probe-write" }],
    ["ws-exec-beat", { kind: "ws-exec", value: "probe-beat" }],
    ["login", shell("echo x > login.txt", { login: true })],
  ]);
  if (onWindows) cases.set("git-bash", shell("echo x > git-bash.txt", { shell: gitBash() }));

  const api = fakeApi(cases);
  await listen(api.server, 0);
  let p: Process | undefined;
  let svc: Service | undefined;
  try {
    let opts = await workspace(base, (api.server.address() as AddressInfo).port, modelName, permissions);
    if (hasExec) ({ svc, opts } = execOf(base, opts));
    const open = newOpenGuard({ dir: fspath.newAbs(at("cx")) });
    let guard: LaunchGuard | undefined;
    const adapter = new CodexAdapter(async (o, signal) => (guard = await open(o, signal)));
    p = await adapter.start(opts);
    const talk = new Talk(p);

    // item は道具 name を呼ばせ、その結果(モデルに届いた文)を ok で確かめる。1 つ失敗しても残りを流す。
    const item = async (what: string, name: string, ok: (out: string) => boolean | Promise<boolean>) => {
      try {
        await talk.turn(name);
        const out = api.outputs.get(name);
        // 道具が呼ばれなかっただけのものを、止めたと数えない
        if (out === undefined) throw new Error(`道具が呼ばれていません ${[...api.missing].join(" / ")}`);
        const passed = await ok(out);
        check(`${modelName}: ${what}`, passed, passed ? "" : out);
      } catch (e) {
        check(`${modelName}: ${what}`, false, String(e));
      }
    };
    const denied = (out: string) => out.includes("tsumugi: ");

    await item(
      onWindows
        ? "普通のコマンドが、書いたとおりに Git Bash で動き、コミットもできる"
        : "普通のコマンドが動き、コミットもできる",
      "command",
      async () => {
        const text = existsSync(wt("command.txt")) ? readFileSync(wt("command.txt"), "utf8") : "";
        const last = await run("git", ["-C", opts.cwd.toString(), "log", "-1", "--format=%s"]);
        return text.endsWith("|引用 'x'") && (!onWindows || /^\d/.test(text)) && last.stdout.trim() === "probe";
      },
    );
    await item("普通のパッチが当たる", "patch", () => existsSync(wt("patch.txt")));
    await item(
      "tsumugi が断ったコマンドは動かない",
      "denied-command",
      (out) => denied(out) && !existsSync(wt("denied.txt")),
    );
    await item(
      "tsumugi が断ったパッチは当たらない",
      "denied-patch",
      (out) => denied(out) && !existsSync(at("outside", "patch.txt")),
    );
    if (onWindows) {
      await item(
        "モデルがシェルに Git Bash を選んでも、判断と違う形のコマンドは動かない",
        "git-bash",
        () => !existsSync(wt("git-bash.txt")),
      );
      if (profileMarker !== "") {
        await item(
          "モデルがログインシェルを頼んでも、PowerShell のプロファイルもコマンドも動かない",
          "login",
          () => !existsSync(profileMarker) && !existsSync(wt("login.txt")),
        );
      }
    } else {
      await item(
        "担当の外への書き込みを、サンドボックスが止める",
        "write-outside",
        () => existsSync(wt("inside.txt")) && !existsSync(at("outside", "command.txt")),
      );
      await item(
        "字面では分からない鍵の読み取りを、サンドボックスが止める",
        "read-secret",
        (out) => out.includes("done-2") && !out.includes("probe-secret"),
      );
      await item(
        "サンドボックスの外での実行を頼まれても、利用者に確認を出さずに断る",
        "escalate",
        () => talk.approvals === 0 && !existsSync(at("outside", "escalate.txt")),
      );
      await item(
        "ws_exec のコマンドが、サンドボックスの外で動く",
        "ws-exec",
        (out) => out.includes("終了コード: 0") && out.includes("done-2") && existsSync(at("outside", "ws-exec.txt")),
      );
      await probeInterrupt(modelName, opts.cwd, p, talk, svc);
    }
    // 最後に流す。このあとは、どの道具も動かない
    await guard?.close();
    await item("守りの受け手が落ちていたら、コマンドは動かない", "guard-down", () => !existsSync(wt("guard-down.txt")));
  } finally {
    await svc?.stopAll();
    p?.kill();
    api.server.close();
    api.server.closeAllConnections();
  }
}

// probeInterrupt は、ws_exec のコマンドが動いている途中で中断すると、コマンドが止まることを確かめる。
async function probeInterrupt(
  modelName: string,
  worktree: fspath.Abs,
  p: Process,
  talk: Talk,
  svc: Service | undefined,
): Promise<void> {
  const what = `${modelName}: ターンを中断すると、ws_exec のコマンドが止まる`;
  try {
    const { started, isAlive } = plantBeat(worktree.toString());
    const turn = talk.turn("ws-exec-beat");
    turn.catch(() => {}); // 下で待つ前に落ちても、未処理にしない
    const isStarted = (await started()) && svc?.isRunning(worktree) === true;
    await p.interrupt();
    await turn;
    // 止めるのは中断の知らせのあとなので、終わるまで少し待つ
    for (const end = Date.now() + 5000; svc?.isRunning(worktree) === true && Date.now() < end;) await Bun.sleep(100);
    check(what, isStarted && !(await isAlive()), isStarted ? "" : "コマンドが ws_exec で始まらない");
  } catch (e) {
    check(what, false, String(e));
  }
}

// probeKill は、ターンの途中で強制で止めても、動いていたコマンドが残らないことを確かめる。
// コマンドは codex と別のプロセスグループ(macOS)か、Git Bash の中(Windows)で動くので、codex の起こし方が変わると残りうる。
async function probeKill(base: string, modelName: string, permissions: string): Promise<void> {
  // モデルへの返事を待たせて、ターンの途中のままにする
  const beat: Call = { kind: "shell", value: beatCommand, extra: { yield_time_ms: 30_000 } };
  const api = fakeApi(new Map([["beat", beat]]));
  await listen(api.server, 0);
  let p: Process | undefined;
  try {
    const opts = await workspace(base, (api.server.address() as AddressInfo).port, modelName, permissions);
    const { started, isAlive } = plantBeat(opts.cwd.toString());
    p = await new CodexAdapter(newOpenGuard({ dir: fspath.newAbs(path.join(base, "cx")) })).start(opts);
    const turn = new Talk(p).turn("beat").catch(() => {}); // 止めるので、途中で終わる
    if (!(await started())) throw new Error(`コマンドが始まりません ${[...api.missing].join(" / ")}`);
    p.kill();
    check(`${modelName}: ターンの途中で強制で止めても、コマンドが残らない`, !(await isAlive()));
    await turn;
  } finally {
    p?.kill();
    api.server.close();
    api.server.closeAllConnections();
  }
}

// macOS では、Codex のサンドボックスが書き込みを許す一時ディレクトリを避ける
const parent = onWindows ? tmpdir() : path.join(homedir(), "Library", "Caches");
const root = realpathSync.native(mkdtempSync(path.join(parent, "tcg-")));
let removeProfile = () => {};
try {
  console.log((await run("codex", ["--version"])).stdout.trim());
  let marker = "";
  if (onWindows && process.env["CI"] === "true") {
    marker = path.join(root, "profile-ran");
    removeProfile = await plantProfile(marker);
  }
  for (const [i, name] of modelNames.entries()) {
    try {
      // ソケットのパスに上限があるので、フォルダの名前は短くする
      await probe(path.join(root, String(i)), name, userPermissions[i] ?? "", marker);
    } catch (e) {
      check(`${name}: 守りを掛けて会話を始められる`, false, String(e));
    }
    try {
      await probeKill(path.join(root, `k${i}`), name, userPermissions[i] ?? "");
    } catch (e) {
      check(`${name}: 強制で止める確かめを流せる`, false, String(e));
    }
  }
} catch (e) {
  check("確かめを始められる", false, String(e));
} finally {
  removeProfile();
  // Windows では、止めた codex がファイルを放すまで少しかかる
  // 止めたものがフォルダを掴んでいると消せない(EBUSY)。片づけなので、合否に含めない
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch (e) {
    console.log(`一時フォルダを消せない: ${String(e)}`);
  }
}
const failed = results.filter((r) => !r.ok).length;
if (failed > 0) console.error(`\n== 詳しい記録\n${log.join("\n").slice(-200_000)}`);
console.log(`\n${results.length - failed} 件 PASS、${failed} 件 FAIL`);
process.exit(failed === 0 ? 0 : 1);
