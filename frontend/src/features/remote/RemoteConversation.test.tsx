import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type JSX, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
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
import { advance } from "../../testing/advance";
import { fakeApi, pending } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleActiveRemote, sampleAgent, sampleRemoteTask, sampleRemoteTimeline } from "../../testing/samples";
import { stubScroll } from "../../testing/stubScroll";
import { drawDiagram } from "../conversation/diagram";
import { clock } from "../conversation/itemParts";
import { Markdown } from "../conversation/Markdown";
import { RemoteConversation, RemoteConversationHeader } from "./RemoteConversation";
import { createRemoteDrafts } from "./remoteDrafts";

afterEach(() => vi.useRealTimers());

// 図を描いたかと、本文を整えた回数を見る(中身はそのまま)
vi.mock("../conversation/diagram", { spy: true });
vi.mock("react-markdown", { spy: true });
vi.mock("../conversation/itemParts", { spy: true });

type Peer = RemoteView["peers"][number];
const peer: Peer = { ...sampleActiveRemote.peers[0], name: "WIN-PC", canReadTimeline: true, canSend: true };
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
  const drafts = createRemoteDrafts();
  function Screen() {
    const [props, setProps] = useState<Props>({ peer, task: sampleRemoteTask, agent: lead, ...initial });
    useEffect(() => {
      update = (p) => setProps((cur) => ({ ...cur, ...p }));
    }, []);
    useAgentEvents(() => {});
    return <RemoteConversation {...props} peerName="WIN-PC" drafts={drafts} onLeave={onLeave} />;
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

// 本文を整える代わりに f を呼ぶ
function formatWith(f: (source: string) => JSX.Element) {
  const original = vi.mocked(ReactMarkdown).getMockImplementation();
  vi.mocked(ReactMarkdown).mockImplementation((props) => f(props.children ?? ""));
  onTestFinished(
    () =>
      void (original ? vi.mocked(ReactMarkdown).mockImplementation(original) : vi.mocked(ReactMarkdown).mockReset()),
  );
}
const formatted = (source: string) => <b data-testid="formatted">{source}</b>;
const shown = () => screen.queryAllByTestId("formatted").map((e) => e.textContent);

// 整えるたびに cost(文)だけ進む時計にする。実際の速さに頼らない
function costing(cost: (source: string) => number) {
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  onTestFinished(() => clock.mockRestore());
  formatWith((source) => {
    now += cost(source);
    return formatted(source);
  });
}

const broken = "HIMITSU";
function Broken(): never {
  throw new Error("描けない");
}

const changed = (peerId = peer.id, agentId = lead.id): AgentEvent => ({ type: "remoteTimeline", peerId, agentId });
const article = (name: string) => screen.getByRole("article", { name });

test("全部の種類の項目を、読むだけの形で出す", async () => {
  const user = userEvent.setup();
  setup({ remoteTimeline: async () => all });

  await screen.findByText("この版では表示できません");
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
  // 書けるのは、下の入力欄だけ
  expect(screen.getAllByRole("textbox")).toHaveLength(1);

  expect(screen.getByText("接続が中断しました")).toBeTruthy();
  expect(screen.getByText("会話が圧縮されました")).toBeTruthy();
  expect(screen.getByText("会話がクリアされました")).toBeTruthy();

  await user.click(screen.getByRole("button", { name: /作業 2 件/ }));
  expect(screen.getByRole("button", { name: /^API テストも足してください。/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /許可|拒否|回答|スキップ|編集/ })).toBeNull();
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

const withImage: RemoteTimelineView = {
  omitted: 0,
  items: [...sampleRemoteTimeline, { ...message, attachments: [{ id: "", name: "写真.png", size: 0, image: true }] }],
};

test("remoteTimeline のほかの API を呼ばない(エージェントの ID が手元と同じでも)", async () => {
  const user = userEvent.setup();
  const api = Object.fromEntries(
    Object.entries(fakeApi({ remoteTimeline: async () => withImage })).map(([name, f]) => [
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
  expect(screen.getByText("相手の PC にこのタスクかエージェントはありません")).toBeTruthy();

  set({ task: sampleRemoteTask, agent: undefined });
  expect(screen.getByText("相手の PC にこのタスクかエージェントはありません")).toBeTruthy();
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
  vi.useFakeTimers({ shouldAdvanceTime: true });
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
  await advance(300);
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

test("描けない項目だけを「この版では表示できません」にして、ほかは出す", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => errors.mockRestore());
  formatWith((source) => (source === broken ? <Broken /> : formatted(source)));
  let view = only(text("前の文"), { ...message, role: "assistant", text: broken }, text("後の文"));
  const { emit } = setup({ remoteTimeline: async () => view });

  await screen.findByText("この版では表示できません");
  expect(screen.getByText("前の文")).toBeTruthy();
  expect(screen.getByText("後の文")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "WIN-PC の リード に送信" })).toBeTruthy();
  expect(errors.mock.calls.flat().map(String).join("\n")).not.toContain(broken);

  // 同じ場所に描ける中身が届けば、また出す
  view = only(text("前の文"), text("直った文"), text("後の文"));
  emit(changed());
  expect(await screen.findByText("直った文")).toBeTruthy();
  expect(screen.queryByText("この版では表示できません")).toBeNull();
});

test("作業の中の本文が描けなくても、その項目だけを差し替える", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => errors.mockRestore());
  formatWith((source) => (source === broken ? <Broken /> : formatted(source)));
  const user = userEvent.setup();
  const work = sampleRemoteTimeline.find((i) => i.kind === "work")!;
  const tools = [{ ...work.tools[1], text: broken }];
  setup({ remoteTimeline: async () => only({ ...work, tools }, text("後の文")) });

  await user.click(await screen.findByRole("button", { name: /作業 1 件/ }));
  await user.click(screen.getByRole("button", { name: /^API / }));

  expect(await screen.findByText("この版では表示できません")).toBeTruthy();
  expect(screen.getByText("後の文")).toBeTruthy();
});

const mermaid = "```mermaid\nflowchart LR\n  A --> B\n```";

test("相手の会話では図を描かず、コードのまま出す", async () => {
  const user = userEvent.setup();
  vi.mocked(drawDiagram).mockClear();
  const work = sampleRemoteTimeline.find((i) => i.kind === "work")!;
  const tools = [{ ...work.tools[1], text: mermaid }];
  const svg = '```svg\n<svg viewBox="0 0 1 1"></svg>\n```';
  const { container } = setup({
    remoteTimeline: async () =>
      only(
        { ...message, role: "assistant", text: `${mermaid}\n\n${svg}` },
        { ...message, from: "@tsumugi", text: mermaid },
        { ...work, tools },
      ),
  });
  await user.click(await screen.findByRole("button", { name: /作業 1 件/ }));
  await user.click(screen.getByRole("button", { name: /^API / }));

  expect([...container.querySelectorAll("pre")].filter((e) => e.textContent?.includes("A --> B"))).toHaveLength(3);
  expect(container.querySelector("img")).toBeNull();
  expect(drawDiagram).not.toHaveBeenCalled();
});

test("手元の本文は、今までどおり図を描く", async () => {
  vi.mocked(drawDiagram).mockClear();
  renderWithApi(<Markdown source={mermaid} />);
  await waitFor(() => expect(drawDiagram).toHaveBeenCalledTimes(1));
});

test("描き直されても、相手とエージェントと会話が変わらなければ、項目を描き直さない", async () => {
  const { set } = setup({ remoteTimeline: async () => only({ ...message, role: "assistant", text: "本文" }) });
  await screen.findByText("本文");
  const rendered = vi.mocked(ReactMarkdown).mock.calls.length;

  set({});

  expect(vi.mocked(ReactMarkdown).mock.calls.length).toBe(rendered);
});

const said = (t: string): ItemView => ({ ...message, role: "assistant", text: t });
const sources = () => vi.mocked(ReactMarkdown).mock.calls.map(([p]) => p.children);

test("入力欄に書いても、会話の項目を描き直さない", async () => {
  setup({ remoteTimeline: async () => all });
  await screen.findByText("この版では表示できません");
  // 時刻は項目を描くたびに作るので、描き直すと回数が増える(整えた本文は覚えているので、数に出ない)
  const rendered = vi.mocked(clock).mock.calls.length;
  expect(rendered).toBeGreaterThan(0);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "お願い" } });
  expect(vi.mocked(clock).mock.calls.length).toBe(rendered);
});

