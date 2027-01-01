import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { expect, test, vi } from "vitest";
import { type Api, ApiError, type RemoteAgentView, type RemoteView } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleActiveRemote, sampleRemoteTask, sampleRemoteTimeline } from "../../testing/samples";
import { stubScroll } from "../../testing/stubScroll";
import { RemoteConversation } from "./RemoteConversation";
import { createRemoteDrafts } from "./remoteDrafts";

type Peer = RemoteView["peers"][number];
const peer: Peer = { ...sampleActiveRemote.peers[0], name: "WIN-PC", canReadTimeline: true, canSend: true };
const [lead, member] = sampleRemoteTask.agents;

const unknownText =
  "届いたか分かりません。会話を確かめ、届いていなければ、もう一度送信してください。会話にあるのに返事が無ければ、文を変えて送信してください";
const tooLongText = "10,000 文字以内で入力してください";
// 断りは、画面には前置きの付いた形で届く
const notConnected = "いまの状態ではできません: 相手の PC とつながっていません";
const rejected = "いまの状態ではできません: 相手の PC で受け付けられませんでした";

type Props = { peer: Peer; agent: RemoteAgentView };

function setup(sendRemote: Api["sendRemote"] = async () => "sent", initial: Partial<Props> = {}) {
  stubScroll();
  const send = vi.fn(sendRemote);
  const drafts = createRemoteDrafts();
  let update: (p: Partial<Props>) => void = () => {};
  function Screen() {
    const [props, setProps] = useState<Props>({ peer, agent: lead, ...initial });
    useEffect(() => {
      update = (p) => setProps((cur) => ({ ...cur, ...p }));
    }, []);
    return (
      <RemoteConversation {...props} peerName="WIN-PC" task={sampleRemoteTask} drafts={drafts} onLeave={() => {}} />
    );
  }
  const remoteTimeline = async () => ({ omitted: 0, items: sampleRemoteTimeline });
  renderWithApi(<Screen />, { api: fakeApi({ sendRemote: send, remoteTimeline }) });
  const set = (p: Partial<Props>) => act(() => update(p));
  return { send, set, user: userEvent.setup() };
}

// 呼ばれるたびに、あとから解ける Promise を返す
function deferred() {
  const calls: { resolve: (v: "sent" | "unknown") => void; reject: (e: unknown) => void }[] = [];
  const sendRemote: Api["sendRemote"] = () => new Promise((resolve, reject) => calls.push({ resolve, reject }));
  const answer = (v: "sent" | "unknown") => act(async () => calls[calls.length - 1]!.resolve(v));
  const fail = (message: string) => act(async () => calls[calls.length - 1]!.reject(new ApiError("conflict", message)));
  return { sendRemote, answer, fail };
}

const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: /に送信$/ });
const button = () => screen.getByRole<HTMLButtonElement>("button", { name: "送信" });
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const press = (init: Record<string, unknown> = {}) =>
  act(async () => void fireEvent.keyDown(box(), { key: "Enter", ...init }));
const sendIds = (send: ReturnType<typeof setup>["send"]) => send.mock.calls.map((c) => c[3]);

test("入力欄は相手の PC とエージェントの名前を持ち、添付やモデルや停止は無い", () => {
  const { set } = setup();
  expect(box().getAttribute("aria-label")).toBe("WIN-PC の リード に送信");
  expect(box().placeholder).toBe("リード への指示を入力");
  expect(screen.queryByRole("button", { name: /添付|停止|モデル/ })).toBeNull();
  expect(document.activeElement).not.toBe(box());
  set({ agent: member });
  expect(box().getAttribute("aria-label")).toBe(`WIN-PC の ${member.title} に送信`);
});

test("相手の版が古ければ、入力欄の場所に文を出し、会話は読める", async () => {
  setup(undefined, { peer: { ...peer, canSend: false } });
  expect(screen.getByText("相手の tsumugi では使えません")).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(await screen.findByRole("region", { name: "会話" })).toBeTruthy();
  expect((await screen.findAllByRole("article")).length).toBeGreaterThan(0);
});

test("受け付けられたら「送信済み」を出して文を消し、次に書くと消える", async () => {
  const { send, user } = setup();
  await user.type(box(), "テストも足してください{Enter}");
  expect((await screen.findByRole("status")).textContent).toBe("送信済み");
  expect(box().value).toBe("");
  expect(send.mock.calls).toEqual([[peer.id, lead.id, "テストも足してください", expect.any(String)]]);
  expect(send.mock.calls[0]![3].length).toBeLessThanOrEqual(64);
  type("次");
  expect(screen.queryByText("送信済み")).toBeNull();
});

