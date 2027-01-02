import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import type { Process, StartOptions, ToolSpec } from "../../../app/session/cli";
import { newSessionID } from "../../../domain/agent/agent";
import type * as attachment from "../../../domain/attachment/attachment";
import { ConflictError } from "../../../domain/errors";
import * as fspath from "../../../domain/fspath/fspath";
import * as model from "../../../domain/model/model";
import type * as sandbox from "../../../domain/sandbox/sandbox";
import type * as timeline from "../../../domain/timeline/timeline";
import { drain, removeTemps, startOpts, tempDir, until } from "../claude/testutil.test";
import { CodexAdapter } from "./adapter";
import { FakeCodex, Refusal, threadID } from "./fake.test";
import { obj, str } from "./json";

afterEach(removeTemps);

type Started = { codex: FakeCodex; p: Process; it: AsyncIterator<timeline.Event> };

async function start(over: Partial<StartOptions> = {}, codex = new FakeCodex()): Promise<Started> {
  const p = await new CodexAdapter(codex.openGuard, process.execPath, codex.spawn).start({ ...startOpts(), ...over });
  return { codex, p, it: p.events()[Symbol.asyncIterator]() };
}

const failure = (p: Promise<unknown>) => p.then(() => undefined).catch((e: unknown) => e as Error);
const choice = (name: string | undefined, effort: model.Effort = "") =>
  new model.Choice({ ai: "openai", model: name === undefined ? undefined : model.newID(name), effort });
const resumed = { resume: newSessionID(threadID) };
// codex の出す文には、利用者の config.toml の行がそのまま入ることがある
const secret = `config.toml:3:1: だめ\n3 | experimental_bearer_token = "sk-secret"`;
const hint = "詳しい理由はログにあります";
const refused = `codex に要求を断られました。${hint}`;
const textOf = (params: unknown) => str(obj((obj(params)["input"] as unknown[]).at(-1))["text"]);

function scope(...writes: string[]): sandbox.Scope {
  return { allowWrite: writes.map((w) => fspath.newAbs(path.resolve(w))), denyWrite: [], denyRead: [] };
}