test("整えるのに時間がかかりすぎたら、残りの古い文は書いたまま全文を出し、あとから変えない", async () => {
  costing((source) => (source.startsWith("遅い") ? 1_500 : 1));
  const old = "**古い**\n文";
  let view: RemoteTimelineView = { omitted: 0, items: [old, "遅い 1", "遅い 2", "新しい"].map(said) };
  const { emit } = setup({ remoteTimeline: async () => structuredClone(view) });
  await screen.findByText("新しい");

  // 新しい文から整える。2 つ目の遅い文で上限を超える
  expect(shown()).toEqual(["遅い 1", "遅い 2", "新しい"]);
  const raw = screen.getByText((_, e) => e?.textContent === old && e.tagName === "P");
  expect(raw.className).toContain("whitespace-pre-wrap");

  // 取り直しで並びがずれても、整えた文はそのままで、あとの文は書いたまま出す
  vi.mocked(ReactMarkdown).mockClear();
  view = { omitted: 1, items: ["遅い 1", "遅い 2", "新しい", "次の文"].map(said) };
  emit(changed());
  await screen.findByText("次の文");
  expect(shown()).toEqual(["遅い 1", "遅い 2", "新しい"]);
  expect(ReactMarkdown).not.toHaveBeenCalled();
});

test("時間がかかりすぎたあとは、作業の中の本文も書いたまま出す", async () => {
  const user = userEvent.setup();
  costing(() => 2_500);
  const work = sampleRemoteTimeline.find((i) => i.kind === "work")!;
  const tools = [{ ...work.tools[1], text: "作業の本文" }];
  setup({ remoteTimeline: async () => only({ ...work, tools }, said("遅い文")) });
  await user.click(await screen.findByRole("button", { name: /作業 1 件/ }));
  await user.click(screen.getByRole("button", { name: /^API / }));

  expect(shown()).toEqual(["遅い文"]);
  expect(screen.getByText("作業の本文", { selector: "p" })).toBeTruthy();
});

