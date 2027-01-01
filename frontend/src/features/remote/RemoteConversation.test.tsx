import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, onTestFinished, test, vi } from "vitest";
import {
  type Api,
  ApiError,
  type ItemView,
  type RemoteAgentView,
  type RemoteTaskView,
  type RemoteTimelineView,
  type RemoteView,
} from "../../api/client";
import type { AgentEvent, ConnectAgentEvents } from "../../app/agentEvents";
import { useAgentEvents } from "../../app/useAgentEvents";
import { fakeApi, pending } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleActiveRemote, sampleAgent, sampleRemoteTask, sampleRemoteTimeline } from "../../testing/samples";
import { stubScroll } from "../../testing/stubScroll";
import { RemoteConversation, RemoteConversationHeader } from "./RemoteConversation";

type Peer = RemoteView["peers"][number];
const peer: Peer = { ...sampleActiveRemote.peers[0], name: "WIN-PC", canReadTimeline: true };
const [lead, member] = sampleRemoteTask.agents;

const all: RemoteTimelineView = { omitted: 0, items: sampleRemoteTimeline };
const only = (...items: ItemView[]): RemoteTimelineView => ({ omitted: 0, items });
const message = sampleRemoteTimeline[0];
const text = (t: string): ItemView => ({ ...message, text: t });

type Props = { peer: Peer; task: RemoteTaskView | undefined; agent: RemoteAgentView | undefined };

// Shell と同じく、bun のイベントを受けながら描く。props は set で差し替える
function setup(overrides: Partial<Api> = {}, initial: Partial<Props> = {}) {
  const listeners = new Set<(e: AgentEvent) => void>();
  const events: ConnectAgentEvents = (onEvent) => {
    listeners.add(onEvent);
    return () => listeners.delete(onEvent);
  };
  const emit = (e: AgentEvent) => act(() => listeners.forEach((l) => l(e)));
  const onLeave = vi.fn();
  let update: (p: Partial<Props>) => void = () => {};
  function Screen() {
    const [props, setProps] = useState<Props>({ peer, task: sampleRemoteTask, agent: lead, ...initial });
    update = (p) => setProps((cur) => ({ ...cur, ...p }));
    useAgentEvents(() => {});
    return <RemoteConversation {...props} peerName="WIN-PC" onLeave={onLeave} />;
  }
  const result = renderWithApi(<Screen />, { api: fakeApi(overrides), events });
  const set = (p: Partial<Props>) => act(() => update(p));
  const cached = () => result.queryClient.getQueryCache().findAll({ queryKey: ["remote-timeline"] });
  return { ...result, emit, set, onLeave, cached };
}

// 呼ばれるたびに、あとから解ける Promise を返す
function deferredTimeline() {
  const resolves: ((v: RemoteTimelineView) => void)[] = [];
  const remoteTimeline = vi.fn<Api["remoteTimeline"]>(() => new Promise((resolve) => resolves.push(resolve)));
  return { remoteTimeline, resolves };
}

const changed = (peerId = peer.id, agentId = lead.id): AgentEvent => ({ type: "remoteTimeline", peerId, agentId });
const article = (name: string) => screen.getByRole("article", { name });