describe("送信", () => {
  test("ターンを始め、セッションと応答を記録にする", async () => {
    const { codex, p, it } = await start();
    await p.sendUser("やって", [], "m1", "r1");
    expect(await codex.got("turn/start")).toMatchObject({ threadId: threadID, clientUserMessageId: "m1" });
    codex.last.item("completed", "turn-1", { type: "agentMessage", id: "a1", text: "はい" });
    codex.last.end("turn-1");
    const evs = await until(it, (e) => e.kind === "turn_end");
    expect(evs.map((e) => e.kind)).toEqual(["session", "message", "turn_end"]);
    expect(evs[0]).toMatchObject({ sessionID: threadID });
    expect(evs[1]).toMatchObject({ text: "はい", messageID: "turn-1:a1", replyTo: ["r1"] });
    await p.stop(1000);
  });

  test("守りが断った道具を、本筋のターンの分だけ失敗として記録にする", async () => {
    const { codex, p, it } = await start();
    await p.sendUser("やって", [], "m1", "r1");
    await until(it, (e) => e.kind === "session");
    const deny = codex.guards[0]?.deny;
    const command = "*** Begin Patch\n*** Delete File: ../a.txt\n*** End Patch";
    const of = { toolUseID: "c1", tool: "apply_patch", input: { command }, reason: "担当の外です" };
    deny?.({ ...of, turnID: "turn-sub", toolUseID: "c0" });
    deny?.({ ...of, turnID: "turn-1" });
    codex.last.end("turn-1");
    const evs = await until(it, (e) => e.kind === "turn_end");
    expect(evs.slice(0, -1)).toEqual([
      {
        kind: "tool_use",
        at: expect.any(Date) as Date,
        toolUseID: "c1",
        toolName: "apply_patch",
        input: { file_path: "../a.txt", patch: command },
        replyTo: ["r1"],
      },
      { kind: "tool_result", at: expect.any(Date) as Date, toolUseID: "c1", output: "担当の外です", isError: true },
    ]);
    await p.stop(1000);
  });

  test("作業中はそのターンに渡す。中断で捨てられた発言は、次のターンで送り直す", async () => {
    const { codex, p } = await start();
    await p.sendUser("1", [], "m1");
    await p.sendUser("2", [], "m2");
    await p.sendUser("3", [], "m3");
    expect(await codex.got("turn/steer")).toMatchObject({ expectedTurnId: "turn-1", clientUserMessageId: "m2" });
    await codex.got("turn/steer", 2);
    // 2 は読まれ、3 は読まれないまま中断される
    codex.last.item("completed", "turn-1", { type: "userMessage", id: "u2", clientId: "m2" });
    await p.interrupt();
    expect(await codex.got("turn/start", 2)).toMatchObject({ clientUserMessageId: "m3" });
    await p.stop(1000);
    expect(codex.params("turn/start")).toHaveLength(2);
  });

  test("渡せないターンのあいだは待たせ、終わってから新しいターンで送る", async () => {
    const { codex, p } = await start();
    codex.on("turn/steer", () => {
      throw new Refusal("ActiveTurnNotSteerable");
    });
    await p.sendUser("1", [], "m1");
    await p.sendUser("2", [], "m2");
    expect(codex.params("turn/start")).toHaveLength(1);
    codex.last.end("turn-1");
    expect(await codex.got("turn/start", 2)).toMatchObject({ clientUserMessageId: "m2" });
    await p.stop(1000);
  });

  test("返事より先にターンが終わっても、次は新しいターンで送る", async () => {
    const { codex, p } = await start();
    codex.on("turn/start", (_, s) => {
      const id = codex.begin(s);
      s.end(id);
      return { turn: { id } };
    });
    await p.sendUser("1", [], "m1");
    await p.sendUser("2", [], "m2");
    expect(codex.params("turn/start")).toHaveLength(2);
    expect(codex.params("turn/steer")).toEqual([]);
    await p.stop(1000);
  });

  test("溜めた発言をあとで送れなければ、codex の出した文を含まない理由を記録に残す", async () => {
    const { codex, p, it } = await start();
    await p.sendUser("/compact", [], "m1");
    await p.sendUser("次", [], "m2");
    codex.on("turn/start", () => {
      throw new Refusal(secret);
    });
    codex.last.end(codex.begin(codex.last));
    const evs = await until(it, (e) => e.kind === "error");
    expect(evs.at(-1)).toMatchObject({
      text: `送れなかったメッセージがあります。次に送信したときに届けます: ${refused}`,
    });
    await p.stop(1000);
  });

  test("断られたら投げ、次の送信で一緒に送らない", async () => {
    const { codex, p } = await start();
    codex.on("turn/start", () => {
      throw new Refusal(secret);
    });
    const err = await failure(p.sendUser("1", [], "m1"));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err?.message).toBe(`いまの状態ではできません: メッセージを送れません: ${refused}`);
    codex.on("turn/start", () => ({ turn: { id: codex.begin(codex.last) } }));
    await p.sendUser("2", [], "m2");
    expect(codex.params("turn/start").map((x) => x["clientUserMessageId"])).toEqual(["m1", "m2"]);
    await p.stop(1000);
  });

  test("「/スキル」はスキルの指定に、「/compact」は圧縮にする", async () => {
    const { codex, p } = await start();
    await p.sendUser("/agent-rules を読んで", [], "m1");
    expect((await codex.got("turn/start"))["input"]).toEqual([
      { type: "text", text: "$agent-rules を読んで", text_elements: [] },
      { type: "skill", name: "agent-rules", path: "/skills/agent-rules" },
    ]);
    codex.last.end("turn-1");
    await p.sendUser("/compact", [], "m2");
    expect(await codex.got("thread/compact/start")).toEqual({ threadId: threadID });
    await p.stop(1000);
  });

  test("圧縮の途中の発言は、圧縮が終わってから送る", async () => {
    const { codex, p } = await start(resumed);
    await p.sendUser("/compact", [], "m1");
    await p.sendUser("次", [], "m2");
    expect(codex.params("turn/start")).toEqual([]);
    codex.last.end(codex.begin(codex.last));
    expect(textOf(await codex.got("turn/start"))).toBe("次");
    await p.stop(1000);
  });

  test("画像は場所で渡し、読めないものは除く", async () => {
    const { codex, p } = await start();
    const file = path.join(tempDir(), "a.png");
    writeFileSync(file, "x");
    const images = [file, `${file}.none`].map((f) => ({ path: fspath.newAbs(f) }) as attachment.Attachment);
    await p.sendUser("見て", images, "m1");
    expect((await codex.got("turn/start"))["input"]).toEqual([
      { type: "localImage", path: file },
      { type: "text", text: "見て", text_elements: [] },
    ]);
    await p.stop(1000);
  });
});