test("開いた作業の本文は、あとで時間がかかりすぎても、整えたまま変えない", async () => {
  const user = userEvent.setup();
  costing((source) => (source === "遅い文" ? 2_500 : 1));
  const work = sampleRemoteTimeline.find((i) => i.kind === "work")!;
  const group = { ...work, tools: [{ ...work.tools[1], text: "作業の本文" }] };
  let view = only(group);
  const { emit } = setup({ remoteTimeline: async () => structuredClone(view) });
  await user.click(await screen.findByRole("button", { name: /作業 1 件/ }));
  await user.click(screen.getByRole("button", { name: /^API / }));
  expect(shown()).toEqual(["作業の本文"]);
  vi.mocked(ReactMarkdown).mockClear();

  view = only(group, said("遅い文"));
  emit(changed());
  await screen.findByText("遅い文");
  expect(shown()).toEqual(["作業の本文", "遅い文"]);
  expect(sources()).toEqual(["遅い文"]);
});

test("取り直しでは、新しい文だけを整える。古い項目が省かれて並びがずれても同じ", async () => {
  formatWith(formatted);
  let view: RemoteTimelineView = { omitted: 0, items: ["文 1", "文 2"].map(said) };
  const { emit } = setup({ remoteTimeline: async () => structuredClone(view) });
  await screen.findByText("文 2");
  expect(sources()).toEqual(["文 2", "文 1"]);
  vi.mocked(ReactMarkdown).mockClear();

  view = { omitted: 1, items: ["文 2", "文 3"].map(said) };
  emit(changed());
  await screen.findByText("文 3");
  expect(sources()).toEqual(["文 3"]);
});

test("ふつうの速さで整う長い報告は、会話が長く続いても整えて出す", async () => {
  // 計測した 1 字 0.002 ms の倍の遅さ。上限いっぱいの 2 万字を 10 通ずつ、100 回取り直す
  costing((source) => 0.5 + source.length * 0.004);
  const page = (n: number) => Array.from({ length: 10 }, (_, i) => said(`${n}-${i} ${"報告".repeat(9_990)}`));
  let view: RemoteTimelineView = { omitted: 0, items: page(0) };
  const { emit } = setup({ remoteTimeline: async () => view });
  await waitFor(() => expect(shown()).toHaveLength(10));
  for (let n = 1; n <= 100; n++) {
    view = { omitted: n * 10, items: page(n) };
    emit(changed());
    await waitFor(() => expect(shown()[0]).toContain(`${n}-0 `));
  }
  expect(shown()).toHaveLength(10);
});