test("全部の種類の項目を、読むだけの形で出す", async () => {
  const user = userEvent.setup();
  setup({ remoteTimeline: async () => all });

  await screen.findByText("この版では表示できません");
  expect(screen.getByText("WIN-PC の会話です。表示だけできます")).toBeTruthy();

  // 名前の無い利用者の文は PC 名で、書いたまま出す
  const mine = screen.getAllByRole("article", { name: "WIN-PC" })[0];
  expect(mine.textContent).toContain("**太字にしない**");
  expect(mine.getAttribute("data-side")).toBe("right");
  expect(article("リード → API").querySelector("strong")?.textContent).toBe("API");
  expect(article("API").textContent).toContain("終わりました。");

  const attached = within(screen.getByRole("list", { name: "添付ファイル" }));
  expect(attached.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["画面.png", "server.log"]);

  expect(screen.getByText("Bash git push origin main")).toBeTruthy();
  expect(screen.getByText("許可しました")).toBeTruthy();
  expect(screen.getByText("ネットワーク example.com")).toBeTruthy();
  expect(screen.queryByText("入力の全体")).toBeNull();

  expect(screen.getByText("回答しました")).toBeTruthy();
  expect(screen.getByText("CSV")).toBeTruthy();
  // 返事待ちの許可確認と質問
  expect(screen.getAllByText("相手の PC で対応待ち")).toHaveLength(2);
  expect(screen.getByText("push したあと PR を作りますか？")).toBeTruthy();
  expect(screen.getByText("PR を作る")).toBeTruthy();
  expect(screen.getByText("main 向けに下書きで作る")).toBeTruthy();
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();

  expect(screen.getByText("接続が中断しました")).toBeTruthy();
  expect(screen.getByText("会話が圧縮されました")).toBeTruthy();
  expect(screen.getByText("会話がクリアされました")).toBeTruthy();

  await user.click(screen.getByRole("button", { name: /作業 2 件/ }));
  expect(screen.getByRole("button", { name: /^API テストも足してください。/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /送信|許可|拒否|回答|スキップ|編集/ })).toBeNull();
});

test("アプリの知らせは、相手の PC からの通知だと分かる形で出す", async () => {
  setup({ remoteTimeline: async () => all });

  const titles = await screen.findAllByText("相手の PC の tsumugi からの通知");
  expect(titles).toHaveLength(2);
  expect(titles[1].parentElement?.textContent).toContain("ブランチを引き継ぎました。");
  for (const title of titles) expect(title.closest("article")).toBeNull();
});

test("知らない状態の質問は、状態の文を出さない", async () => {
  const question = sampleRemoteTimeline.find((i) => i.kind === "question")!;
  setup({ remoteTimeline: async () => only({ ...question, permission: "" }) });

  await screen.findByText(question.questions[0].text);
  expect(screen.queryByText(/回答しました|質問に回答|対応待ち|スキップ|無効/)).toBeNull();
});

test("同じ文の質問と同じ名前の選択肢が並んでも、全部出す", async () => {
  const errors = vi.spyOn(console, "error");
  onTestFinished(() => errors.mockRestore());
  const option = { label: "はい", description: "" };
  const question = { text: "続けますか？", header: "", multiSelect: false, options: [option, option], answer: "はい" };
  const item = sampleRemoteTimeline.find((i) => i.kind === "question")!;
  const questions = [question, question];
  setup({
    remoteTimeline: async () =>
      only(
        { ...item, permission: "pending", questions },
        { ...item, permission: "allow", questions },
        { ...item, permission: "deny", questions },
      ),
  });

  await screen.findByText("回答しました");
  // 返事待ち、回答、スキップのそれぞれに 2 つ
  expect(screen.getAllByText("続けますか？")).toHaveLength(6);
  expect(screen.getAllByRole("listitem").filter((li) => li.textContent === "はい")).toHaveLength(4);
  expect(errors).not.toHaveBeenCalled();
});

test("外の画像は読みに行かない", async () => {
  const source = '![図](https://example.com/a.png) <img src="https://example.com/b.png">';
  const { container } = setup({
    remoteTimeline: async () => only({ ...message, role: "assistant", text: source }),
  });

  await screen.findByRole("link", { name: "図" });
  expect(container.querySelector("img")).toBeNull();
});