describe("再開", () => {
  test("「既定」なら、利用者の設定のモデルを渡す", async () => {
    const { codex, p } = await start(resumed);
    const got = await codex.got("thread/resume");
    expect(got).toMatchObject({
      threadId: threadID,
      model: "gpt-5.5",
      modelProvider: "openai",
      permissions: "tsumugi",
    });
    expect(got).not.toHaveProperty("config");
    expect(got).not.toHaveProperty("dynamicTools");
    await p.stop(1000);
  });

  test("設定にモデルが無ければ、Codex の初期のモデルを渡す", async () => {
    const codex = new FakeCodex();
    codex.on("config/read", () => ({ config: { model: null, model_provider: null } }));
    const { p } = await start(resumed, codex);
    const got = await codex.got("thread/resume");
    expect(got["model"]).toBe("gpt-6.2-sol");
    expect(got).not.toHaveProperty("modelProvider");
    await p.stop(1000);
  });

  test("選んだモデルとエフォートは、再開のたびに渡す", async () => {
    const { codex, p } = await start({ ...resumed, choice: choice("gpt-6.2-sol", "high") });
    const got = await codex.got("thread/resume");
    expect(got).toMatchObject({ model: "gpt-6.2-sol", config: { model_reasoning_effort: "high" } });
    expect(codex.params("config/read")).toEqual([]);
    await p.stop(1000);
  });

  test("モデルが分からなければ、起動を断る", async () => {
    const codex = new FakeCodex();
    codex.on("config/read", () => ({ config: {} }));
    codex.on("model/list", () => ({ data: [] }));
    const err = await failure(start(resumed, codex));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err?.message).toBe("いまの状態ではできません: Codex の既定のモデルが分かりません。モデルを選んでください");
  });

  test("会話の記録が無ければ、最初の発言で session_lost を出して終わる", async () => {
    const codex = new FakeCodex();
    codex.on("thread/resume", () => {
      throw new Refusal(`no rollout found for thread id ${threadID}`);
    });
    const { p } = await start(resumed, codex);
    await p.sendUser("続き", [], "m1");
    expect((await drain(p)).map((e) => e.kind)).toEqual(["session_lost"]);
    expect(codex.params("turn/start")).toEqual([]);
  });
});

describe("書き直し", () => {
  const user = (id: string) => ({ item: { type: "userMessage", id } });
  const said = (id: string) => ({ item: { type: "agentMessage", id } });

  function history(items: unknown[]): FakeCodex {
    const codex = new FakeCodex();
    codex.on("thread/turns/list", (p) =>
      p["cursor"] === undefined
        ? { data: [{ id: "t1" }], nextCursor: "n" }
        : { data: [{ id: "t2" }], nextCursor: null },
    );
    codex.on("thread/items/list", () => ({ data: items, nextCursor: null }));
    return codex;
  }

  test("最初の送信の直前に、戻り先の次のターンから後を消す", async () => {
    const { codex, p } = await start({ ...resumed, resumeAt: "t1:a1" }, history([user("u1"), said("a1")]));
    expect(codex.params("thread/revert")).toEqual([]);
    await p.sendUser("直した", [], "m1");
    expect(codex.params("thread/revert")).toEqual([{ threadId: threadID, beforeTurnId: "t2" }]);
    const order = codex.received.map((r) => r.method).filter((m) => m === "thread/revert" || m === "turn/start");
    expect(order).toEqual(["thread/revert", "turn/start"]);
    codex.last.end("turn-1");
    await p.sendUser("次", [], "m2");
    expect(codex.params("thread/revert")).toHaveLength(1);
    await p.stop(1000);
  });

  test("戻り先が最後のターンなら、何も消さない", async () => {
    const { codex, p } = await start({ ...resumed, resumeAt: "t2:a1" }, history([user("u1"), said("a1")]));
    await p.sendUser("直した", [], "m1");
    expect(codex.params("thread/revert")).toEqual([]);
    await p.stop(1000);
  });

  test("作業の途中で送った発言には戻れない", async () => {
    const codex = history([user("u1"), said("a1"), user("u2"), said("a2")]);
    const err = await failure(start({ ...resumed, resumeAt: "t1:a1" }, codex));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err?.message).toBe("いまの状態ではできません: この発言は、作業の途中で送ったので編集できません");
    expect(codex.last.exitCode).not.toBeNull();
  });

  test("戻り先のターンが無ければ、記録が無いものとして始め直す", async () => {
    const { p } = await start({ ...resumed, resumeAt: "t9:a1" }, history([]));
    await p.sendUser("直した", [], "m1");
    expect((await drain(p)).map((e) => e.kind)).toEqual(["session_lost"]);
  });
});