test("表、箇条書き、コードのある長い報告は、Markdown で出す", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  onTestFinished(() => clock.mockRestore());
  const section = "## 結果\n\n- **直した**\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst a = 1;\n```\n\n";
  const { container } = setup({ remoteTimeline: async () => only(said(section.repeat(200))) });
  await screen.findAllByRole("table");

  for (const tag of ["h2", "li strong", "table", "pre code"]) expect(container.querySelectorAll(tag)).toHaveLength(200);
});

test("欄の足りない行がある表は、ある欄だけを出す。手元の会話では今までどおり空の欄で埋める", async () => {
  const table = "| a | b | c |\n|---|---|---|\n| 1 |\n| 2 | 3 |\n";
  const { container } = setup({ remoteTimeline: async () => only(said(table)) });
  await screen.findByRole("table");
  const cells = (root: Element) => [...root.querySelectorAll("tr")].map((row) => row.children.length);
  expect(cells(container)).toEqual([3, 1, 2]);

  expect(cells(renderWithApi(<Markdown source={table} />).container)).toEqual([3, 3, 3]);
});

test("欄のそろった表は、手元の会話と同じに出す", async () => {
  const table = "| a | b |\n|:--|--:|\n| 1 | 2 |\n| 3 | 4 |\n";
  const { container } = setup({ remoteTimeline: async () => only(said(table)) });
  await screen.findByRole("table");

  const local = renderWithApi(<Markdown source={table} />).container.querySelector("table");
  expect(local?.innerHTML).toContain("right");
  expect(container.querySelector("table")?.outerHTML).toBe(local?.outerHTML);
});

test("整えられない文は、書いたまま出す", async () => {
  formatWith((source) => {
    if (source === "整えられない文") throw new Error("整えられない");
    return formatted(source);
  });
  setup({ remoteTimeline: async () => only(said("整えられない文"), said("後の文")) });
  expect(await screen.findByText("整えられない文", { selector: "p" })).toBeTruthy();
  expect(shown()).toEqual(["後の文"]);
});

test("見出しのエージェントの名前は、切れても確かめられる", () => {
  renderWithApi(<RemoteConversationHeader peerName={peer.name} task={sampleRemoteTask} agent={member} />);
  expect(screen.getByText("API").getAttribute("title")).toBe("API");
});

test("キーボードで会話の欄に移れる", async () => {
  const user = userEvent.setup();
  setup({ remoteTimeline: async () => only(text("本文")) });
  await screen.findByText("本文");

  await user.tab();

  expect(document.activeElement).not.toBe(document.body);
  expect(document.activeElement?.contains(screen.getByRole("article"))).toBe(true);
});

test("発言の時刻と、送れなかった理由を出す", async () => {
  const at = "2026-12-21T10:00:00Z";
  setup({ remoteTimeline: async () => only({ ...message, at, failure: "相手がいません" }) });

  const sent = await screen.findByRole("article", { name: "WIN-PC" });
  const time = new Date(at).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
  expect(sent.textContent).toContain(time);
  expect(sent.textContent).toContain("送信できませんでした: 相手がいません");
});

test("表示名の無い相手のエージェントは、送り手と宛先を名前で出す", async () => {
  const agents = sampleRemoteTask.agents.map((a) => ({ ...a, title: "" }));
  setup(
    {
      remoteTimeline: async () =>
        only(
          { ...message, from: "shop-api", text: "報告" },
          { ...message, role: "assistant", to: "shop-api", text: "指示" },
        ),
    },
    { task: { ...sampleRemoteTask, agents }, agent: agents[0] },
  );

  await screen.findByText("報告");
  expect(article("shop-api")).toBeTruthy();
  expect(article("リード → shop-api")).toBeTruthy();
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

test("別の PC から届いた文は、印を付けて書いたまま出し、名前の行は出さない", async () => {
  setup({
    remoteTimeline: async () => only({ ...message, via: "別の PC", from: "@tsumugi", text: "**太字にしない**" }),
  });

  const sent = await screen.findByRole("article", { name: "別の PC から" });
  expect(sent.textContent).toContain("**太字にしない**");
  expect(sent.getAttribute("data-side")).toBe("right");
  expect(screen.queryByText(/相手の名前/)).toBeNull();
  expect(screen.queryByText("相手の PC の tsumugi からの通知")).toBeNull();
});
