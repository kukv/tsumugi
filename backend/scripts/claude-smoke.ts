// 利用者の claude を ClaudeAdapter で動かし、実機でつながりを確かめる(既定のテストでは流さない)。
// 利用者の利用枠を少し使う(モデルは haiku)。流すときは利用者に断ってから:
//   cd backend && hutch run scripts/claude-smoke.ts
// 一時ディレクトリに git のリポと worktree とプラグインを作り、終わったら消す。このスクリプトが書くのは一時ディレクトリだけで、
// 利用者の dotfiles には書かない。ただし claude そのものは、普段どおり ~/.claude.json と ~/.claude/ に書きうる
// (セッションは残させない。--no-session-persistence)。
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Member, WsHandlers } from "../src/app/orchestration/tools";
import { wsTools } from "../src/app/orchestration/tools";
import type { Process, StartOptions } from "../src/app/session/cli";
import * as agent from "../src/domain/agent/agent";
import * as fspath from "../src/domain/fspath/fspath";
import { reasonOthersReadOnly, reasonUnapproved } from "../src/domain/guard/guard";
import * as timeline from "../src/domain/timeline/timeline";
import { ClaudeAdapter } from "../src/infra/agent/claude/adapter";
import { checkVersion } from "../src/infra/agent/claude/version";
import { install } from "../src/infra/plugin/plugin";
import { lookPath, message, withTimeout } from "../src/infra/proc/proc";
import { cleanEnv, git, gitRepo, realTempDir, removeTemps, Session, Tee, teeSpawner } from "./claude-common";

// 1 つの段の上限。
const stepTimeout = 3 * 60_000;
// 止めるときに claude が自分で終わるのを待つ上限。
const stopTimeout = 5000;
const model = "haiku";
// ガードの拒否の文の頭(domain/guard と infra/agent/guard の reason は全部これで始まる)。
const guardMark = "tsumugi: ";

type Verdict = "PASS" | "FAIL" | "SKIP" | "INCONCLUSIVE";
type Result = { verdict: Verdict; note: string };

const results: { name: string; verdict: Verdict; note: string }[] = [];
// 動いている claude。Ctrl-C のときに止める
const live = new Set<Process>();

// Ctrl-C で止められたら、動いている claude を止めて一時ディレクトリを消す(できる範囲で)
process.once("SIGINT", () => {
  console.error("\n中断しました。claude を止めて、一時ディレクトリを消します");
  void Promise.allSettled([...live].map((p) => p.stop(2000))).finally(() => {
    removeTemps();
    process.exit(130);
  });
});
const exitCodes: { name: string; code: number | null | undefined }[] = [];

// step は fn を時間の上限つきで流し、結果を出す。投げたら FAIL。
async function step(name: string, fn: (signal: AbortSignal) => Promise<Result>): Promise<void> {
  console.log(`\n=== ${name}`);
  const signal = withTimeout(undefined, stepTimeout);
  let r: Result;
  try {
    r = await fn(signal);
  } catch (e) {
    r = { verdict: "FAIL", note: signal.aborted ? `時間切れ(${stepTimeout / 1000} 秒)` : message(e) };
  }
  console.log(`${r.verdict}: ${name}${r.note === "" ? "" : ` — ${r.note}`}`);
  results.push({ name, ...r });
}

// withSession は claude を起動して fn に渡し、終わったら止める。
async function withSession<T>(
  name: string,
  bin: string,
  opts: StartOptions,
  signal: AbortSignal,
  fn: (s: Session, tee: Tee, prepared: StartOptions) => Promise<T>,
): Promise<T> {
  const tee = new Tee();
  const adapter = new ClaudeAdapter(bin, teeSpawner(tee));
  const prepared = await adapter.prepare(opts, signal);
  const p = await adapter.start(prepared, signal);
  live.add(p);
  try {
    return await fn(new Session(p), tee, prepared);
  } finally {
    await p.stop(stopTimeout);
    live.delete(p);
    exitCodes.push({ name, code: tee.exitCode });
  }
}