describe("許可確認", () => {
  async function asking(): Promise<Started & { request: timeline.PermissionRequestEvent }> {
    const s = await start();
    await s.p.sendUser("1", [], "m1");
    s.codex.last.item("started", "turn-1", { type: "commandExecution", id: "c1", command: "ls" });
    s.codex.last.ask(7, "item/commandExecution/requestApproval", {
      threadId: threadID,
      turnId: "turn-1",
      itemId: "c1",
      command: "ls",
    });
    const evs = await until(s.it, (e) => e.kind === "permission_request");
    return { ...s, request: evs.at(-1) as timeline.PermissionRequestEvent };
  }

  test("答えを返す。待つあいだは、動いているものに数えない", async () => {
    const { codex, p, request } = await asking();
    expect(request).toMatchObject({ toolName: "Bash", input: { command: "ls" } });
    expect(p.activities()).toEqual([]);
    await p.respondPermission(request.requestID, true, {}, "");
    expect(p.activities()).toHaveLength(1);
    expect(await codex.got("response")).toEqual({ id: 7, result: { decision: "accept" } });
    await p.respondPermission(request.requestID, false, {}, "");
    await p.stop(1000);
    expect(codex.params("response")).toHaveLength(1);
  });

  test("取り下げられたら期限切れにし、あとの答えは送らない", async () => {
    const { codex, p, it, request } = await asking();
    codex.last.notify("serverRequest/resolved", { threadId: threadID, requestId: 7 });
    const evs = await until(it, (e) => e.kind === "permission_resolved");
    expect(evs.at(-1)).toMatchObject({ requestID: request.requestID, outcome: "expired" });
    await p.respondPermission(request.requestID, true, {}, "");
    await p.stop(1000);
    expect(codex.params("response")).toEqual([]);
  });

  test("知らない要求は断る", async () => {
    const { codex, p } = await start();
    codex.last.ask(9, "account/chatgptAuthTokens/refresh", {});
    expect(await codex.got("response")).toMatchObject({ id: 9, error: { code: -32601 } });
    await p.stop(1000);
  });
});

describe("道具", () => {
  const launch: ToolSpec = {
    name: "ws_launch",
    description: "起動する",
    input: { command: { description: "コマンド", optional: false } },
    handle: async (args, signal, ask) => {
      const ok = (await ask?.({ command: args["command"] ?? "" }, signal)) ?? false;
      return { text: ok ? "起動した" : "断られた", isError: !ok };
    },
  };
  const call = (codex: FakeCodex) =>
    codex.last.ask(3, "item/tool/call", {
      threadId: threadID,
      turnId: "turn-1",
      callId: "d1",
      tool: "ws_launch",
      arguments: { command: "bun dev" },
    });

  test("道具が求めた確認を出し、答えを待ってから結果を返す", async () => {
    const { codex, p, it } = await start({ tools: [launch] });
    await p.sendUser("1", [], "m1");
    call(codex);
    const req = (await until(it, (e) => e.kind === "permission_request")).at(-1) as timeline.PermissionRequestEvent;
    expect(req).toMatchObject({ toolName: "mcp__tsumugi__ws_launch", input: { command: "bun dev" } });
    await p.respondPermission(req.requestID, true, {}, "");
    expect(await codex.got("response")).toEqual({
      id: 3,
      result: { contentItems: [{ type: "inputText", text: "起動した" }], success: true },
    });
    await p.stop(1000);
  });

  test("ターンが終わったら、道具を取り消して確認を期限切れにする", async () => {
    const { codex, p, it } = await start({ tools: [launch] });
    await p.sendUser("1", [], "m1");
    call(codex);
    await until(it, (e) => e.kind === "permission_request");
    await p.interrupt();
    const evs = await until(it, (e) => e.kind === "turn_end");
    expect(evs.map((e) => e.kind)).toEqual(["permission_resolved", "turn_end"]);
    await p.stop(1000);
    expect(codex.params("response")).toEqual([]);
  });
});

