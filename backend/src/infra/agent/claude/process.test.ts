import {
  type Query,
  query,
  type SandboxSettings,
  type SDKUserMessage,
  type SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Process, StartOptions } from "../../../app/session/cli";
import * as attachment from "../../../domain/attachment/attachment";
import * as command from "../../../domain/command/command";
import { ConflictError } from "../../../domain/errors";
import * as fspath from "../../../domain/fspath/fspath";
import * as model from "../../../domain/model/model";
import type * as sandbox from "../../../domain/sandbox/sandbox";
import { toLower } from "../../../domain/strings";
import * as timeline from "../../../domain/timeline/timeline";
import * as timelinetest from "../../../timelinetest/timelinetest";
import { spawnGroup } from "../../proc/proc";
import { cleanup as cleanupGuard, scope, tempDir as guardTempDir } from "../helpers.test";
import type { SandboxEnv } from "../sandbox";
import { ClaudeAdapter } from "./adapter";
import { type FakeOptions, type FakeProcess, fakeSpawner } from "./fake.test";
import { ClaudeProcess } from "./process";
import { sandboxSettings } from "./sandbox";
import { count, drain, removeTemps, sleep, startOpts, tempDir, until, waitFor } from "./testutil.test";

const onWindows = process.platform === "win32";

// 偽の claude の場所。偽のプロセスを起動するときは使わないが、SDK は無いと起動の前に投げる。
const fakeBin = path.join(path.parse(process.cwd()).root, "tsumugi-fake", "claude");

// 実プロセスのテストで、テストが落ちても子と孫が残らないよう止める pid。
const leftovers: number[] = [];

afterEach(() => {
  for (const pid of leftovers.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // もういない
    }
  }
  removeTemps();
  cleanupGuard();
});

const procs: Process[] = [];
afterEach(async () => {
  for (const p of procs.splice(0)) await p.stop(1000);
});

// 偽のプロセスで起動する。
async function startFake(fake: FakeOptions = {}, o: StartOptions = startOpts()) {
  const f = fakeSpawner(fake);
  const p = await new ClaudeAdapter(fakeBin, f.spawn).start(o);
  procs.push(p);
  return { p, f, o };
}

// 起動した偽のプロセスが initialize を受け取るまで待つ。
async function started(f: ReturnType<typeof fakeSpawner>): Promise<FakeProcess> {
  await waitFor(() => f.procs.length > 0, 5000);
  const fp = f.last();
  await fp.waitLine(
    (l) => l["type"] === "control_request" && (l["request"] as { subtype?: unknown })["subtype"] === "initialize",
  );
  return fp;
}

const isTurnEnd = (ev: timeline.Event) => ev.kind === "turn_end";

// --- 録画 ---

function checkChat(evs: timeline.Event[]): void {
  expect(count(evs, (ev) => ev.kind === "session")).toBeGreaterThanOrEqual(1);
  expect(count(evs, isTurnEnd)).toBe(2);
  expect(count(evs, (ev) => ev.kind === "tool_use" && ev.toolName === "Bash")).toBeGreaterThanOrEqual(1);
}

function checkPermission(evs: timeline.Event[]): void {
  const perms = evs.flatMap((ev, i) => (ev.kind === "permission_request" ? [i] : []));
  expect(perms.length).toBe(2);
  const [a = 0, b = 0] = perms;
  // 1 回目(許可)と 2 回目(拒否)のあいだに成功した結果、2 回目のあとに失敗した結果がある
  expect(count(evs.slice(a, b), (ev) => ev.kind === "tool_result" && !ev.isError)).toBeGreaterThanOrEqual(1);
  expect(count(evs.slice(b), (ev) => ev.kind === "tool_result" && ev.isError)).toBeGreaterThanOrEqual(1);
}

function checkInterrupt(evs: timeline.Event[]): void {
  const ends = evs.filter(isTurnEnd);
  expect(ends.length).toBe(2);
  // 中断したターンは error_during_execution で終わる
  expect(ends[0]?.isError).toBe(true);
}

function checkHookDeny(evs: timeline.Event[]): void {
  // "Launching skill: tsumugi:agent-rules" のような成功した結果は数えない
  expect(count(evs, (ev) => ev.kind === "tool_result" && ev.isError && ev.output.includes("tsumugi:"))).toBe(2);
}

// 2 ターンを流し、全部の記録を返す。onEvent は記録が届くたびに呼ぶ。
async function twoTurns(p: Process, onEvent: (ev: timeline.Event) => Promise<void> = async () => {}) {
  const it = p.events()[Symbol.asyncIterator]();
  const evs: timeline.Event[] = [];
  for (const text of ["1 つめ", "2 つめ"]) {
    await p.sendUser(text, [], "");
    for (;;) {
      const got = await until(it, () => true);
      const ev = got[0];
      evs.push(ev);
      await onEvent(ev);
      if (isTurnEnd(ev)) break;
    }
  }
  return evs;
}

describe("TestFixtureChat", () => {
  test("FixtureChat", async () => {
    const { p } = await startFake({ fixture: "chat" });
    checkChat(await twoTurns(p));
  });
});