test("remoteTimeline のほかの API を呼ばない(エージェントの ID が手元と同じでも)", async () => {
  const user = userEvent.setup();
  const api = Object.fromEntries(
    Object.entries(fakeApi({ remoteTimeline: async () => all })).map(([name, f]) => [
      name,
      vi.fn(f as () => Promise<unknown>),
    ]),
  );
  const same = { ...lead, id: sampleAgent.id };
  setup(api as unknown as Api, { agent: same });

  await screen.findByText("この版では表示できません");
  await user.click(screen.getByRole("button", { name: /作業 2 件/ }));
  await user.click(screen.getByRole("button", { name: /^API テストも足してください。/ }));

  const called = Object.entries(api)
    .filter(([, f]) => f.mock.calls.length > 0)
    .map(([name]) => name);
  expect(called).toEqual(["remoteTimeline"]);
  expect(api.remoteTimeline.mock.calls).toEqual([[peer.id, sampleAgent.id]]);
});

test("相手に会話の操作が無ければ、取りに行かずに文を出し、使えるようになれば取る", async () => {
  const remoteTimeline = vi.fn(async () => all);
  const { set, cached } = setup({ remoteTimeline });
  await screen.findByText("この版では表示できません");

  set({ peer: { ...peer, canReadTimeline: false } });
  expect(screen.getByText("相手の tsumugi では使えません")).toBeTruthy();
  expect(screen.queryByText("この版では表示できません")).toBeNull();
  await waitFor(() => expect(cached()).toHaveLength(0));

  set({ peer });
  await screen.findByText("この版では表示できません");
  expect(remoteTimeline).toHaveBeenCalledTimes(2);
});

test("タスクかエージェントが無ければ、取りに行かずに文を出す", () => {
  const remoteTimeline = vi.fn(async () => all);
  const { set } = setup({ remoteTimeline }, { task: undefined });
  expect(screen.getByText("相手の PC にこのタスクはありません")).toBeTruthy();

  set({ task: sampleRemoteTask, agent: undefined });
  expect(screen.getByText("相手の PC にこのタスクはありません")).toBeTruthy();
  expect(remoteTimeline).not.toHaveBeenCalled();
});

test("切れると文だけになって会話を捨て、つなぎ直ると取り直す", async () => {
  const user = userEvent.setup();
  const remoteTimeline = vi.fn(async () => all);
  const { set, cached, onLeave } = setup({ remoteTimeline });
  await screen.findByText("この版では表示できません");

  // 切れたら、ほかの条件より先に出す
  set({ peer: { ...peer, connected: false, canReadTimeline: false }, task: undefined });
  expect(screen.getByText("WIN-PC との接続が切れました")).toBeTruthy();
  expect(screen.queryByRole("article")).toBeNull();
  await waitFor(() => expect(cached()).toHaveLength(0));

  await user.click(screen.getByRole("button", { name: "手元のタスクに戻る" }));
  expect(onLeave).toHaveBeenCalledOnce();

  set({ peer, task: sampleRemoteTask });
  await screen.findByText("この版では表示できません");
  expect(remoteTimeline).toHaveBeenCalledTimes(2);
});

test("A、B、A と開くと、最初の返事の前でも 3 回呼ぶ", async () => {
  const remoteTimeline = vi.fn<Api["remoteTimeline"]>(pending);
  const { set } = setup({ remoteTimeline });
  await waitFor(() => expect(remoteTimeline).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("progressbar")).toBeTruthy();

  set({ agent: member });
  set({ agent: lead });

  await waitFor(() => expect(remoteTimeline).toHaveBeenCalledTimes(3));
  expect(remoteTimeline.mock.calls.map(([, id]) => id)).toEqual([lead.id, member.id, lead.id]);
});

test("遅い返事の間の知らせは、取り直し 1 回にまとめる。ほかの会話の知らせでは取り直さない", async () => {
  const { remoteTimeline, resolves } = deferredTimeline();
  const { emit } = setup({ remoteTimeline });
  await waitFor(() => expect(remoteTimeline).toHaveBeenCalledTimes(1));

  emit(changed());
  emit(changed());
  emit(changed());
  emit(changed(peer.id, member.id));
  emit(changed("other-peer"));
  await act(async () => resolves[0](only(text("古い中身"))));

  await waitFor(() => expect(remoteTimeline).toHaveBeenCalledTimes(2));
  await act(async () => resolves[1](only(text("新しい中身"))));
  expect(await screen.findByText("新しい中身")).toBeTruthy();

  emit(changed(peer.id, member.id));
  emit(changed("other-peer"));
  await act(() => new Promise((r) => setTimeout(r, 300)));
  expect(remoteTimeline).toHaveBeenCalledTimes(2);
});

