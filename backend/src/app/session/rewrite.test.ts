import { describe, expect, spyOn, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as attachment from "../../domain/attachment/attachment";
import { ConflictError, ValidationError } from "../../domain/errors";
import type * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import * as timelinetest from "../../timelinetest/timelinetest";
import {
  deliver,
  type Env,
  events,
  fromEvent,
  lose,
  newEnv,
  newEnvWith,
  newTask,
  now,
  permissionEvent,
  queued,
  saved,
  send,
  turnEnd,
  waitFor,
  waitStarts,
  waitStatus,
} from "./helpers.test";

const session = (id: string) => timelinetest.event({ kind: "session", at: now, sessionID: id });
const answer = (id: string) =>
  timelinetest.event({ kind: "message", at: now, role: "assistant", text: id, messageID: id });
const use = (id: string, toolName = "Bash") =>
  timelinetest.event({ kind: "tool_use", at: now, toolUseID: id, toolName, messageID: id });

// emit は最後のプロセスから記録を流し、全部が保存されるまで待つ。
async function emit(e: Env, ...evs: timeline.Event[]): Promise<void> {
  const want = (await events(e)).length + evs.length;
  for (const ev of evs) e.cli.last().emit(ev);
  await waitFor(e, "saved", async () => (await events(e)).length === want);
}

// turn は利用者が text を送り、応答 id でターンが終わるところまで進める。発言の ID は送った順に m1、m2、… になる。
async function turn(e: Env, text: string, id: string, ...before: timeline.Event[]): Promise<void> {
  await send(e, text);
  await emit(e, session("s1"), ...before, answer(id), turnEnd());
}

const rewrite = (e: Env, messageID: string, text: string, review = false) =>
  e.m.rewrite(e.id, { messageID, text, review });

const texts = async (e: Env) => timelinetest.open(await e.m.timeline(e.id)).map((it) => it.text);

// leadEnv は id をリードにした環境を作る。エージェント web が 1 体いる。
function leadEnv(): Env {
  const tk = newTask("web", "");
  const e = newEnvWith(tk);
  const lead = leadOf(tk);
  return { ...e, id: lead.id, a: lead };
}

// approval は保存されたエージェントの承認の状態。リードなら undefined。
async function approval(e: Env): Promise<agent.Approval | undefined> {
  const a = await saved(e);
  return a.role === "agent" ? a.approval : undefined;
}

function leadOf(tk: task.Task): agent.Lead {
  const lead = tk.members().find((a) => a.role === "lead");
  if (lead === undefined) throw new Error("リードがいません");
  return lead;
}

// restarted は、保存したものを引き継いだまま Manager を作り直した環境(アプリの再起動)。
async function restarted(e: Env): Promise<Env> {
  const next = newEnvWith(await e.store.findByAgent(e.id));
  await next.tl.appendAll(e.id, await events(e));
  await next.box.replace(e.id, await queued(e));
  return { ...next, id: e.id, a: e.a };
}

describe("TestRewrite", () => {
  test("発言の直前から再開し、新しい文だけを送る", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    await turn(e, "二", "A2");
    const old = e.cli.last();
    expect(await rewrite(e, "m2", "二の直し")).toEqual({ withdrawn: false, attachments: [] });
    expect(old.stops()).toBe(1);
    const [, opts] = e.cli.starts();
    expect(opts?.resume?.toString()).toBe("s1");
    expect(opts?.resumeAt).toBe("A1");
    expect(e.cli.last().sent()).toEqual(["二の直し"]);
    expect(e.cli.last().sentMessageIDs()).toEqual(["m3"]);
    expect(await texts(e)).toEqual(["一", "A1", "二の直し"]);
    const items = timelinetest.open(await e.m.timeline(e.id));
    expect(items.map((it) => it.rewritable)).toEqual([true, false, true]);
    // 書き直しが済んだあとは、ふつうに再開する
    await emit(e, session("s1"), answer("A3"), turnEnd());
    await e.m.stop(e.id);
    await send(e, "三");
    expect(e.cli.starts()[2]?.resumeAt).toBe("");
    expect(e.cli.last().sent()).toEqual(["三"]);
  });

  // 引退の印はアプリを開き直すと消えるので、保存したアーカイブの印だけで断ることを確かめる
  test("アーカイブしたタスクでは断り、記録も起動もしない", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    const next = newEnvWith((await e.store.findByAgent(e.id)).archive());
    await next.tl.appendAll(e.id, await events(e));
    await expect(next.m.rewrite(e.id, { messageID: "m1", text: "直し", review: false })).rejects.toThrow(
      "いまの状態ではできません: アーカイブ済みのタスクです",
    );
    expect(next.cli.starts()).toEqual([]);
    expect(await next.tl.list(e.id)).toEqual(await events(e));
  });

  test("最初の発言なら、新しいセッションで始める", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    await rewrite(e, "m1", "一の直し");
    const [, opts] = e.cli.starts();
    expect(opts.resume).toBeUndefined();
    expect(opts?.resumeAt).toBe("");
    expect(e.cli.last().sent()).toEqual(["一の直し"]);
    expect(await texts(e)).toEqual(["一の直し"]);
  });

  test("許可確認を待っているときは、止めて確認を無効にする", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    await send(e, "二");
    await emit(e, permissionEvent("r1"));
    await waitStatus(e, "waiting");
    await rewrite(e, "m2", "二の直し");
    expect(e.m.status(e.id)).toBe("working");
    await expect(e.m.respondPermission(e.id, "r1", true)).rejects.toThrow("r1");
    expect(await texts(e)).toEqual(["一", "A1", "二の直し"]);
  });

  test("起動に失敗したら、何も変えずに投げる", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    await turn(e, "二", "A2", use("T1", timeline.toolWsSpec));
    await e.box.push(e.id, fromEvent("lead", "未達"));
    const before = await events(e);
    const boom = new Error("no claude");
    e.cli.failStart(boom);
    await expect(rewrite(e, "m2", "直し", true)).rejects.toBe(boom);
    expect(await events(e)).toEqual(before);
    expect((await queued(e)).map((ev) => ev.text)).toEqual(["未達"]);
    expect(await approval(e)).toBe("approved");
    e.cli.failStart(undefined);
    expect(await rewrite(e, "m2", "直し", true)).toEqual({ withdrawn: true, attachments: [] });
  });

  test("記録に失敗したら、起動したプロセスを止め、承認も戻して投げる", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    await turn(e, "二", "A2", use("T1", timeline.toolWsSpec));
    const before = await events(e);
    const full = new Error("disk full");
    e.tl.failAppend(full);
    await expect(rewrite(e, "m2", "直し", true)).rejects.toBe(full);
    e.tl.failAppend(undefined);
    expect(await events(e)).toEqual(before);
    expect(e.cli.last().sent()).toEqual([]);
    expect(e.m.status(e.id)).toBe("stopped");
    expect(await approval(e)).toBe("approved");
    await send(e, "三");
    expect(e.cli.starts().at(-1)?.resumeAt).toBe("");
  });

  test("書き直せない発言なら、プロセスを止めない", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    const err = await rewrite(e, "zz", "直し").catch((x: unknown) => x);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe(new ConflictError("この発言は編集できません").message);
    expect(e.cli.last().stops()).toBe(0);
  });

  test("編集を開いているあいだに圧縮されたら、作業を止めずに理由を出して断る", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    await turn(e, "二", "A2");
    expect(timelinetest.open(await e.m.timeline(e.id)).map((it) => it.rewritable)).toEqual([true, false, true, false]);
    await send(e, "三");
    await emit(e, session("s1"), use("T1"), timelinetest.event({ kind: "compacted", at: now }));
    const before = await events(e);
    const want = new ConflictError("会話が圧縮されたので、この発言は編集できません").message;
    for (const id of ["m1", "m2", "m3"]) await expect(rewrite(e, id, "直し")).rejects.toThrow(want);
    expect(e.cli.last().stops()).toBe(0);
    expect(await events(e)).toEqual(before);
    expect(timelinetest.open(await e.m.timeline(e.id)).some((it) => it.rewritable)).toBe(false);
  });

  test("閉じている途中なら断る", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    await e.m.retire(e.id);
    await expect(rewrite(e, "m1", "直し")).rejects.toBeInstanceOf(ConflictError);
    expect(e.cli.starts().length).toBe(1);
  });

  test("送信と並べて呼んでも、1 つずつ終わる", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    await turn(e, "二", "A2");
    await Promise.all([rewrite(e, "m2", "二の直し"), send(e, "三")]);
    expect(await texts(e)).toEqual(["一", "A1", "二の直し", "三"]);
    expect(e.cli.starts().length).toBe(2);
    expect(e.cli.last().sent()).toEqual(["二の直し", "三"]);
  });
});