test("分からないときは文を残し、理由を読み上げる形で出す", async () => {
  const { user } = setup(async () => "unknown");
  await user.type(box(), "お願い");
  await user.click(button());
  expect((await screen.findByRole("alert")).textContent).toBe(unknownText);
  expect(box().value).toBe("お願い");
  type("お願いします");
  expect(screen.queryByRole("alert")).toBeNull();
});

test.each([
  "いまの状態ではできません: 相手の PC とつながっていません",
  "いまの状態ではできません: 相手の PC で送信が許可されていません。相手の PC の「リモート接続」で許可してください",
  "いまの状態ではできません: 相手の PC のこのエージェントには送信できません",
  "いまの状態ではできません: 相手の PC にこのタスクかエージェントはありません",
  "いまの状態ではできません: 相手の PC が混み合っています。少し待って、もう一度送信してください",
  "いまの状態ではできません: 相手の PC で受け付けられませんでした",
])("断られたら、届いた文をそのまま出して文を残す: %s", async (reason) => {
  const { send } = setup(async () => {
    throw new ApiError("conflict", reason);
  });
  type("お願い");
  await press();
  expect((await screen.findByRole("alert")).textContent).toBe(reason);
  expect(box().value).toBe("お願い");
  expect(box().getAttribute("aria-invalid")).toBe("true");
  expect(send).toHaveBeenCalledTimes(1);
});

test("文を変えずに送り直すと同じ ID、変えると別の ID。書き戻すと同じ ID で、受け付けられた後は新しい ID", async () => {
  const results: ("sent" | "unknown")[] = ["unknown", "unknown", "unknown", "unknown", "sent", "sent"];
  const { send } = setup(async () => results.shift()!);
  const submit = async (value: string) => {
    type(value);
    await act(async () => void fireEvent.click(button()));
  };
  await submit("A");
  await submit("A");
  await submit("B");
  type("B を直す");
  await submit("B");
  await submit("B");
  await submit("B");
  const [a1, a2, b1, b2, b3, b4] = sendIds(send);
  expect(a2).toBe(a1);
  expect(b1).not.toBe(a1);
  expect([b2, b3]).toEqual([b1, b1]);
  expect(b4).not.toBe(b1);
});

test("別の相手のエージェントの ID が同じでも、文と結果は混ざらず、開いている相手に送る", async () => {
  const other: Peer = { ...peer, id: "peer-2", name: "MAC-PC" };
  const { sendRemote, answer } = deferred();
  const { send, set } = setup(sendRemote);
  type("WIN への文");
  await press();

  set({ peer: other });
  expect(box().value).toBe("");
  type("MAC への文");
  expect(button().disabled).toBe(false);
  await press();
  await answer("unknown");
  expect(send.mock.calls.map((c) => c.slice(0, 3))).toEqual([
    [peer.id, lead.id, "WIN への文"],
    [other.id, lead.id, "MAC への文"],
  ]);

  set({ peer });
  expect(box().value).toBe("WIN への文");
  expect(screen.queryByRole("alert")).toBeNull();
  set({ peer: other });
  expect(box().value).toBe("MAC への文");
  expect(screen.getByRole("alert").textContent).toBe(unknownText);
});

test("分からなかった文は、途中で断られても、同じ ID で送り直す", async () => {
  const { sendRemote, answer, fail } = deferred();
  const { send, set } = setup(sendRemote);
  type("お願い");
  await press();
  await answer("unknown");
  await press();
  await fail(notConnected);
  set({ peer: { ...peer, connected: false, canSend: false } });
  set({ peer });
  await press();

  const ids = sendIds(send);
  expect(ids).toHaveLength(3);
  expect(new Set(ids).size).toBe(1);
  await answer("sent");
});

test("送り直すと、返事を待つ間は前の結果を出さない", async () => {
  const { sendRemote, answer } = deferred();
  setup(sendRemote);
  type("お願い");
  await press();
  await answer("unknown");
  expect(screen.getByRole("alert").textContent).toBe(unknownText);
  await press();
  expect(screen.queryByRole("alert")).toBeNull();
  await answer("sent");
});