describe("TestFixturePermission", () => {
  test("FixturePermission", async () => {
    const { p, f } = await startFake({ fixture: "permission" });
    const asked: timeline.PermissionRequestEvent[] = [];
    const evs = await twoTurns(p, async (ev) => {
      if (ev.kind !== "permission_request") return;
      asked.push(ev);
      if (asked.length === 1) await p.respondPermission(ev.requestID, true, ev.input, "");
      else await p.respondPermission(ev.requestID, false, null, "だめです");
    });
    checkPermission(evs);
    // 許可は受け取った入力を updatedInput に入れ、拒否は文を添えて返す
    const responses = f
      .last()
      .received.filter((l) => l["type"] === "control_response")
      .map((l) => l["response"] as { request_id: string; response: Record<string, unknown> });
    expect(responses.find((r) => r.request_id === asked[0]?.requestID)?.response).toMatchObject({
      behavior: "allow",
      updatedInput: asked[0]?.input as Record<string, unknown>,
    });
    expect(responses.find((r) => r.request_id === asked[1]?.requestID)?.response).toMatchObject({
      behavior: "deny",
      message: "だめです",
    });
  });
});

describe("TestFixtureInterrupt", () => {
  test("FixtureInterrupt", async () => {
    const { p, f } = await startFake({ fixture: "interrupt" });
    let interrupted = false;
    const evs = await twoTurns(p, async () => {
      if (interrupted) return;
      interrupted = true;
      await p.interrupt();
    });
    checkInterrupt(evs);
    await f
      .last()
      .waitLine(
        (l) => l["type"] === "control_request" && (l["request"] as { subtype?: unknown })["subtype"] === "interrupt",
      );
  });
});

describe("TestFixtureHookDeny", () => {
  test("FixtureHookDeny", async () => {
    // 録画には外のフックの結果しか無いので、拒否はアプリの中のフックを合成した hook_callback で呼んで確かめる
    const wt = guardTempDir();
    const outside = guardTempDir();
    const { p, f } = await startFake({ fixture: "hook-deny" }, { ...startOpts(wt), guard: scope(wt) });
    const fp = await started(f);
    const res = await fp.hookCallback("Write", { file_path: path.join(outside, "x.txt") }, wt);
    const out = (res["response"] as { response: { hookSpecificOutput?: Record<string, unknown> } }).response;
    expect(out.hookSpecificOutput?.["permissionDecision"]).toBe("deny");
    expect(String(out.hookSpecificOutput?.["permissionDecisionReason"])).toStartWith("tsumugi:");
    checkHookDeny(await twoTurns(p));
  });
});

// --- プロセス(偽のプロセスで確かめられるもの) ---