// 添付のある発言「二」(m2)まで進めた環境
async function withFiles(): Promise<{ e: Env; image: attachment.Attachment; log: attachment.Attachment }> {
  const e = newEnv("");
  await turn(e, "一", "A1");
  const save = (name: string) =>
    e.files.save(e.id, attachment.newID(), attachment.newName(name), new TextEncoder().encode("x"));
  const [image, log] = [await save("a.png"), await save("b.log")];
  await e.m.send(e.id, "二", [image, log]);
  await emit(e, answer("A2"), turnEnd());
  return { e, image, log };
}

describe("TestRewriteAttachments", () => {
  test("元の添付を引き継ぎ、文が空でも送れる", async () => {
    for (const text of ["二の直し", ""]) {
      const { e, image, log } = await withFiles();
      expect(await rewrite(e, "m2", text)).toEqual({ withdrawn: false, attachments: [image, log] });
      expect(e.cli.last().sent()).toEqual([attachment.withPaths(text, [image, log])]);
      expect(e.cli.last().sentImages()).toEqual([[image]]);
      const last = timelinetest.open(await e.m.timeline(e.id)).at(-1);
      expect(last?.text).toBe(text);
      expect(last?.attachments).toEqual([image, log]);
    }
  });

  test("読めない添付があれば、何も止めず変えずに、名前を挙げて断る", async () => {
    const { e, image, log } = await withFiles();
    const before = await events(e);
    await e.files.remove(e.id, image.id);
    const err = await rewrite(e, "m2", "二の直し").catch((x: unknown) => x);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe(
      "いまの状態ではできません: 添付ファイル（a.png）を読めないので、送信できません",
    );
    await e.files.remove(e.id, log.id);
    await expect(rewrite(e, "m2", "二の直し")).rejects.toThrow("添付ファイル（a.png、b.log）を");
    expect(e.cli.last().stops()).toBe(0);
    expect(e.cli.starts()).toHaveLength(1);
    expect(await events(e)).toEqual(before);
  });

  test("添付が無く、文が空白だけなら、何も止めずに断る", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    const err = await rewrite(e, "m1", " \n　").catch((x: unknown) => x);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toBe("入力が正しくありません: 本文が空です。送る文を書いてください");
    expect(e.cli.last().stops()).toBe(0);
  });
});