test("連打しても 1 回だけ呼び、返事の前は Enter でも送らない。文は書ける", async () => {
  const { sendRemote, answer } = deferred();
  const { send, set } = setup(sendRemote);
  type("お願い");
  act(() => {
    fireEvent.click(button());
    fireEvent.click(button());
    fireEvent.keyDown(box(), { key: "Enter" });
  });
  expect(button().disabled).toBe(true);
  expect(button().getAttribute("aria-busy")).toBe("true");
  expect(box().readOnly).toBe(false);
  await press();
  expect(send).toHaveBeenCalledTimes(1);

  // 別の会話では送れる。開き直しても、返事を待つ間は押せない
  set({ agent: member });
  type("別の会話");
  expect(button().disabled).toBe(false);
  await press();
  expect(send).toHaveBeenCalledTimes(2);
  set({ agent: lead });
  expect(button().disabled).toBe(true);
  await answer("sent");
});

test("送っている間に書き足した文は、受け付けられても残す", async () => {
  const { sendRemote, answer } = deferred();
  setup(sendRemote);
  type("お願い");
  await press();
  type("お願い。あと 1 つ");
  await answer("sent");
  expect(box().value).toBe("お願い。あと 1 つ");
  expect(screen.getByRole("status").textContent).toBe("送信済み");
});

test("送っている間に書き足しても、分からなかったことは出す", async () => {
  const { sendRemote, answer } = deferred();
  setup(sendRemote);
  type("お願い");
  await press();
  type("お願い。あと 1 つ");
  await answer("unknown");
  expect(screen.getByRole("alert").textContent).toBe(unknownText);
});

test("会話を移っても、結果は元の会話に入る", async () => {
  const { sendRemote, fail } = deferred();
  const { set } = setup(sendRemote);
  type("お願い");
  await press();
  set({ agent: member });
  expect(box().value).toBe("");
  await fail(rejected);
  expect(screen.queryByRole("alert")).toBeNull();
  set({ agent: lead });
  expect(box().value).toBe("お願い");
  expect(screen.getByRole("alert").textContent).toBe(rejected);
});

test("切れて戻ると、文と「届いたか分かりません」が残っている", async () => {
  const { sendRemote, answer } = deferred();
  const { set } = setup(sendRemote);
  type("お願い");
  await press();
  set({ peer: { ...peer, connected: false, canSend: false } });
  expect(screen.queryByRole("textbox")).toBeNull();
  await answer("unknown");
  set({ peer });
  expect(box().value).toBe("お願い");
  expect(screen.getByRole("alert").textContent).toBe(unknownText);
});

test("変換中の Enter と、修飾キーの付いた Enter では送らない", async () => {
  const { send } = setup();
  type("お願い");
  await press({ isComposing: true });
  await press({ keyCode: 229 });
  await press({ shiftKey: true });
  await press({ metaKey: true });
  expect(send).not.toHaveBeenCalled();
});

test("10,000 文字(コードポイント)を超えると押せず、理由が出る", async () => {
  const { send } = setup();
  type("🙂".repeat(10_000));
  expect(button().disabled).toBe(false);
  expect(screen.queryByText(tooLongText)).toBeNull();
  type("🙂".repeat(10_001));
  expect(button().disabled).toBe(true);
  expect(screen.getByRole("alert").textContent).toBe(tooLongText);
  await press();
  expect(send).not.toHaveBeenCalled();
});

test.each(["", "   \n\t", "\u200b", " \u2800\u3164\ufff9 "])("見える文字の無い文は送れない: %j", async (value) => {
  const { send } = setup();
  type(value);
  expect(button().disabled).toBe(true);
  await press();
  expect(send).not.toHaveBeenCalled();
});

test.each(["🙂", "👨‍👩‍👧", "안녕", "مرحبا", "!?", "…", "/clear"])("見える文字があれば送れる: %s", async (value) => {
  const { send } = setup();
  type(value);
  expect(button().disabled).toBe(false);
  await press();
  expect(send.mock.calls.map((c) => c[2])).toEqual([value]);
});

test("ファイルの貼り付けは文にしない。文字の貼り付けはそのまま", () => {
  setup();
  const data = (files: File[], texts: Record<string, string>) => ({
    items: [],
    files,
    types: Object.keys(texts),
    getData: (t: string) => texts[t] ?? "",
  });
  const file = new File(["x"], "a.png", { type: "image/png" });
  // Finder でコピーしたファイルには、名前の文字が付く
  expect(fireEvent.paste(box(), { clipboardData: data([file], { "text/plain": "a.png" }) })).toBe(false);
  expect(fireEvent.paste(box(), { clipboardData: data([], { "text/plain": "文" }) })).toBe(true);
});