describe("applySandbox", () => {
  test("次のターンの前に、最後の範囲で 1 回だけ起こし直して会話を続ける", async () => {
    const { codex, p } = await start({ sandbox: scope("/a") });
    await p.sendUser("1", [], "m1");
    await p.applySandbox(scope("/b"));
    await p.applySandbox(scope("/c"));
    // 作業中のターンはそのまま続ける
    await p.sendUser("2", [], "m2");
    expect(codex.guards).toHaveLength(1);
    codex.last.item("completed", "turn-1", { type: "userMessage", id: "u", clientId: "m2" });
    const old = codex.last;
    old.end("turn-1");
    await p.sendUser("3", [], "m3");
    expect(codex.guards.map((g) => [g.opts.sandbox, g.closed])).toEqual([
      [scope("/a"), true],
      [scope("/c"), false],
    ]);
    expect(old.exitCode).toBe(0);
    expect(await codex.got("thread/resume")).toMatchObject({ threadId: threadID });
    expect(codex.received.findLast((r) => r.method === "turn/start")?.server).toBe(codex.last);
    await p.stop(1000);
    expect(codex.guards.every((g) => g.closed)).toBe(true);
  });

  test("まだ何も送っていなければ、新しい会話で始め直す", async () => {
    const { codex, p } = await start({ sandbox: scope("/a") });
    await p.applySandbox(scope("/b"));
    await p.sendUser("1", [], "m1");
    expect(codex.params("thread/start")).toHaveLength(2);
    expect(codex.params("thread/resume")).toEqual([]);
    await p.stop(1000);
  });

  test("同じ範囲か、縛らずに起動したときは、起こし直さない", async () => {
    for (const [before, after] of [
      [scope("/a"), scope("/a")],
      [undefined, scope("/a")],
    ]) {
      const { codex, p } = await start({ sandbox: before });
      await p.applySandbox(after as sandbox.Scope);
      await p.sendUser("1", [], "m1");
      expect(codex.guards).toHaveLength(1);
      await p.stop(1000);
    }
  });

  test("起こし直せなければ、古い範囲のまま送らずに失敗にする。次の送信でやり直す", async () => {
    const { codex, p } = await start({ sandbox: scope("/a") });
    await p.applySandbox(scope("/b"));
    codex.on("skills/extraRoots/set", () => {
      throw new Refusal(secret);
    });
    const err = await failure(p.sendUser("1", [], "m1"));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err?.message).toBe(`いまの状態ではできません: サンドボックスの範囲を変えられません: ${refused}`);
    expect(codex.params("turn/start")).toEqual([]);
    codex.on("skills/extraRoots/set", () => ({}));
    await p.sendUser("2", [], "m2");
    expect(codex.params("turn/start").map(textOf)).toEqual(["2"]);
    await p.stop(1000);
    expect(codex.guards.every((g) => g.closed)).toBe(true);
  });

  test("止めたあとに会話を開けなければ、理由を残して終わる", async () => {
    const { codex, p } = await start({ ...resumed, sandbox: scope("/a") });
    await p.applySandbox(scope("/b"));
    codex.on("thread/resume", () => {
      throw new Refusal(secret);
    });
    expect(await failure(p.sendUser("1", [], "m1"))).toBeInstanceOf(ConflictError);
    const evs = await drain(p);
    expect(evs).toMatchObject([
      { kind: "error", text: `いまの状態ではできません: サンドボックスの範囲を変えられません: ${refused}` },
    ]);
    expect(codex.guards.every((g) => g.closed)).toBe(true);
  });
});