describe("TestRewriteResends", () => {
  test("続けて送った 2 通の 2 通目を書き直すと、1 通目も送り直す", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    await send(e, "二");
    await send(e, "三");
    await rewrite(e, "m3", "三の直し");
    expect(e.cli.last().sent()).toEqual(["二", "三の直し"]);
    // 同じ ID の発言は claude が読み飛ばすことがあるので、送り直しには付けない
    expect(e.cli.last().sentMessageIDs()).toEqual(["", "m4"]);
    // どの発言の送り直しかは分かるようにする
    expect(e.cli.last().sentRecordIDs()).toEqual(["m2", "m4"]);
    expect(await texts(e)).toEqual(["一", "A1", "二", "三の直し"]);
  });

  test("応答が残る前に落ちたら、次も同じ戻り先で起動し、残っている発言から送る", async () => {
    const before = newEnv("");
    await turn(before, "一", "A1");
    await turn(before, "二", "A2", use("T1"));
    await rewrite(before, "m2", "二の直し");
    // セッションの始まりだけでは済まない
    await emit(before, session("s1"));
    const e = await restarted(before);
    await send(e, "三");
    expect(e.cli.starts()[0]?.resume?.toString()).toBe("s1");
    expect(e.cli.starts()[0]?.resumeAt).toBe("A1");
    const sent = e.cli.last().sent();
    expect(sent[0]).toContain("取り消されました");
    expect(sent.slice(1)).toEqual(["二の直し", "三"]);
  });

  test("取り消しの知らせに返事をしたところで落ちても、書き直した発言を続きから送る", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    await turn(e, "二", "A2", use("T1"));
    await rewrite(e, "m2", "二の直し");
    await emit(e, session("s1"), answer("了解"), turnEnd());
    const next = await restarted(e);
    await send(next, "三");
    const [opts] = next.cli.starts();
    expect(opts?.resume?.toString()).toBe("s1");
    expect(opts?.resumeAt).toBe("");
    expect(next.cli.last().sent()).toEqual(["二の直し", "三"]);
  });

  test("溜め置きを整理する前に落ちても、消した発言は届かない", async () => {
    const before = newEnv("");
    await turn(before, "一", "A1");
    await send(before, "二");
    const second = (await events(before)).at(-1);
    if (second?.kind !== "message") throw new Error("記録がありません");
    await rewrite(before, "m2", "二の直し");
    await before.box.replace(before.id, [fromEvent(timeline.fromApp, "二を含む要約"), second]);
    const e = await restarted(before);
    await send(e, "三");
    expect(e.cli.last().sent()).toEqual(["二の直し", "三"]);
    expect(await queued(e)).toEqual([]);
  });

  test("送信に失敗したら会話にエラーを残し、次の送信で順に届ける", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    await send(e, "二");
    await send(e, "三");
    e.cli.failNextSend(1, new Error("closed"));
    await rewrite(e, "m3", "三の直し");
    expect(await texts(e)).toEqual([
      "一",
      "A1",
      "二",
      "三の直し",
      "メッセージを送信できませんでした。次に送信したときに届けます。",
    ]);
    expect(e.m.status(e.id)).toBe("stopped");
    await send(e, "四");
    expect(e.cli.starts().at(-1)?.resumeAt).toBe("A1");
    expect(e.cli.last().sent()).toEqual(["二", "三の直し", "四"]);
  });

  test("戻り先が使えなければ、消えた分を除いた要約と新しい文で始め直す", async () => {
    for (const started of [false, true]) {
      const e = newEnv("");
      await turn(e, "一", "A1");
      await turn(e, "二", "A2");
      await rewrite(e, "m2", "二の直し");
      // 消えたことは、セッションの始まりより後に分かることもある
      if (started) await emit(e, session("s1"));
      lose(e);
      await waitStarts(e, 3);
      await waitFor(e, "resent", () => e.cli.last().sent().length === 2);
      expect(e.cli.starts()[2].resume).toBeUndefined();
      const [recap, fresh] = e.cli.last().sent();
      expect(recap).toContain("【利用者】\n一");
      expect(recap).not.toContain("二");
      expect(fresh).toBe("二の直し");
      expect(await texts(e)).toEqual(["一", "A1", "二の直し", timeline.sessionRestarted("claude")]);
    }
  });
});