test("取り直しに失敗したら、前の会話を出し続けず、失敗と再試行を出す", async () => {
  const user = userEvent.setup();
  let fail = false;
  const remoteTimeline = vi.fn(async () => {
    if (fail) throw new ApiError("conflict", "相手が混み合っています");
    return only(text("前の中身"));
  });
  const { emit } = setup({ remoteTimeline });
  await screen.findByText("前の中身");

  fail = true;
  emit(changed());
  expect((await screen.findByRole("alert")).textContent).toContain("相手が混み合っています");
  expect(screen.queryByText("前の中身")).toBeNull();

  fail = false;
  await user.click(screen.getByRole("button", { name: "再試行" }));
  expect(await screen.findByText("前の中身")).toBeTruthy();
});

test("やり取りが無ければ、その文を出す", async () => {
  setup();
  expect(await screen.findByText("まだやり取りはありません")).toBeTruthy();
});

test("省いた項目があれば、いちばん上に数を出す", async () => {
  setup({ remoteTimeline: async () => ({ omitted: 12, items: [text("残り")] }) });
  const note = await screen.findByText("これより前の 12 項目は相手の PC で確かめてください");
  expect(note.parentElement?.firstElementChild).toBe(note);
});

test("件数が変わらなくても新しい項目が来れば下端へ送り、開いた作業は同じ行に残る", async () => {
  const user = userEvent.setup();
  const { scrollTops } = stubScroll();
  const work = sampleRemoteTimeline.find((i) => i.kind === "work")!;
  const filler = Array.from({ length: 198 }, (_, i) => text(`文 ${i}`));
  let view: RemoteTimelineView = { omitted: 0, items: [text("最初"), work, ...filler] };
  const { emit } = setup({ remoteTimeline: async () => view });
  await user.click(await screen.findByRole("button", { name: /作業 2 件/ }));
  const scrolled = scrollTops.length;

  view = { omitted: 1, items: [work, ...filler, text("増えた")] };
  emit(changed());

  await screen.findByText("増えた");
  await waitFor(() => expect(scrollTops.length).toBe(scrolled + 1));
  expect(screen.getByRole("button", { name: /作業 2 件/ }).getAttribute("aria-expanded")).toBe("true");
});

test("別のエージェントを開くと、開いた作業を引き継がない", async () => {
  const user = userEvent.setup();
  const { set } = setup({ remoteTimeline: async () => all });
  await user.click(await screen.findByRole("button", { name: /作業 2 件/ }));

  set({ agent: member });

  const button = await screen.findByRole("button", { name: /作業 2 件/ });
  expect(button.getAttribute("aria-expanded")).toBe("false");
  // 返事の送り手は、開いているエージェント
  expect(article("API → API")).toBeTruthy();
});

test.each([
  ["リード", lead, "リード"],
  ["表示名", member, "API"],
  ["表示名が空", { ...member, title: "" }, "shop-api"],
  ["両方空", { ...member, name: "", title: "" }, null],
])("見出しにタスク名と PC 名を出す: %s", (_, agent, name) => {
  renderWithApi(<RemoteConversationHeader peerName={peer.name} task={sampleRemoteTask} agent={agent} />);

  expect(screen.getByRole("heading", { name: "在庫の集計" })).toBeTruthy();
  expect(screen.getByText("WIN-PC")).toBeTruthy();
  const heading = screen.getByRole("heading").parentElement!;
  expect(heading.textContent).toBe(`在庫の集計${name ?? ""}WIN-PC`);
});