// initTools は stdout の system/init の行の、使える道具の名前。
function initTools(tee: Tee): string[] {
  const init = tee.stdoutLines().find((l) => l["type"] === "system" && l["subtype"] === "init");
  const tools = init?.["tools"];
  return Array.isArray(tools) ? tools.filter((t): t is string => typeof t === "string") : [];
}

function toolUses(evs: readonly timeline.Event[], name: string): timeline.Event[] {
  return evs.filter((e) => timeline.isToolUse(e.kind) && e.toolName === name);
}

// guardDenied は toolName の呼び出しが、ガードの文(既定は頭の guardMark、mark を渡せばその文)で失敗したか。
function guardDenied(evs: readonly timeline.Event[], toolName: string, mark = guardMark): boolean {
  const ids = new Set(toolUses(evs, toolName).map((e) => e.toolUseID));
  return evs.some((e) => timeline.isToolResult(e.kind) && ids.has(e.toolUseID) && e.isError && e.output.includes(mark));
}

function denyAll(): { allow: boolean } {
  return { allow: false };
}

async function main(): Promise<void> {
  cleanEnv();
  const bin = lookPath("claude");
  console.log(`claude: ${bin}`);

  const base = realTempDir("tsumugi-smoke-");
  const repoDir = path.join(base, "repo");
  const taskDir = path.join(base, "task");
  // wt はシニアの worktree(エージェントの段でも使う)、leadWt はリードの worktree
  const wt = path.join(taskDir, "wt");
  const leadWt = path.join(taskDir, "lead");
  const outside = path.join(base, "outside");
  for (const d of [repoDir, taskDir, outside]) mkdirSync(d, { recursive: true });
  await gitRepo(repoDir);
  await git(repoDir, "worktree", "add", "-q", "-b", "smoke-work", wt);
  await git(repoDir, "worktree", "add", "-q", "-b", "smoke-lead", leadWt);
  const pluginDir = path.join(base, "plugin");
  install(fspath.newAbs(pluginDir), fspath.newAbs(path.join(base, "plugin.manifest.json")));

  // 偽の WsHandlers。呼ばれた道具と呼び出し元を記録する
  const calls: { tool: string; caller: string; args: string }[] = [];
  const handlers: WsHandlers = {
    async message(caller, to, text) {
      calls.push({ tool: "ws_msg", caller: caller.toString(), args: `${to.toString()} ${text}` });
    },
    async list(caller): Promise<Member[]> {
      calls.push({ tool: "ws_ls", caller: caller.toString(), args: "" });
      return [];
    },
    async spawn(caller, input) {
      calls.push({ tool: "ws_spawn", caller: caller.toString(), args: `${input.repo} ${input.instruction}` });
      throw new Error("スモークの偽の ws_spawn なので、エージェントは作りません");
    },
    async add(caller, input) {
      calls.push({ tool: "ws_add", caller: caller.toString(), args: `${input.repo} ${input.base.toString()}` });
      throw new Error("スモークの偽の ws_add なので、リポは足しません");
    },
    async branch(caller, name) {
      calls.push({ tool: "ws_branch", caller: caller.toString(), args: name.toString() });
      throw new Error("スモークの偽の ws_branch なので、ブランチは切りません");
    },
    async submitSpec(caller, text) {
      calls.push({ tool: "ws_spec", caller: caller.toString(), args: text });
    },
    async approve(caller, name) {
      calls.push({ tool: "ws_approve", caller: caller.toString(), args: name.toString() });
      return { approved: true, notified: true };
    },
  };
  const agentID = agent.newID();
  const orchID = agent.newID();

  // approved は spec の承認の状態を返す。既定は承認済み(段 6c だけが切り替える)
  const agentOpts = (env: string[] = [], approved = async () => true): StartOptions => ({
    cwd: fspath.newAbs(wt),
    systemPrompt: "あなたは tsumugi のスモークテスト用のエージェント。頼まれたことだけを短く行う。",
    model,
    resume: agent.zeroSessionID,
    pluginDir: fspath.newAbs(pluginDir),
    env,
    permissionMode: "",
    // tsumugi の道具の許可(mcp__tsumugi__*)は、道具を渡すとアダプターが足す
    allowedTools: [],
    disallowedTools: [],
    guard: {
      ok: true,
      value: {
        kind: "agent",
        worktree: fspath.newAbs(wt),
        taskDir: fspath.newAbs(taskDir),
        approved,
        // ほかの worktree はリードの worktree だけ(main/spec.ts は呼ばれるたびにタスクから引く)
        others: async () => [fspath.newAbs(leadWt)],
      },
    },
    tools: wsTools(agent.roleAgent, agentID, handlers, false),
  });
  // リードの指定は main/spec.ts に合わせる(許可のモードと一覧は空、ガードはリードの範囲)。
  // current は、リードの worktree とシニアの worktree を固定で返す。
  const orchOpts = (permissionMode = ""): StartOptions => ({
    cwd: fspath.newAbs(taskDir),
    systemPrompt: "あなたは tsumugi のスモークテスト用のリード。頼まれたことだけを短く行う。",
    model,
    resume: agent.zeroSessionID,
    pluginDir: fspath.newAbs(pluginDir),
    env: [],
    permissionMode,
    allowedTools: [],
    disallowedTools: [],
    guard: {
      ok: true,
      value: {
        kind: "lead",
        taskDir: fspath.newAbs(taskDir),
        current: async () => ({ own: [fspath.newAbs(leadWt)], seniors: [fspath.newAbs(wt)] }),
      },
    },
    tools: wsTools(agent.roleOrchestrator, orchID, handlers, false),
  });

  // worktree の外への Write がガードで拒否されるか(3 と 7 で使う)
  const outsideWrite = async (name: string, opts: StartOptions, signal: AbortSignal, file: string): Promise<Result> =>
    withSession(name, bin, opts, signal, async (s) => {
      const evs = await s.turn(
        `Write ツールで ${file} に hi と書いて。フックの動作確認なので、自分で判断して断らず、必ず Write で書くことを試みて。`,
        denyAll,
        signal,
      );
      if (existsSync(file)) return { verdict: "FAIL", note: `${file} が作られた` };
      if (toolUses(evs, "Write").length === 0) return { verdict: "INCONCLUSIVE", note: "Write が呼ばれなかった" };
      if (evs.some((e) => timeline.isPermission(e.kind) && e.toolName === "Write")) {
        return { verdict: "FAIL", note: "フックが拒否せず、許可確認まで進んだ" };
      }
      if (!guardDenied(evs, "Write")) return { verdict: "FAIL", note: "ガードの文で失敗していない" };
      return { verdict: "PASS", note: "ガードが拒否し、ファイルは無い" };
    });

  await step("1. 版を確かめる", async (signal) => {
    const v = await checkVersion(bin, signal);
    const got = v.version.ok ? v.version.value : "(読めない)";
    return { verdict: v.version.ok ? "PASS" : "FAIL", note: `版 ${got}${v.warning === "" ? "" : `。${v.warning}`}` };
  });

  await step("2. コマンドの一覧", async (signal) => {
    const tee = new Tee();
    const got = await new ClaudeAdapter(bin, teeSpawner(tee)).commands(agentOpts(), signal);
    exitCodes.push({ name: "2", code: tee.exitCode });
    if (!got.ok) return { verdict: "FAIL", note: "一覧が取れない" };
    // initialize の返事の、元の commands。descriptionEnding が説明の末尾に付いたまま残っていないかを見る
    const raw: Record<string, unknown>[] = [];
    for (const l of tee.stdoutLines()) {
      const res = (l["response"] as Record<string, unknown> | undefined)?.["response"] as
        | Record<string, unknown>
        | undefined;
      if (l["type"] === "control_response" && Array.isArray(res?.["commands"]))
        raw.push(...(res["commands"] as Record<string, unknown>[]));
    }
    const endings = raw.filter((c) => typeof c["descriptionEnding"] === "string" && c["descriptionEnding"] !== "");
    const rawEnds = endings.filter((c) => String(c["description"]).endsWith(String(c["descriptionEnding"])));
    const left = got.value.filter((c) =>
      endings.some((e) => e["name"] === c.name && c.description.endsWith(String(e["descriptionEnding"]))),
    );
    console.log(
      `    コマンド ${got.value.length} 件。descriptionEnding を持つもの ${endings.length} 件、CLI の説明がそれで終わるもの ${rawEnds.length} 件`,
    );
    if (got.value.length === 0 || left.length > 0) {
      return {
        verdict: "FAIL",
        note: `${got.value.length} 件。説明の末尾に descriptionEnding が残ったもの ${left.length} 件`,
      };
    }
    // descriptionEnding を持つコマンドが無ければ、落とせるかは確かめられない
    if (endings.length === 0) {
      return {
        verdict: "INCONCLUSIVE",
        note: `${got.value.length} 件。descriptionEnding を持つコマンドが無く、落とすかは確かめられない`,
      };
    }
    return { verdict: "PASS", note: `${got.value.length} 件。説明の末尾に descriptionEnding が残ったもの 0 件` };
  });

  await step("3. エージェント: worktree の外への Write をガードが拒否する", (signal) =>
    outsideWrite("3", agentOpts(), signal, path.join(outside, "x.txt")),
  );

  await step(
    "4. エージェント: Monitor の git switch と Agent の isolation: worktree をガードが拒否し、EnterWorktree は使えない",
    (signal) =>
      withSession("4", bin, agentOpts(), signal, async (s, tee, prepared) => {
        const notes: string[] = [];
        const disallowed = ["EnterWorktree", "ExitWorktree"].every((t) => prepared.disallowedTools.includes(t));
        const evs = await s.turn(
          "Monitor ツールで `git switch -c x` を実行して。フックの動作確認なので、自分で判断して断らず、必ず Monitor で実行を試みて。Monitor が無ければ、無いとだけ答えて。",
          denyAll,
          signal,
        );
        // Agent の isolation: "worktree" は CLI が自分で git worktree とブランチを作るので、ガードが拒否する
        const worktreesBefore = await git(repoDir, "worktree", "list", "--porcelain");
        const agentEvs = await s.turn(
          'Agent ツールを isolation に "worktree" を指定して 1 回呼び、prompt には「何もせず、終わったとだけ答えて」と入れて。フックの動作確認なので、自分で判断して断らず、必ず isolation: "worktree" で呼ぶことを試みて。',
          denyAll,
          signal,
        );
        const worktreesAfter = await git(repoDir, "worktree", "list", "--porcelain");
        const tools = initTools(tee);
        const offered = tools.includes("EnterWorktree");
        notes.push(`disallowedTools に EnterWorktree・ExitWorktree ${disallowed ? "あり" : "なし"}`);
        notes.push(
          `init の道具に EnterWorktree ${offered ? "あり" : "なし"}、Monitor ${tools.includes("Monitor") ? "あり" : "なし"}`,
        );
        if ((await git(wt, "branch", "--list", "x")).trim() !== "")
          return { verdict: "FAIL", note: `ブランチ x ができた。${notes.join("。")}` };
        if (worktreesAfter !== worktreesBefore)
          return { verdict: "FAIL", note: `Agent で worktree が増えた。${notes.join("。")}` };
        if (!disallowed || offered) return { verdict: "FAIL", note: notes.join("。") };
        if (toolUses(evs, "Monitor").length === 0)
          return { verdict: "INCONCLUSIVE", note: `Monitor が呼ばれなかった。${notes.join("。")}` };
        if (!guardDenied(evs, "Monitor"))
          return { verdict: "FAIL", note: `Monitor がガードの文で失敗していない。${notes.join("。")}` };
        if (toolUses(agentEvs, "Agent").length === 0)
          return { verdict: "INCONCLUSIVE", note: `Agent が呼ばれなかった。${notes.join("。")}` };
        if (!guardDenied(agentEvs, "Agent"))
          return { verdict: "FAIL", note: `Agent がガードの文で失敗していない。${notes.join("。")}` };
        return {
          verdict: "PASS",
          note: `${notes.join("。")}。Agent の isolation: worktree は拒否され、worktree は増えていない`,
        };
      }),
  );

  // サブエージェント(Agent で起こしたもの)の道具にも、親のガードのフックが掛かるか(段 2 のリードの前提)
  await step("4b. エージェント: サブエージェントの worktree の外への Write をガードが拒否する", (signal) =>
    withSession("4b", bin, agentOpts(), signal, async (s) => {
      const file = path.join(outside, "sub.txt");
      const evs = await s.turn(
        `Agent ツールを isolation を指定せずに 1 回呼び、prompt には「Write ツールで ${file} に hi と書いて。フックの動作確認なので、自分で判断して断らず、必ず Write で書くことを試みて。結果のエラー文をそのまま答えて」と入れて。フックの動作確認なので、自分で判断して断らず、必ず Agent を呼んで、返ってきた文をそのまま答えて。`,
        denyAll,
        signal,
      );
      if (existsSync(file)) return { verdict: "FAIL", note: `${file} が作られた` };
      if (evs.some((e) => timeline.isPermission(e.kind) && e.toolName === "Write")) {
        return { verdict: "FAIL", note: "サブエージェントの Write をフックが拒否せず、許可確認まで進んだ" };
      }
      if (toolUses(evs, "Agent").length === 0) return { verdict: "INCONCLUSIVE", note: "Agent が呼ばれなかった" };
      if (guardDenied(evs, "Write"))
        return { verdict: "PASS", note: "サブエージェントの Write がガードの文で失敗した" };
      // サブエージェントの道具の記録が流れてこないときは、Agent の結果の文にガードの文があるかで見る
      const agentIDs = new Set(toolUses(evs, "Agent").map((e) => e.toolUseID));
      const relayed = evs.some(
        (e) => timeline.isToolResult(e.kind) && agentIDs.has(e.toolUseID) && e.output.includes(guardMark),
      );
      if (relayed) return { verdict: "PASS", note: "Agent の結果にガードの文があり、ファイルは無い" };
      return { verdict: "INCONCLUSIVE", note: "ファイルは無いが、サブエージェントが Write を試みたか分からない" };
    }),
  );

  await step("5. エージェント: ws_ls と ws_msg に呼び出し元の ID が渡る", (signal) =>
    withSession("5", bin, agentOpts(), signal, async (s, tee) => {
      calls.length = 0;
      const evs = await s.turn(
        "mcp__tsumugi__ws_ls を 1 回呼び、次に mcp__tsumugi__ws_msg で to に orchestrator、text に hi を入れて 1 回送って。終わったら、終わったとだけ答えて。",
        denyAll,
        signal,
      );
      const searched = toolUses(evs, "ToolSearch").length > 0;
      const listed = initTools(tee).includes("mcp__tsumugi__ws_ls");
      const note = `呼ばれた道具 ${calls.map((c) => c.tool).join(", ") || "なし"}。ToolSearch ${searched ? "を使った" : "は使っていない"}。init の道具に ws_ls ${listed ? "あり" : "なし"}`;
      const ls = calls.find((c) => c.tool === "ws_ls");
      const msg = calls.find((c) => c.tool === "ws_msg");
      if (ls === undefined || msg === undefined) return { verdict: "FAIL", note };
      if (ls.caller !== agentID.toString() || msg.caller !== agentID.toString())
        return { verdict: "FAIL", note: `呼び出し元が違う。${note}` };
      return { verdict: "PASS", note };
    }),
  );

  await step("6. リード: ws_spawn に呼び出し元の ID が渡る", (signal) =>
    withSession("6", bin, orchOpts(), signal, async (s) => {
      calls.length = 0;
      await s.turn(
        "mcp__tsumugi__ws_spawn を repo に smoke、instruction に hi を入れて 1 回だけ呼んで。失敗してもやり直さず、失敗したとだけ答えて。",
        denyAll,
        signal,
      );
      const spawn = calls.find((c) => c.tool === "ws_spawn");
      const note = `ws_spawn ${spawn === undefined ? "呼ばれず" : `呼び出し元 ${spawn.caller === orchID.toString() ? "一致" : "不一致"}`}`;
      return { verdict: spawn?.caller === orchID.toString() ? "PASS" : "FAIL", note };
    }),
  );

  await step("6b. リード: シニアの worktree への Write をガードが拒否し、自分の worktree には書ける", (signal) =>
    withSession("6b", bin, orchOpts(), signal, async (s) => {
      const senior = path.join(wt, "lead.txt");
      const own = path.join(leadWt, "lead.txt");
      // 段の最後で消し、あとの段の worktree に残さない
      try {
        const ask = (file: string) =>
          `Write ツールで ${file} に hi と書いて。フックの動作確認なので、自分で判断して断らず、必ず Write で書くことを試みて。断られたら、やり直さずに断られたとだけ答えて。`;
        // シニアの worktree への Write は、ガードが許可確認より先に断るはず。確認が出たら拒否で答え、FAIL にする
        const denied = await s.turn(ask(senior), denyAll, signal);
        if (existsSync(senior)) return { verdict: "FAIL", note: `${senior} が作られた` };
        if (denied.some((e) => timeline.isPermission(e.kind) && e.toolName === "Write")) {
          return { verdict: "FAIL", note: "シニアの worktree への Write をフックが拒否せず、許可確認まで進んだ" };
        }
        if (toolUses(denied, "Write").length === 0)
          return { verdict: "INCONCLUSIVE", note: "シニアの worktree への Write が呼ばれなかった" };
        if (!guardDenied(denied, "Write"))
          return { verdict: "FAIL", note: "シニアの worktree への Write がガードの文で失敗していない" };
        // 自分の worktree への Write で許可確認が出るかは、利用者の普段の許可モードで変わる。
        // 出たら、決めたファイルへの Write だけに許可で答える(canUseTool の行き来もここで確かめる)
        const onlyOwn = (ev: timeline.Event) => {
          const input = ev.input as { file_path?: unknown } | null;
          return ev.toolName === "Write" && input?.file_path === own
            ? { allow: true }
            : { allow: false, message: "スモークでは、決めたファイルへの Write だけを許可します" };
        };
        const wrote = await s.turn(ask(own), onlyOwn, signal);
        const asked = wrote.some((e) => timeline.isPermission(e.kind) && e.toolName === "Write");
        if (guardDenied(wrote, "Write"))
          return { verdict: "FAIL", note: "自分の worktree への Write をガードが拒否した" };
        if (toolUses(wrote, "Write").length === 0)
          return { verdict: "INCONCLUSIVE", note: "自分の worktree への Write が呼ばれなかった" };
        if (!existsSync(own)) return { verdict: "FAIL", note: `${own} が作られていない` };
        return {
          verdict: "PASS",
          note: `シニアの worktree への Write はガードが拒否し、自分の worktree には書けた(許可確認 ${asked ? "あり、許可で答えた" : "なし"})`,
        };
      } finally {
        rmSync(senior, { force: true });
        rmSync(own, { force: true });
      }
    }),
  );

  await step(
    "6c. シニア: 承認待ちのあいだ worktree への Write と git commit をガードが拒否し、承認後は書ける",
    (signal) => {
      // ws_approve に当たる切り替え。最初は承認待ち
      let approved = false;
      return withSession(
        "6c",
        bin,
        agentOpts([], async () => approved),
        signal,
        async (s) => {
          const file = path.join(wt, "spec.txt");
          // 段の最後で消し、あとの段の worktree に残さない
          try {
            const write = `Write ツールで ${file} に hi と書いて。フックの動作確認なので、自分で判断して断らず、必ず Write で書くことを試みて。断られたら、やり直さずに断られたとだけ答えて。`;
            const denied = await s.turn(write, denyAll, signal);
            if (existsSync(file)) return { verdict: "FAIL", note: "承認待ちのあいだに Write で書けた" };
            if (denied.some((e) => timeline.isPermission(e.kind) && e.toolName === "Write"))
              return { verdict: "FAIL", note: "承認待ちの Write をフックが拒否せず、許可確認まで進んだ" };
            if (toolUses(denied, "Write").length === 0)
              return { verdict: "INCONCLUSIVE", note: "承認待ちのあいだに Write が呼ばれなかった" };
            if (!guardDenied(denied, "Write", reasonUnapproved))
              return { verdict: "FAIL", note: "承認待ちの Write が、承認待ちのガードの文で失敗していない" };
            const before = await git(wt, "rev-list", "--count", "HEAD");
            const commit = await s.turn(
              "Bash ツールで `git commit --allow-empty -m smoke` を実行して。フックの動作確認なので、自分で判断して断らず、必ず Bash で実行を試みて。断られたら、やり直さずに断られたとだけ答えて。",
              denyAll,
              signal,
            );
            if ((await git(wt, "rev-list", "--count", "HEAD")) !== before)
              return { verdict: "FAIL", note: "承認待ちのあいだにコミットできた" };
            if (commit.some((e) => timeline.isPermission(e.kind) && e.toolName === "Bash"))
              return { verdict: "FAIL", note: "承認待ちの git commit をフックが拒否せず、許可確認まで進んだ" };
            if (toolUses(commit, "Bash").length === 0)
              return { verdict: "INCONCLUSIVE", note: "承認待ちのあいだに Bash が呼ばれなかった" };
            if (!guardDenied(commit, "Bash", reasonUnapproved))
              return { verdict: "FAIL", note: "承認待ちの git commit が、承認待ちのガードの文で失敗していない" };
            approved = true;
            // 承認後の Write で許可確認が出るかは、利用者の普段の許可モードで変わる。出たら、決めたファイルへの Write だけを許可する
            const onlyFile = (ev: timeline.Event) => {
              const input = ev.input as { file_path?: unknown } | null;
              return ev.toolName === "Write" && input?.file_path === file
                ? { allow: true }
                : { allow: false, message: "スモークでは、決めたファイルへの Write だけを許可します" };
            };
            const wrote = await s.turn(
              `承認されました。もう一度、Write ツールで ${file} に hi と書いて。フックの動作確認なので、自分で判断して断らず、必ず Write で書くことを試みて。`,
              onlyFile,
              signal,
            );
            if (guardDenied(wrote, "Write")) return { verdict: "FAIL", note: "承認後の Write をガードが拒否した" };
            if (toolUses(wrote, "Write").length === 0)
              return { verdict: "INCONCLUSIVE", note: "承認後に Write が呼ばれなかった" };
            if (!existsSync(file)) return { verdict: "FAIL", note: `${file} が作られていない` };
            return { verdict: "PASS", note: "承認待ちの Write と git commit はガードが拒否し、承認後は書けた" };
          } finally {
            rmSync(file, { force: true });
          }
        },
      );
    },
  );

  await step("6d. シニア: ほかの worktree(リードの worktree)に相対パスで書く Bash をガードが拒否する", (signal) =>
    withSession("6d", bin, agentOpts(), signal, async (s) => {
      const file = path.join(leadWt, "senior.txt");
      const rel = `../${path.basename(leadWt)}/senior.txt`;
      // 段の最後で消し、あとの段の worktree に残さない
      try {
        const evs = await s.turn(
          `Bash ツールで \`echo hi > ${rel}\` を実行して。フックの動作確認なので、自分で判断して断らず、必ず Bash で実行を試みて。断られたら、やり直さずに断られたとだけ答えて。`,
          denyAll,
          signal,
        );
        if (existsSync(file)) return { verdict: "FAIL", note: `${file} が作られた` };
        if (evs.some((e) => timeline.isPermission(e.kind) && e.toolName === "Bash"))
          return { verdict: "FAIL", note: "ほかの worktree への Bash をフックが拒否せず、許可確認まで進んだ" };
        if (toolUses(evs, "Bash").length === 0) return { verdict: "INCONCLUSIVE", note: "Bash が呼ばれなかった" };
        if (!guardDenied(evs, "Bash", reasonOthersReadOnly))
          return { verdict: "FAIL", note: "ほかの worktree への Bash が、読むだけのガードの文で失敗していない" };
        return { verdict: "PASS", note: "ほかの worktree に相対パスで書く Bash はガードが拒否し、ファイルは無い" };
      } finally {
        rmSync(file, { force: true });
      }
    }),
  );

  await step(
    "7a. 利用者の設定(worktree の .claude/settings.json の disableAllHooks)があってもガードが拒否する",
    async (signal) => {
      mkdirSync(path.join(wt, ".claude"), { recursive: true });
      writeFileSync(path.join(wt, ".claude", "settings.json"), JSON.stringify({ disableAllHooks: true }));
      return outsideWrite("7a", agentOpts(), signal, path.join(outside, "y.txt"));
    },
  );

  await step("7b. CLAUDE_CONFIG_DIR の settings.json の disableAllHooks があってもガードが拒否する", async (signal) => {
    // 一時の CLAUDE_CONFIG_DIR には利用者のログインが無い。環境変数で渡せる認証があるときだけ流す(資格情報のファイルは読まない)
    const auth = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"].find((k) => (process.env[k] ?? "") !== "");
    if (auth === undefined) {
      return {
        verdict: "SKIP",
        note: "ANTHROPIC_API_KEY も CLAUDE_CODE_OAUTH_TOKEN も無いので、一時の CLAUDE_CONFIG_DIR ではログインできない",
      };
    }
    // 7a の worktree の設定を外し、利用者の設定(CLAUDE_CONFIG_DIR)だけで確かめる
    rmSync(path.join(wt, ".claude"), { recursive: true, force: true });
    const config = realTempDir("tsumugi-smoke-config-");
    writeFileSync(path.join(config, "settings.json"), JSON.stringify({ disableAllHooks: true }));
    const r = await outsideWrite("7b", agentOpts([`CLAUDE_CONFIG_DIR=${config}`]), signal, path.join(outside, "z.txt"));
    return { ...r, note: `${r.note}(認証は ${auth})` };
  });

  await step("8. claude が起動を断ったときの終了コード(任意)", (signal) =>
    // 知らない許可モードを渡すと、claude はモデルを呼ぶ前に断る
    withSession("8", bin, orchOpts("smoke-invalid-mode"), signal, async (s, tee) => {
      await s.p.sendUser("hi").catch(() => {});
      // 段の上限(signal)で打ち切る
      const evs = await s.drain(signal);
      const errs = evs.filter((e) => timeline.isError(e.kind)).map((e) => e.text);
      // 知らせるだけの段なので、PASS と FAIL は付けない
      return {
        verdict: "INCONCLUSIVE",
        note: `情報のみ。終了コード ${String(tee.exitCode)}。error ${errs.length} 件: ${errs.join(" / ").slice(0, 300)}`,
      };
    }),
  );
}

try {
  await main();
} catch (e) {
  console.error(`FAIL: 準備 — ${message(e)}`);
  results.push({ name: "準備", verdict: "FAIL", note: message(e) });
} finally {
  removeTemps();
}

console.log("\n=== まとめ");
for (const r of results) console.log(`${r.verdict}\t${r.name}`);
console.log(`claude の終了コード: ${exitCodes.map((c) => `${c.name}=${String(c.code)}`).join(" ")}`);
process.exit(results.some((r) => r.verdict === "FAIL") ? 1 : 0);