describe("TestReceivedMessageID", () => {
  test("ほかの相手から届いた文と写しに ID を付けて記録し、アプリからの文には付けない", async () => {
    const e = newEnv("");
    const copy = timelinetest.event({
      kind: "message",
      at: now,
      role: "user",
      to: "web",
      text: "写し",
    });
    for (const ev of [fromEvent("lead", "指示"), copy, fromEvent(timeline.fromApp, "知らせ")]) await deliver(e, ev);
    expect((await events(e)).map((ev) => [ev.text, ev.messageID])).toEqual([
      ["指示", "m1"],
      ["写し", "m2"],
      ["知らせ", undefined],
    ]);
    expect(e.cli.last().sentRecordIDs()).toEqual(["m1", "m2", ""]);
  });
});

describe("TestRewriteLostTwice", () => {
  test("始め直したことを保存できなくても、要約と新しい文を届ける", async () => {
    const errLog = spyOn(console, "error").mockImplementation(() => {});
    try {
      const e = newEnv("");
      await turn(e, "一", "A1");
      await turn(e, "二", "A2");
      await rewrite(e, "m2", "二の直し");
      e.tick();
      e.tl.failAppend(new Error("disk full"));
      lose(e);
      await waitStarts(e, 3);
      await waitFor(e, "resent", () => e.cli.last().sent().includes("二の直し"));
      expect(e.cli.starts()[2].resume).toBeUndefined();
      const sent = e.cli.last().sent();
      expect(sent[0]).toContain("【利用者】\n一");
      expect(sent[0]).not.toContain("二");
      expect(sent.slice(1)).toEqual(["二の直し"]);
    } finally {
      errLog.mockRestore();
    }
  });
});