describe("モデルと使用量", () => {
  test("実際のモデルは表示名で返し、切り替えを映す", async () => {
    const { codex, p } = await start();
    expect(await p.applied()).toEqual({ name: "GPT-6.2 Sol", effort: "medium" });
    await p.applyChoice(choice("gpt-6.2-sol", "high"));
    expect(await codex.got("thread/settings/update")).toEqual({
      threadId: threadID,
      model: "gpt-6.2-sol",
      effort: "high",
    });
    expect(await p.applied()).toEqual({ name: "GPT-6.2 Sol", effort: "high" });
    await p.stop(1000);
  });

  test("切り替えを断られたら ConflictError", async () => {
    const { codex, p } = await start();
    codex.on("thread/settings/update", () => {
      throw new Refusal(secret);
    });
    for (const [want, what] of [
      [choice("x", "high"), "モデルを x（エフォートは high）に"],
      [choice("x"), "モデルを x に"],
      [choice(undefined, "high"), "エフォートを high に"],
    ] as const) {
      const err = await failure(p.applyChoice(want));
      expect(err).toBeInstanceOf(ConflictError);
      expect(err?.message).toBe(
        `いまの状態ではできません: ${what}切り替えられません: codex に要求を断られました。別のモデルかエフォートを選んでください。${hint}`,
      );
    }
    await p.stop(1000);
  });

  test("コンテキストの使用量は、再開の返事より先に届いても読む", async () => {
    const codex = new FakeCodex();
    codex.on("thread/resume", (params, s) => {
      const tokenUsage = { last: { totalTokens: 50 }, modelContextWindow: 200 };
      s.notify("thread/tokenUsage/updated", { threadId: threadID, turnId: "t", tokenUsage });
      return { thread: { id: params["threadId"] }, model: "gpt-5.5" };
    });
    const { p } = await start(resumed, codex);
    expect(await p.contextUsage()).toMatchObject({ percent: 25 });
    await p.stop(1000);
  });

  test("プランの使用率を問い合わせる。ログインしていないか断られたら undefined", async () => {
    const { codex, p } = await start();
    codex.on("account/rateLimits/read", () => ({ rateLimits: { primary: { usedPercent: 40 } } }));
    expect(await p.planUsage()).toMatchObject({ windows: [{ percent: 40 }] });
    for (const message of ["chatgpt authentication required to read rate limits", "だめ"]) {
      codex.on("account/rateLimits/read", () => {
        throw new Refusal(message);
      });
      expect(await p.planUsage()).toBeUndefined();
    }
    await p.stop(1000);
  });

  test("コマンドとモデルの一覧を返す", async () => {
    const { p } = await start();
    expect((await p.commands())?.map((c) => c.name)).toEqual(["agent-rules", "compact"]);
    expect((await p.models())?.map((m) => m.id.toString())).toEqual(["gpt-6.2-sol"]);
    await p.stop(1000);
  });
});

describe("終わり", () => {
  test("ターンの失敗の理由は、利用者が手を打てるよう、codex の文のまま残す", async () => {
    const { codex, p, it } = await start();
    await p.sendUser("1", [], "m1");
    const message = "Your access token could not be refreshed. Please log out and sign in again.";
    codex.last.end("turn-1", { status: "failed", error: { message } });
    const evs = await until(it, (e) => e.kind === "turn_end");
    expect(evs.at(-1)).toMatchObject({ isError: true, text: message });
    await p.stop(1000);
  });

  test("自分で止めたときは error を出さない", async () => {
    const { p } = await start();
    await p.stop(1000);
    expect(await drain(p)).toEqual([]);
    expect(await failure(p.sendUser("1", [], "m1"))).toBeInstanceOf(Error);
  });

  test("勝手に終わったら、理由を error に出して守りを片づける", async () => {
    const { codex, p } = await start();
    codex.last.stderr.write(secret);
    codex.last.exit(101);
    expect(await drain(p)).toMatchObject([{ kind: "error", text: `codex が終了しました（コード 101）。${hint}` }]);
    expect(codex.guards.map((g) => g.closed)).toEqual([true]);
  });

  test("kill はすぐ止める", async () => {
    const { codex, p } = await start();
    p.kill();
    expect(codex.last.exitCode).not.toBeNull();
    expect(await drain(p)).toEqual([]);
  });
});