describe("TestSendUserMessageID", () => {
  test("渡した ID を uuid に付け、無ければ毎回新しい ID を付ける", async () => {
    const end = [{ type: "result", subtype: "success", result: "", session_id: "s1" }];
    const { p, f } = await startFake({ turns: [end, end, end] });
    const id = "11111111-1111-4111-8111-111111111111";
    await p.sendUser("a", [], id);
    await p.sendUser("b", [], "");
    await p.sendUser("c", [], "");
    const first = await f.last().waitLine((l) => l["type"] === "user" && JSON.stringify(l).includes('"a"'));
    const second = await f.last().waitLine((l) => l["type"] === "user" && JSON.stringify(l).includes('"b"'));
    expect(first["uuid"]).toBe(id);
    const third = await f.last().waitLine((l) => l["type"] === "user" && JSON.stringify(l).includes('"c"'));
    expect(second["uuid"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(third["uuid"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set([id, second["uuid"], third["uuid"]]).size).toBe(3);
    await p.stop(5000);
  });
});

describe("TestReplyToRecordID", () => {
  test("新しい ID で送り直した発言への応答にも、記録での発言の ID を残す", async () => {
    const { p, f } = await startFake({ turns: [[]] });
    await p.sendUser("a", [], "", "U1");
    const sent = await f.last().waitLine((l) => l["type"] === "user");
    expect(sent["uuid"]).not.toBe("U1");
    f.last().write({
      type: "assistant",
      uuid: "A1",
      message: { content: [{ type: "text", text: "はい" }] },
      parent_tool_use_id: null,
      user_message_uuids: [sent["uuid"]],
    });
    // ターンを終わらせないと、stop が上限まで待つ
    f.last().write({ type: "result", subtype: "success", result: "", session_id: "s1" });
    const evs = await until(p.events()[Symbol.asyncIterator](), isTurnEnd);
    expect(evs.find((ev) => ev.kind === "message")?.replyTo).toEqual(["U1"]);
    await p.stop(5000);
  });
});

describe("TestProcessWithFakeCLI", () => {
  test("ProcessWithFakeCLI", async () => {
    const turn = [
      { type: "system", subtype: "init", session_id: "s1" },
      { type: "assistant", message: { content: [{ type: "text", text: "やあ" }] } },
      { type: "result", subtype: "success", result: "done", session_id: "s1" },
    ];
    const { p, f, o } = await startFake({ turns: [turn] });
    await p.sendUser("こんにちは", [], "");
    const it = p.events()[Symbol.asyncIterator]();
    const got = timelinetest.open(await until(it, isTurnEnd));
    expect(got.map((ev) => ev.kind)).toEqual(["session", "message", "turn_end"]);
    expect(got[0]?.sessionID).toBe("s1");
    expect(got[1]?.text).toBe("やあ");
    // 作業場所と環境変数が渡っている
    const so: SpawnOptions = f.last().spawnOptions;
    expect(so.cwd).toBe(o.cwd.toString());
    expect(so.env["TSUMUGI_FAKE"]).toBe("env-ok");
    // Windows では名前の大文字と小文字を区別しないので、PATH は元の書き方(Path など)のまま渡る
    const pathKeys = Object.keys(so.env).filter((k) => (onWindows ? toLower(k) === "path" : k === "PATH"));
    expect(pathKeys.length).toBe(1);
    expect(so.env[pathKeys[0] ?? ""]).toBe(process.env["PATH"]);

    await p.stop(5000);
    const rest: timeline.Event[] = [];
    for (;;) {
      const r = await it.next();
      if (r.done) break;
      rest.push(r.value);
    }
    expect(rest).toEqual([]);
    // stdin に届いたのは initialize・利用者の文・止めるときの中断
    const sent = f
      .last()
      .received.map((l) =>
        l["type"] === "control_request"
          ? `control_request/${(l["request"] as { subtype: string }).subtype}`
          : String(l["type"]),
      );
    expect(sent).toEqual(["control_request/initialize", "user", "control_request/interrupt"]);
    expect((f.last().received[1] as { message: unknown }).message).toEqual({ role: "user", content: "こんにちは" });
    // 終わったプロセスを止めてもエラーにしない
    await p.stop(1000);
  });
});

describe("TestProcessExitCodeBecomesError", () => {
  test("ProcessExitCodeBecomesError", async () => {
    const { p, f } = await startFake();
    const fp = await started(f);
    fp.exit(3, "boom\n");
    const evs = await drain(p);
    expect(evs.length).toBeGreaterThan(0);
    const last = timelinetest.open(evs).at(-1);
    expect(last?.kind === "error").toBe(true);
    expect(last?.text).toBe("claude が終了しました（コード 3）: boom");
    // error は 1 回だけ
    expect(count(evs, (ev) => ev.kind === "error")).toBe(1);
  });

  test("外からシグナルで止められたら、コード -1 と stderr の末尾を出す", async () => {
    const { p, f } = await startFake();
    const fp = await started(f);
    fp.killedOutside("SIGKILL", "out of memory\n");
    const evs = await drain(p);
    const errs = evs.filter((ev) => ev.kind === "error");
    expect(errs.map((ev) => ev.text)).toEqual(["claude が終了しました（コード -1）: out of memory"]);
  });

  test("自分で止めたあとに 0 でないコードで終わっても error を出さない", async () => {
    const { p, f } = await startFake({ eofExitCode: 1 });
    await started(f);
    await p.stop(5000);
    expect(f.last().exitCode).toBe(1);
    expect(await drain(p)).toEqual([]);
  });

  test("再開するセッションが無いと session_lost が 1 回だけ出て、流れが閉じる", async () => {
    const lost = {
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      errors: ["no conversation"],
      startup_failure_reason: "resume_target_not_found",
      session_id: "s1",
    };
    const { p, f } = await startFake({ turns: [[lost]] });
    const fp = await started(f);
    await p.sendUser("続き", [], "");
    await fp.waitLine((l) => l["type"] === "user");
    await sleep(100);
    fp.exit(1);
    const evs = await drain(p);
    expect(count(evs, (ev) => ev.kind === "session_lost")).toBe(1);
    // 続く「終了しました」の error も 1 回だけ出す(session.Manager が session_lost のあとの error を捨てる)
    expect(count(evs, (ev) => ev.kind === "error")).toBe(1);
  });
});

describe("TestProcessSendsInitializeAndYieldsCommands", () => {
  test("ProcessSendsInitializeAndYieldsCommands", async () => {
    const { p, f } = await startFake();
    const got = await p.commands();
    expect(got).toEqual([
      new command.Command({
        name: "compact",
        description: "Clear conversation history but keep a summary in context",
        argumentHint: "<optional custom summarization instructions>",
      }),
      new command.Command({ name: "review-skill", description: "Review the current change", argumentHint: "" }),
      new command.Command({ name: "tsumugi:agent-rules", description: "エージェントの進め方", argumentHint: "" }),
    ]);
    // initialize は 1 回だけ送り、一覧も同じものを返す
    expect(
      f
        .last()
        .received.filter(
          (l) => l["type"] === "control_request" && (l["request"] as { subtype: string }).subtype === "initialize",
        ).length,
    ).toBe(1);
    expect(await p.commands()).toEqual(got);
  });
});

describe("TestProcessCommandsClosesWithoutResponse", () => {
  test("ProcessCommandsClosesWithoutResponse", async () => {
    const { p, f } = await startFake({ answerInitialize: false });
    const fp = await started(f);
    fp.exit(0);
    expect(await p.commands()).toBeUndefined();
    await drain(p);
  });
});

describe("許可確認の取り下げ", () => {
  test("返事の前に CLI が取り下げると期限切れになり、あとの返事は何も送らない", async () => {
    const { p, f } = await startFake();
    const fp = await started(f);
    void fp.request(
      { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" }, tool_use_id: "toolu_1" },
      "req-1",
    );
    const it = p.events()[Symbol.asyncIterator]();
    const asked = timelinetest.open(await until(it, (ev) => ev.kind === "permission_request"));
    expect(asked.at(-1)?.requestID).toBe("req-1");
    fp.cancel("req-1");
    const resolved = timelinetest.open(await until(it, (ev) => ev.kind === "permission_resolved")).at(-1);
    expect(resolved?.requestID).toBe("req-1");
    expect(resolved?.outcome).toBe("expired");
    // 取り下げたあとの返事はエラーにせず、CLI にも送らない
    await p.respondPermission("req-1", true, { command: "ls" }, "");
    await sleep(200);
    expect(f.last().received.filter((l) => l["type"] === "control_response")).toEqual([]);
  });
});

describe("TestActivities", () => {
  test("SDK のメッセージで変わったことを知らせ、許可確認を待つあいだは数えない", async () => {
    const { p, f } = await startFake();
    const fp = await started(f);
    let notified = 0;
    p.onActivities(() => notified++);
    fp.write({
      type: "assistant",
      parent_tool_use_id: null,
      message: { content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } }] },
    });
    await waitFor(() => p.activities().length === 1, 5000);
    expect(notified).toBe(1);
    void fp.request(
      { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" }, tool_use_id: "toolu_1" },
      "req-1",
    );
    await waitFor(() => p.activities().length === 0, 5000);
    await p.respondPermission("req-1", true, { command: "ls" }, "");
    expect(p.activities().map((a) => a.id)).toEqual(["toolu_1"]);
    expect(notified).toBe(3);
  });
});

// --- 実プロセス ---

// 偽の claude のスクリプト。環境変数 TSUMUGI_FAKE_CLAUDE の役を務める(pid のファイルは作業場所に書く)。
//   - sleep: 眠る
//   - stubborn: initialize に答え、中断も stdin の EOF も SIGTERM も無視して居座る
//   - nostdin: stdin を読まずに居座る
//   - eofchild: stdout を受け継いだ子(sleep)を起こして child.pid に書き、initialize に答えて init を出し、stdin の EOF で自分だけ終わる
//   - escape: 子(sleep)を別のプロセスグループに逃がして child.pid に書き、init を出して 0 で終わる
//   - tree: 子(treechild)を起こして child.pid に書き、stdin を読まずに眠る。treechild は孫(sleep)を起こして grandchild.pid に書いて眠る
//   - exit: 子(sleep)を起こして child.pid に書き、0 で終わる
// 起動する子はどれも stdout を受け継ぐ。
const fakeScript = `
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const self = __filename;
const role = process.env.TSUMUGI_FAKE_CLAUDE;
function spawnRole(r, file, detached) {
  const c = spawn(process.execPath, [self], { env: { ...process.env, TSUMUGI_FAKE_CLAUDE: r }, stdio: ["ignore", "inherit", "ignore"], detached: !!detached });
  fs.writeFileSync(file + ".tmp", String(c.pid));
  fs.renameSync(file + ".tmp", file);
  if (detached) c.unref();
}
function line(o) { process.stdout.write(JSON.stringify(o) + "\\n"); }
const init = { type: "system", subtype: "init", session_id: "s1" };
function answerInit(after) {
  let buf = "";
  let done = false;
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => {
    buf += d;
    for (let i = buf.indexOf("\\n"); !done && i >= 0; i = buf.indexOf("\\n")) {
      const l = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (l.type === "control_request" && l.request.subtype === "initialize") {
        done = true;
        line({ type: "control_response", response: { subtype: "success", request_id: l.request_id, response: { commands: [] } } });
        if (after) after();
      }
    }
  });
}
const forever = () => setInterval(() => {}, 1000);
const ignoreSignals = () => { process.on("SIGTERM", () => {}); process.on("SIGINT", () => {}); };
switch (role) {
  case "sleep": forever(); break;
  case "stubborn": ignoreSignals(); answerInit(); forever(); break;
  case "nostdin": ignoreSignals(); forever(); break;
  case "eofchild":
    spawnRole("sleep", "child.pid");
    answerInit(() => line(init));
    process.stdin.on("end", () => process.exit(0));
    break;
  case "escape":
    spawnRole("sleep", "child.pid", true);
    process.stdout.write(JSON.stringify(init) + "\\n", () => process.exit(0));
    break;
  case "tree": spawnRole("treechild", "child.pid"); forever(); break;
  case "treechild": spawnRole("sleep", "grandchild.pid"); forever(); break;
  case "exit": spawnRole("sleep", "child.pid"); process.exit(0); break;
  default: process.exit(2);
}
`;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// pid のファイルができるまで待って読み、テストのあとに止めるものに加える。
async function waitPid(file: string): Promise<number> {
  let pid = 0;
  await waitFor(() => {
    try {
      pid = Number(readFileSync(file, "utf8"));
      return pid > 0;
    } catch {
      return false;
    }
  }, 10_000);
  if (pid <= 0) throw new Error(`${file} が書かれない`);
  leftovers.push(pid);
  return pid;
}

// 偽の claude のスクリプトを spawnGroup で起動する。SDK が渡すコマンドの代わりに、
// テストを流している bun でスクリプトを流す。作業場所・環境変数・signal は SDK が渡したものをそのまま使う。
async function startReal(role: string): Promise<{ p: Process; dir: string }> {
  const o = startOpts();
  const dir = o.cwd.toString();
  const script = path.join(dir, "fake-claude.js");
  writeFileSync(script, fakeScript);
  const spawn = (so: SpawnOptions) =>
    spawnGroup(process.execPath, [script], { cwd: so.cwd, env: so.env, signal: so.signal });
  const p = await new ClaudeAdapter(fakeBin, spawn).start({ ...o, env: [...o.env, `TSUMUGI_FAKE_CLAUDE=${role}`] });
  procs.push(p);
  return { p, dir };
}

// 片づけが上限に当たったときの kill が、同期で、すぐ戻り、投げないことを確かめる。
describe("kill", () => {
  // 起動前(proc が無い)は作れない: SDK は query() の中で同期で spawn を呼び、spawn が投げると start も投げる。
  // そのため、終了後だけを確かめる(起動前の分岐は stop と同じく SDK が起動の前に断ったときのため)。
  test("kill は終了後に投げず、何もしない", async () => {
    const f = fakeSpawner();
    const p = await new ClaudeAdapter(fakeBin, f.spawn).start(startOpts());
    procs.push(p);
    const fp = await started(f);
    await p.stop(1000);
    await drain(p);
    expect(() => p.kill()).not.toThrow();
    expect(fp.killed).toBe(false);
  });

  test("kill は動いている claude を SIGKILL で止め、error を出さない", async () => {
    // stdin が閉じても居座る(kill されるまで終わらない)
    const { p, f } = await startFake({ exitOnEof: false });
    const fp = await started(f);
    p.kill();
    expect(fp.killed).toBe(true);
    expect(fp.signalCode).toBe("SIGKILL");
    expect(await drain(p)).toEqual([]);
  });

  test("kill は、起動したプロセスが killSync を持てば、kill ではなくそれで止める", async () => {
    // spawnGroup の GroupProcess と同じく killSync を持つ偽物(Windows でも taskkill を待ってから戻る側を選ぶか)
    const f = fakeSpawner({ exitOnEof: false });
    let syncs = 0;
    const spawn = (o: SpawnOptions) => {
      const fp = f.spawn(o);
      return Object.assign(fp, {
        killSync: () => {
          syncs++;
          fp.kill("SIGKILL");
        },
      });
    };
    const p = await new ClaudeAdapter(fakeBin, spawn).start(startOpts());
    procs.push(p);
    const fp = await started(f);
    const killed = spyOn(fp, "kill");
    p.kill();
    expect(syncs).toBe(1);
    // kill は killSync の中からの 1 回だけ(ClaudeProcess が直に kill を呼んでいない)
    expect(killed).toHaveBeenCalledTimes(1);
    expect(fp.killed).toBe(true);
    expect(await drain(p)).toEqual([]);
  });
});

describe("TestProcessStopKillsAfterTimeout", () => {
  test("ProcessStopKillsAfterTimeout", async () => {
    // 中断も stdin の EOF も無視して居座る
    const { p } = await startReal("stubborn");
    await sleep(300);
    const start = Date.now();
    await p.stop(300);
    expect(Date.now() - start).toBeLessThan(5000);
    // stop で止めたときはエラーを出さない
    expect(await drain(p)).toEqual([]);
  });
});

describe("TestProcessStopWhenStdinIsFull", () => {
  test("ProcessStopWhenStdinIsFull", async () => {
    // stdin を読まない子。大きな文を送っても stop が詰まらない
    const { p } = await startReal("nostdin");
    await p.sendUser("a".repeat(1 << 20), [], "");
    await sleep(200);
    const start = Date.now();
    await p.stop(300);
    expect(Date.now() - start).toBeLessThan(5000);
    // 止めたあとの送信はエラーになる
    await expect(p.sendUser("もう一度", [], "")).rejects.toThrow("claude に送れません");
    await drain(p);
  });
});

describe("TestProcessStopKillsChildren", () => {
  test.skipIf(onWindows)(
    "ProcessStopKillsChildren",
    async () => {
      // stdout を受け継いだ子を残したまま、stdin の EOF で自分だけ終わる
      const { p, dir } = await startReal("eofchild");
      const child = await waitPid(path.join(dir, "child.pid"));
      await until(p.events()[Symbol.asyncIterator](), (ev) => ev.kind === "session");
      const start = Date.now();
      await p.stop(5000);
      // stdin を閉じてから claude が自分で終わり、残った子をグループごと止める(6 秒より前に終わる)
      expect(Date.now() - start).toBeLessThan(6000);
      expect(await waitFor(() => !alive(child), 5000)).toBe(true);
      await drain(p);
    },
    15_000,
  );
});

describe("TestProcessEventsCloseWhenGrandchildHoldsStdout", () => {
  test.skipIf(onWindows)(
    "ProcessEventsCloseWhenGrandchildHoldsStdout",
    async () => {
      // 子を別のプロセスグループに逃がす。グループごと止めても stdout が閉じない
      const { p, dir } = await startReal("escape");
      const child = await waitPid(path.join(dir, "child.pid"));
      await drain(p, 8000);
      // 前提: 別のグループの孫は生きている
      expect(alive(child)).toBe(true);
    },
    15_000,
  );
});

describe("TestProcessStopKillsJob", () => {
  test.skipIf(!onWindows)(
    "ProcessStopKillsJob",
    async () => {
      // claude → 子 → 孫。どれも stdout を持ったまま眠り、claude は stdin を読まない。Windows は taskkill /T /F で木ごと止める
      const { p, dir } = await startReal("tree");
      const child = await waitPid(path.join(dir, "child.pid"));
      const grandchild = await waitPid(path.join(dir, "grandchild.pid"));
      await p.stop(200);
      expect(await waitFor(() => !alive(child), 5000)).toBe(true);
      expect(await waitFor(() => !alive(grandchild), 5000)).toBe(true);
      await drain(p, 5000);
    },
    15_000,
  );
});

describe("TestProcessExitEndsLeftoverChildren", () => {
  test.skipIf(!onWindows)(
    "ProcessExitEndsLeftoverChildren",
    async () => {
      // claude は stdout を受け継いだ子を残して 0 で終わる。Job Object を使わないので、残った子は止めない
      // (この計画の判断)。ここでは、子が stdout を持ったままでも流れが閉じることを確かめる
      const { p, dir } = await startReal("exit");
      await drain(p, 10_000);
      await waitPid(path.join(dir, "child.pid"));
    },
    15_000,
  );
});

// --- 使用率 ---

// get_usage の返事。rate_limits のほかは使わないので、型を満たす最小の値にする。
function usageResponse(rest: Record<string, unknown>): Record<string, unknown> {
  return {
    session: {
      total_cost_usd: 0,
      total_api_duration_ms: 0,
      total_duration_ms: 0,
      total_lines_added: 0,
      total_lines_removed: 0,
      model_usage: {},
    },
    subscription_type: null,
    behaviors: null,
    ...rest,
  };
}

// get_context_usage の返事。使う項目のほかは空にする。
function contextResponse(percentage: number, totalTokens: number, rawMaxTokens: number): Record<string, unknown> {
  return {
    categories: [],
    totalTokens,
    maxTokens: rawMaxTokens,
    rawMaxTokens,
    percentage,
    gridRows: [],
    model: "claude-opus-5-5",
    memoryFiles: [],
    mcpTools: [],
    agents: [],
    isAutoCompactEnabled: true,
    apiUsage: null,
  };
}

describe("TestPlanUsageReadsWindows", () => {
  test("PlanUsageReadsWindows", async () => {
    const response = usageResponse({
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 42, resets_at: "2026-12-26T09:00:00Z" },
        seven_day: { utilization: 63, resets_at: null },
      },
    });
    const { p, f } = await startFake({ controls: { get_usage: { response } } });
    const fp = await started(f);
    const before = Date.now();
    const got = await p.planUsage();
    expect(got).toBeDefined();
    if (got === undefined) return;
    const plan = got;
    expect(plan.takenAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(plan.fiveHour?.percent).toBe(42);
    expect(plan.fiveHour?.resetsAt).toEqual(new Date("2026-12-26T09:00:00Z"));
    expect(plan.weekly?.percent).toBe(63);
    expect(plan.weekly?.resetsAt).toBeUndefined();
    // 手元の記録を読む分は飛ばしてもらう
    const req = await fp.waitLine(
      (l) => l["type"] === "control_request" && (l["request"] as { subtype?: unknown })["subtype"] === "get_usage",
    );
    expect((req["request"] as { skip_behaviors?: unknown })["skip_behaviors"]).toBe(true);
  });
});

describe("TestPlanUsageUnavailable", () => {
  test("PlanUsageUnavailable", async () => {
    const response = usageResponse({ rate_limits_available: false, rate_limits: null });
    const { p, f } = await startFake({ controls: { get_usage: { response } } });
    await started(f);
    expect(await p.planUsage()).toBeUndefined();
  });
});

describe("TestContextUsageReadsPercentage", () => {
  test("ContextUsageReadsPercentage", async () => {
    const response = contextResponse(42, 84000, 200000);
    const { p, f } = await startFake({ controls: { get_context_usage: { response } } });
    const fp = await started(f);
    const got = await p.contextUsage();
    expect(got).toBeDefined();
    if (got === undefined) return;
    expect(got.percent).toBe(42);
    expect(got.tokens).toBe(84000);
    expect(got.maxTokens).toBe(200000);
    // 内訳を数える API の呼び出しを省いてもらう
    const req = await fp.waitLine(
      (l) =>
        l["type"] === "control_request" && (l["request"] as { subtype?: unknown })["subtype"] === "get_context_usage",
    );
    expect((req["request"] as { detail?: unknown })["detail"]).toBe("summary");
  });
});

describe("TestContextUsageOverLimit", () => {
  test("ContextUsageOverLimit", async () => {
    const response = contextResponse(112, 224000, 200000);
    const { p, f } = await startFake({ controls: { get_context_usage: { response } } });
    await started(f);
    const got = await p.contextUsage();
    expect(got?.percent).toBe(112);
  });
});

describe("TestUsageFailsQuietly", () => {
  test("UsageFailsQuietly", async () => {
    const { p, f } = await startFake({
      controls: { get_usage: { error: "使えません" }, get_context_usage: { error: "使えません" } },
    });
    await started(f);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await p.planUsage()).toBeUndefined();
      expect(await p.contextUsage()).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("TestContextUsageMissingTokens", () => {
  test("ContextUsageMissingTokens", async () => {
    // 割合はあってもトークン数か上限が読めなければ、0 を入れずに取れなかったことにする
    const noTokens = { ...contextResponse(42, 84000, 200000), totalTokens: null };
    const noMax = { ...contextResponse(42, 84000, 200000), rawMaxTokens: "200000" };
    for (const response of [noTokens, noMax]) {
      const { p, f } = await startFake({ controls: { get_context_usage: { response } } });
      await started(f);
      expect(await p.contextUsage()).toBeUndefined();
    }
  });
});

// 偽のプロセスで、使用率の問い合わせの上限を短くした ClaudeProcess を直に起動する。
async function startDirect(fake: FakeOptions, usageTimeoutMs: number) {
  const f = fakeSpawner(fake);
  const p = new ClaudeProcess((parts) => ({ ...parts, pathToClaudeCodeExecutable: fakeBin }), f.spawn, {
    usageTimeoutMs,
  });
  procs.push(p);
  await started(f);
  return p;
}

describe("TestUsageTimesOut", () => {
  test("UsageTimesOut", async () => {
    // CLI が答えなければ、上限の時間のあとに取れなかったことにする(投げない)
    const p = await startDirect({ controls: { get_usage: { silent: true }, get_context_usage: { silent: true } } }, 50);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const [plan, ctx] = await Promise.all([p.planUsage(), p.contextUsage()]);
      expect(plan).toBeUndefined();
      expect(ctx).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("TestUsageSyncThrow", () => {
  test("UsageSyncThrow", async () => {
    // 試験的な API の名前が変わって消えた(呼ぶと同期で TypeError)ときも、投げずに取れなかったことにする。
    // SDK の Query のクラスは出されていないので、使い捨ての query からプロトタイプを取って差し替える
    const throwaway = query({
      prompt: (async function* (): AsyncGenerator<SDKUserMessage> {})(),
      options: { pathToClaudeCodeExecutable: fakeBin, spawnClaudeCodeProcess: fakeSpawner().spawn },
    });
    throwaway.close();
    const proto = Object.getPrototypeOf(throwaway) as Query;
    const gone = () => {
      throw new TypeError("is not a function");
    };
    const spies = [
      spyOn(proto, "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET").mockImplementation(gone),
      spyOn(proto, "getContextUsage").mockImplementation(gone),
    ];
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const p = await startDirect({}, 5000);
      expect(await p.planUsage()).toBeUndefined();
      expect(await p.contextUsage()).toBeUndefined();
      for (const s of spies) expect(s).toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
      for (const s of spies) s.mockRestore();
    }
  });
});

describe("TestApplySandbox", () => {
  const sb = (p: string): sandbox.Scope => ({
    allowWrite: [fspath.newAbs(p)],
    denyWrite: [],
    denyRead: [fspath.newAbs(path.join(p, "remote"))],
  });

  // flag の設定を送る要求(apply_flag_settings)が運ぶ sandbox を待つ。
  async function applied(fp: FakeProcess): Promise<unknown> {
    const req = await fp.waitLine(
      (l) =>
        l["type"] === "control_request" && (l["request"] as { subtype?: unknown })["subtype"] === "apply_flag_settings",
    );
    return ((req["request"] as { settings?: { sandbox?: unknown } })["settings"] ?? {}).sandbox;
  }

  // 範囲を付けてアダプターから起動する。本物の ssh を流さないよう、無い ssh を渡す(SSH_AUTH_SOCK だけになったと warn が出る)。
  // 設定を stdin で渡すので、claude が受け取ったと答えるまで SDK はほかの要求を送らない。
  async function startSandboxed(first: string, fake: FakeOptions = {}) {
    const f = fakeSpawner({ ...fake, initialize: { settings_applied: true } });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const a = new ClaudeAdapter(fakeBin, f.spawn, path.join(tempDir(), "ssh-missing"));
      const p = await a.start({ ...startOpts(), sandbox: sb(first) });
      procs.push(p);
      return { p, fp: await started(f) };
    } finally {
      warn.mockRestore();
    }
  }

  test("組み立てに渡した範囲の指定を、flag の設定の sandbox として送る", async () => {
    const f = fakeSpawner({});
    const env: SandboxEnv = { home: tempDir(), env: {}, sockets: [] };
    const p = new ClaudeProcess((parts) => ({ ...parts, pathToClaudeCodeExecutable: fakeBin }), f.spawn, {
      sandboxSettings: (s) => sandboxSettings(s, env),
    });
    procs.push(p);
    const fp = await started(f);
    const wt = tempDir();
    await p.applySandbox(sb(wt));
    expect(await applied(fp)).toEqual(sandboxSettings(sb(wt), env));
    expect(await applied(fp)).toMatchObject({ filesystem: { denyRead: [path.join(wt, "remote")] } });
  });

  test("アダプターは起動のときと同じ環境で組む", async () => {
    const next = tempDir();
    const { p, fp } = await startSandboxed(tempDir());
    const init = await fp.waitLine(
      (l) => l["type"] === "control_request" && (l["request"] as { subtype?: unknown })["subtype"] === "initialize",
    );
    const atStart = (init["request"] as { settings: { sandbox: SandboxSettings } }).settings.sandbox;
    await p.applySandbox(sb(next));
    // 範囲はキャッシュのあとに続くので、書ける所は最後の 1 つだけが替わる。読ませない所は丸ごと替わる
    const allow = atStart.filesystem?.allowWrite ?? [];
    expect(await applied(fp)).toEqual({
      ...atStart,
      filesystem: {
        ...atStart.filesystem,
        allowWrite: [...allow.slice(0, -1), next],
        denyRead: [path.join(next, "remote")],
      },
    });
  });

  test("上限の時間のうちに答えが無ければ投げる", async () => {
    const f = fakeSpawner({ controls: { apply_flag_settings: { silent: true } } });
    const env: SandboxEnv = { home: tempDir(), env: {}, sockets: [] };
    const p = new ClaudeProcess((parts) => ({ ...parts, pathToClaudeCodeExecutable: fakeBin }), f.spawn, {
      sandboxSettings: (s) => sandboxSettings(s, env),
      applyTimeoutMs: 50,
    });
    procs.push(p);
    await started(f);
    const err = await p.applySandbox(sb(tempDir())).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(
      "claude がサンドボックスの範囲を受け付けません: 50 ミリ秒のうちに答えがありません",
    );
  });

  test("claude が断ったら投げる", async () => {
    const { p } = await startSandboxed(tempDir(), { controls: { apply_flag_settings: { error: "使えません" } } });
    await expect(p.applySandbox(sb(tempDir()))).rejects.toThrow("使えません");
  });
});

describe("applyChoice", () => {
  const start = async (controls: FakeOptions["controls"] = {}) => {
    const { p, f } = await startFake({ controls });
    return { p, fp: await started(f) };
  };

  test("選んだものだけを flag の設定として送る", async () => {
    const { p, fp } = await start();
    await p.applyChoice(new model.Choice({ ai: "claude", model: model.newID("opus"), effort: "" }));
    const req = await fp.waitLine((l) => l["type"] === "control_request" && subtypeOf(l) === "apply_flag_settings");
    expect((req["request"] as { settings: unknown }).settings).toEqual({ model: "opus" });
  });

  test("断られたら、理由を残した ConflictError を投げる", async () => {
    const { p } = await start({ apply_flag_settings: { error: "使えないモデルです" } });
    const err = await p
      .applyChoice(new model.Choice({ ai: "claude", model: model.newID("opus"), effort: "max" }))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe("いまの状態ではできません: モデルを切り替えられません: 使えないモデルです");
  });
});

describe("applied", () => {
  const models = [
    { value: "default", resolvedModel: "claude-opus-5-6", displayName: "Default (recommended)", description: "" },
    { value: "opus", resolvedModel: "claude-opus-5-6", displayName: "Opus 5.6", description: "" },
  ];
  const ask = async (applied: unknown) => {
    const { p, f } = await startFake({
      initialize: { models },
      controls: { get_settings: { response: { effective: {}, sources: [], applied } } },
    });
    await started(f);
    return p.applied();
  };

  test("モデルの ID を一覧の表示名にし、エフォートと一緒に返す", async () => {
    const want = { name: "Opus 5.6", effort: "medium" };
    expect(await ask({ model: "claude-opus-5-6", effort: "medium" })).toEqual(want as never);
    expect(await ask({ model: "claude-opus-5-6[1m]", effort: "medium" })).toEqual(want as never);
  });

  test("一覧に無いモデルは ID のまま、エフォートが無ければ空にする", async () => {
    expect(await ask({ model: "my-model", effort: null })).toEqual({ name: "my-model", effort: "" });
  });

  test("読めない返事と、断られたときは、投げずに ok を false にする", async () => {
    expect(await ask(undefined)).toBeUndefined();
    const { p, f } = await startFake({ controls: { get_settings: { error: "使えません" } } });
    await started(f);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await p.applied()).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

function subtypeOf(l: Record<string, unknown>): unknown {
  return (l["request"] as { subtype?: unknown })["subtype"];
}

describe("画像つきの送信", () => {
  const image = (file: string) =>
    new attachment.Attachment({
      id: attachment.newID(),
      name: attachment.newName(file),
      path: fspath.newAbs(file),
      size: 3,
      media: "image/png",
      inline: true,
    });

  test("画像を文の前に並べ、読めない画像は除いて文を届ける", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const dir = tempDir();
      const file = path.join(dir, "a.png");
      writeFileSync(file, "abc");
      const { p, f } = await startFake();
      const fp = await started(f);
      await p.sendUser("見て", [image(file), image(path.join(dir, "gone.png"))], "");
      const line = await fp.waitLine((l) => l["type"] === "user");
      expect((line["message"] as { content: unknown }).content).toEqual([
        { type: "image", source: { type: "base64", media_type: "image/png", data: "YWJj" } },
        { type: "text", text: "見て" },
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});