describe("TestRewriteNotice", () => {
  test("消えた分に道具の呼び出しがあれば、先に知らせる", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    await turn(e, "二", "A2", use("T1"));
    await rewrite(e, "m2", "二の直し");
    expect(e.cli.last().sent()).toEqual([
      "［tsumugi アプリより］利用者が前の発言を書き直したので、その発言より後のやり取りは取り消されました。\n" +
        "その間に変えたファイル、コミット、PR は元に戻っていません。今のファイルと git の状態を見て確かめてください。\n" +
        "\n" +
        "これには返事をせず、このあとに届くメッセージに答えてください。",
      "二の直し",
    ]);
    expect(await texts(e)).toEqual(["一", "A1", "二の直し"]);
  });

  test("知らせだけに答えた文は会話に出さず、記録には残す。始め直しても同じ", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    await turn(e, "二", "A2", use("T1"));
    await rewrite(e, "m2", "二の直し");
    const reply = async (text: string, ...replyTo: string[]) =>
      emit(e, session("s1"), timelinetest.event({ ...answer(text), replyTo }), turnEnd());
    const [notice = "", fresh = ""] = e.cli.last().sentMessageIDs();
    expect(notice).not.toBe("");
    await reply("了解", notice);
    expect(await texts(e)).toEqual(["一", "A1", "二の直し"]);
    await reply("答え", fresh);
    expect(await texts(e)).toEqual(["一", "A1", "二の直し", "答え"]);
    expect((await events(e)).map((ev) => ev.text)).toContain("了解");
    expect(await texts(await restarted(e))).toEqual(["一", "A1", "二の直し", "答え"]);
  });

  test("戻り先が使えずに始め直したときも、知らせだけに答えた文は出さない", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    await turn(e, "二", "A2", use("T1"));
    await rewrite(e, "m2", "二の直し");
    lose(e);
    await waitStarts(e, 3);
    await waitFor(e, "resent", () => e.cli.last().sent().length === 3);
    const notice = e.cli.last().sentMessageIDs()[1] ?? "";
    expect(notice).not.toBe("");
    await emit(e, session("s2"), timelinetest.event({ ...answer("了解"), replyTo: [notice] }));
    expect(await texts(e)).not.toContain("了解");
  });

  test("始め直しの要約だけに答えた文も、出さない。発言にも答えた文は出す", async () => {
    // 消えた分に道具が無いので、知らせは無く、要約と新しい発言だけを送る
    for (const both of [false, true]) {
      const e = newEnv("");
      await turn(e, "一", "A1");
      await turn(e, "合言葉は もも", "A2");
      await send(e, "/compact");
      await emit(e, session("s1"), turnEnd());
      await turn(e, "合言葉を言って", "A4");
      await rewrite(e, "m2", "合言葉を全部言って");
      lose(e);
      await waitStarts(e, 3);
      await waitFor(e, "resent", () => e.cli.last().sent().length === 2);
      const [recap = ""] = e.cli.last().sentMessageIDs();
      expect(recap).not.toBe("");
      const fresh = "m-fresh"; // 送り直す発言の ID は、送るときに claude のアダプターが付ける
      const reply = (text: string, ...replyTo: string[]) => timelinetest.event({ ...answer(text), replyTo });
      const answered = reply("ぶどうだけです", fresh);
      const want = ["一", "A1", "合言葉を全部言って", timeline.sessionRestarted("claude"), "ぶどうだけです"];
      if (both) {
        await emit(e, session("s2"), reply("ぶどうだけです", recap, fresh), turnEnd());
      } else {
        const only = reply("次のメッセージをお待ちしています。", recap);
        await emit(e, session("s2"), only, turnEnd(), session("s2"), answered, turnEnd());
        expect((await events(e)).map((ev) => ev.text)).toContain(only.text);
      }
      expect(await texts(e)).toEqual(want);
      expect(await texts(await restarted(e))).toEqual(want);
    }
  });

  test("続けて書き直しても、前の書き直しで消えた分を知らせる", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    await turn(e, "二", "A2", use("T1"));
    await rewrite(e, "m2", "二の直し");
    await rewrite(e, "m3", "二の直しの直し");
    const sent = e.cli.last().sent();
    expect(sent.length).toBe(2);
    expect(sent[0]).toContain("取り消されました");
    expect(sent[1]).toBe("二の直しの直し");
  });

  test("リードには、今いるエージェントと、消えた範囲で届いた文と写しを伝える", async () => {
    const e = leadEnv();
    await turn(e, "一", "A1");
    await send(e, "二");
    await deliver(e, fromEvent("web", "終わりました"));
    await deliver(e, timelinetest.event({ kind: "message", at: now, role: "user", to: "web", text: "急いで" }));
    await e.m.enqueue(e.id, fromEvent("web", "まだ読んでいない報告"));
    await rewrite(e, "m2", "二の直し");
    const sent = e.cli.last().sent();
    expect(sent.length).toBe(3);
    const repo = (await e.store.findByAgent(e.id)).agents[0]?.repo.toString();
    expect(sent[0]).toContain(
      `## 今いるエージェント（もう一度作らないでください）\n- web（リポ ${repo}、ブランチ fix-login、stopped）`,
    );
    expect(sent[0]).toContain("## その間に届いていた文\n【web】\n終わりました\n\n【利用者 → web】\n急いで");
    expect(sent[0]).not.toContain("まだ読んでいない報告");
    expect(sent.slice(1)).toEqual(["［web より］まだ読んでいない報告", "二の直し"]);
    expect(await queued(e)).toEqual([]);
    const items = timelinetest.open(await e.m.timeline(e.id));
    expect(items.flatMap((it) => (it.tools ?? []).map((tl) => tl.text))).toEqual(["まだ読んでいない報告"]);
  });
});

describe("TestRewriteApproval", () => {
  test("消えた範囲で承認を求めていたら、承認待ちに戻す", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1");
    await turn(e, "二", "A2", use("T1", timeline.toolWsSpec));
    expect(await rewrite(e, "m2", "直し", true)).toEqual({ withdrawn: true, attachments: [] });
    expect(await approval(e)).toBe("pending");
    expect(e.cli.last().sent()[0]).toContain(
      "spec の承認は取り消されました。実装に入る前に、ws_spec で送り直してください。",
    );
  });

  test("承認が要らないか、範囲の前で求めていたら、変えない", async () => {
    const e = newEnv("");
    await turn(e, "一", "A1", use("T1", timeline.toolWsSpec));
    await turn(e, "二", "A2");
    expect(await rewrite(e, "m2", "直し", true)).toEqual({ withdrawn: false, attachments: [] });
    expect(await rewrite(e, "m1", "直し", false)).toEqual({ withdrawn: false, attachments: [] });
    expect(await approval(e)).toBe("approved");
    expect(e.cli.last().sent()[0]).not.toContain("spec の承認");
  });
});
