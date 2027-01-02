import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { AgentStatus, AgentView, AttachmentView, TaskView } from "../../api/client";
import { clearNotice } from "../../app/notice";
import { NoticeHost } from "../../app/NoticeHost";
import { advance } from "../../testing/advance";
import { failing, fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleAgent, sampleBothAISettings, sampleCommands, sampleLead, sampleTask } from "../../testing/samples";
import { Composer } from "./Composer";
import { createDrafts } from "./drafts";

// 通知はアプリ全体で 1 つのストアなので、テストごとに消す
afterEach(() => vi.useRealTimers());
afterEach(() => act(clearNotice));

const idle: AgentView = { ...sampleAgent, status: "idle" };

// 書きかけの文と添付は外側が持つ(本番では Shell)
function Written({ agent, initial = "", task = sampleTask }: { agent: AgentView; initial?: string; task?: TaskView }) {
  const [drafts] = useState(() => {
    const d = createDrafts();
    d.set(agent.id, initial);
    return d;
  });
  const inputRef = useRef<HTMLTextAreaElement>(null);
  return <Composer agent={agent} task={task} drafts={drafts} inputRef={inputRef} />;
}

const textbox = () => screen.getByRole("textbox", { name: "あなたとして warden-tf に送信" }) as HTMLTextAreaElement;

test.each<[AgentStatus, string, string[]]>([
  ["idle", "", ["送信"]],
  ["stopped", "", ["送信"]],
  ["idle", "直して", ["送信"]],
  ["starting", "", ["停止"]],
  ["working", "", ["停止"]],
  ["waiting", "", ["停止"]],
  ["starting", "直して", ["停止", "送信"]],
  ["working", "直して", ["停止", "送信"]],
  ["waiting", "直して", ["停止", "送信"]],
])("%s で「%s」と書いてあるとき、ボタンは %j", (status, text, names) => {
  renderWithApi(<Written agent={{ ...sampleAgent, status }} initial={text} />);
  const labels = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));
  expect(labels.filter((l) => l === "停止" || l === "送信")).toEqual(names);
});

test("待機中で空のとき(空白だけのときも)、送信は押せない。書くと押せて、送ると欄が空になる", async () => {
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ send }) });
  const button = screen.getByRole("button", { name: "送信" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  await user.type(textbox(), " ");
  expect(button.disabled).toBe(true);

  await user.type(textbox(), "直して");
  await user.click(button);

  expect(send).toHaveBeenCalledWith(sampleAgent.id, " 直して", []);
  await waitFor(() => expect(textbox().value).toBe(""));
});

test("止めるを押すと interrupt(agentId) を呼び、書きかけの文は送らずに残す", async () => {
  const user = userEvent.setup();
  const interrupt = vi.fn(async () => {});
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={{ ...sampleAgent, status: "working" }} initial="直して" />, {
    api: fakeApi({ interrupt, send }),
  });

  await user.click(screen.getByRole("button", { name: "停止" }));

  expect(interrupt).toHaveBeenCalledWith(sampleAgent.id);
  expect(send).not.toHaveBeenCalled();
  expect(textbox().value).toBe("直して");
});

test("止めるのに失敗したら、通知に理由を出す", async () => {
  const user = userEvent.setup();
  renderWithApi(
    <>
      <Written agent={{ ...sampleAgent, status: "working" }} />
      <NoticeHost />
    </>,
    { api: fakeApi({ interrupt: failing }) },
  );

  await user.click(screen.getByRole("button", { name: "停止" }));

  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("予期しないエラーが起きました"));
});

test("送信に失敗したら文を残し、理由を欄の下に出す。書き直すと理由は消える", async () => {
  const user = userEvent.setup();
  renderWithApi(<Written agent={idle} initial="直して" />, { api: fakeApi({ send: failing }) });

  const hint = screen.getByText("Enter で送信");

  await user.click(screen.getByRole("button", { name: "送信" }));

  const reason = await screen.findByRole("alert");
  expect(reason.textContent).toBe("予期しないエラーが起きました");
  // 前からある要素に role を後から付けると、読み上げられないことがある。別の要素として出す
  expect(reason).not.toBe(hint);
  expect(document.getElementById(textbox().getAttribute("aria-describedby") ?? "")?.textContent).toBe(
    reason.textContent,
  );
  expect(textbox().value).toBe("直して");
  expect(textbox().getAttribute("aria-invalid")).toBe("true");

  await user.type(textbox(), "ください");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("Enter で送り、入力欄が空になる", async () => {
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ send }) });

  await user.type(textbox(), "直して{Enter}");

  expect(send).toHaveBeenCalledWith(sampleAgent.id, "直して", []);
  await waitFor(() => expect(textbox().value).toBe(""));
});

test("空の欄(空白だけのときも)の Enter では送らず、改行も入らない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ send }) });

  await user.type(textbox(), "{Enter} {Enter}");
  await advance(50);

  expect(send).not.toHaveBeenCalled();
  expect(textbox().value).toBe(" ");
});

test("Shift+Enter では改行し、送らない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ send }) });

  await user.type(textbox(), "直して{Shift>}{Enter}{/Shift}ください");
  await advance(50);

  expect(send).not.toHaveBeenCalled();
  expect(textbox().value).toBe("直して\nください");
});

test("変換中の Enter では送らない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={sampleAgent} />, { api: fakeApi({ send }) });
  const box = textbox();
  await user.type(box, "なしで");

  // 変換の確定。isComposing が真のものと、Safari のように偽で keyCode 229 のもの
  fireEvent.keyDown(box, { key: "Enter", isComposing: true });
  fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
  // 送るのは非同期なので、呼ばれるならここまでに呼ばれる
  await advance(50);

  expect(send).not.toHaveBeenCalled();
  expect(box.value).toBe("なしで");
});

// 送るのは修飾キーの無い Enter だけ。mac と Windows で同じ
test.each([
  ["mac", {}, true],
  ["mac", { shiftKey: true }, false],
  ["mac", { metaKey: true }, false],
  ["mac", { ctrlKey: true }, false],
  ["mac", { altKey: true }, false],
  ["windows", {}, true],
  ["windows", { shiftKey: true }, false],
  ["windows", { ctrlKey: true }, false],
  ["windows", { metaKey: true }, false],
  ["windows", { altKey: true }, false],
] as const)("%s で %o の Enter は、送る: %s", async (platform, keys, sends) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} initial="直して" />, { api: fakeApi({ send }), platform });

  fireEvent.keyDown(textbox(), { key: "Enter", ...keys });
  await advance(50);

  expect(send).toHaveBeenCalledTimes(sends ? 1 : 0);
});

// / で始めると出るコマンドの候補
const withCommands = () => fakeApi({ commands: async () => sampleCommands });
const suggestions = () => screen.findByRole("listbox", { name: "コマンドの候補" });
// 並び順どおりの option(名前は /コマンド名)
const option = (list: HTMLElement, name: string) => within(list).getByRole("option", { name });

test("/ を打つと、コマンドの候補が全部並ぶ", async () => {
  const user = userEvent.setup();
  renderWithApi(<Written agent={idle} />, { api: withCommands() });

  await user.type(textbox(), "/");

  const list = await suggestions();
  expect(within(list).getAllByRole("option")).toEqual(sampleCommands.map((c) => option(list, `/${c.name}`)));
});

test("/brain で先頭が /superpowers:brainstorming になり、Enter で入れると候補は消える", async () => {
  const user = userEvent.setup();
  renderWithApi(<Written agent={idle} />, { api: withCommands() });

  await user.type(textbox(), "/brain");
  const list = await suggestions();
  const first = within(list).getAllByRole("option")[0];
  expect(first).toBe(option(list, "/superpowers:brainstorming"));
  expect(first.getAttribute("aria-selected")).toBe("true");
  expect(textbox().getAttribute("aria-activedescendant")).toBe(first.id);
  expect(textbox().getAttribute("aria-controls")).toBe(list.id);

  await user.keyboard("{Enter}");

  expect(textbox().value).toBe("/superpowers:brainstorming ");
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("↓ と Tab で 2 番目を入れる。先頭で ↑ を押しても先頭のまま", async () => {
  const user = userEvent.setup();
  renderWithApi(<Written agent={idle} />, { api: withCommands() });

  await user.type(textbox(), "/");
  const list = await suggestions();
  await user.keyboard("{ArrowUp}");
  expect(within(list).getAllByRole("option")[0].getAttribute("aria-selected")).toBe("true");

  await user.keyboard("{ArrowDown}{Tab}");

  expect(textbox().value).toBe(`/${sampleCommands[1].name} `);
  expect(textbox()).toBe(document.activeElement);
});

test("候補を押すと入る", async () => {
  const user = userEvent.setup();
  renderWithApi(<Written agent={idle} />, { api: withCommands() });

  await user.type(textbox(), "/");
  await user.click(within(await suggestions()).getAllByRole("option")[3]);

  expect(textbox().value).toBe(`/${sampleCommands[3].name} `);
  expect(textbox()).toBe(document.activeElement);
});

test("Esc で消え、もう 1 文字打つとまた出る", async () => {
  const user = userEvent.setup();
  renderWithApi(<Written agent={idle} />, { api: withCommands() });

  await user.type(textbox(), "/s");
  await suggestions();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(textbox().value).toBe("/s");

  await user.type(textbox(), "u");
  expect(await suggestions()).toBeTruthy();
});

test("当たるものが無いときは候補を出さず、Enter で送る", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ commands: async () => sampleCommands, send }) });

  await user.type(textbox(), "/zzz");
  await advance(20);
  expect(screen.queryByRole("listbox")).toBeNull();

  await user.keyboard("{Enter}");
  expect(send).toHaveBeenCalledWith(sampleAgent.id, "/zzz", []);
});

test("文の途中の / では候補を出さない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup();
  renderWithApi(<Written agent={idle} />, { api: withCommands() });

  await user.type(textbox(), "直して /bra");
  await advance(20);

  expect(screen.queryByRole("listbox")).toBeNull();
});

test("変換中の Enter では候補を選ばない", async () => {
  const user = userEvent.setup();
  renderWithApi(<Written agent={idle} />, { api: withCommands() });

  await user.type(textbox(), "/bra");
  await suggestions();
  fireEvent.keyDown(textbox(), { key: "Enter", isComposing: true });
  fireEvent.keyDown(textbox(), { key: "Enter", keyCode: 229 });

  expect(textbox().value).toBe("/bra");
  expect(screen.getByRole("listbox")).toBeTruthy();
});

test("コマンドの一覧が取れないときは、候補も通知も出さない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup();
  const commands = vi.fn(failing);
  renderWithApi(
    <>
      <Written agent={idle} />
      <NoticeHost />
    </>,
    { api: fakeApi({ commands }) },
  );

  await user.type(textbox(), "/");
  await waitFor(() => expect(commands).toHaveBeenCalledWith(sampleAgent.id));
  await advance(20);

  expect(screen.queryByRole("listbox")).toBeNull();
  expect(screen.queryByRole("status")?.textContent ?? "").toBe("");
});

test("候補が出ているときの Enter は候補を選び、送らない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ commands: async () => sampleCommands, send }) });

  await user.type(textbox(), "/brain");
  await suggestions();
  await user.keyboard("{Enter}");
  await advance(50);

  expect(textbox().value).toBe("/superpowers:brainstorming ");
  expect(send).not.toHaveBeenCalled();
});

test("候補が出ているときの Shift+Enter は改行し、候補を選ばない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ commands: async () => sampleCommands, send }) });

  await user.type(textbox(), "/bra");
  await suggestions();
  await user.keyboard("{Shift>}{Enter}{/Shift}");
  await advance(50);

  expect(textbox().value).toBe("/bra\n");
  expect(send).not.toHaveBeenCalled();
});

test.each([
  ["mac", { metaKey: true }],
  ["windows", { ctrlKey: true }],
] as const)("候補が出ているとき、%s で %o の Enter は候補を選ばず、送らない", async (platform, keys) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ commands: async () => sampleCommands, send }), platform });

  await user.type(textbox(), "/bra");
  await suggestions();
  fireEvent.keyDown(textbox(), { key: "Enter", ...keys });
  await advance(50);

  expect(textbox().value).toBe("/bra");
  expect(send).not.toHaveBeenCalled();
});

test("候補が出ていても、Shift+Tab では選ばない", async () => {
  const user = userEvent.setup();
  renderWithApi(<Written agent={idle} />, { api: withCommands() });

  await user.type(textbox(), "/bra");
  await suggestions();
  await user.keyboard("{Shift>}{Tab}{/Shift}");

  expect(textbox().value).toBe("/bra");
});

test("同じ名前のコマンドが 2 つあっても別々の候補になり、↓ と Enter で 2 番目を入れる", async () => {
  const user = userEvent.setup();
  const error = vi.spyOn(console, "error");
  const twins = [
    { name: "deploy", description: "ユーザーのスキル", argumentHint: "" },
    { name: "deploy", description: "プロジェクトのスキル", argumentHint: "" },
  ];
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ commands: async () => twins }) });

  await user.type(textbox(), "/");
  const options = within(await suggestions()).getAllByRole("option");
  expect(options).toHaveLength(2);

  await user.keyboard("{ArrowDown}");
  expect(options[1].getAttribute("aria-selected")).toBe("true");
  expect(textbox().getAttribute("aria-activedescendant")).toBe(options[1].id);
  expect(options[1].id).not.toBe(options[0].id);
  await user.keyboard("{Enter}");

  expect(textbox().value).toBe("/deploy ");
  expect(error.mock.calls.filter((args) => String(args[0]).includes("same key"))).toEqual([]);
  error.mockRestore();
});

const png = (name = "画面.png") => new File(["abc"], name, { type: "image/png" });
const removeButton = (name: string) => screen.findByRole("button", { name: `${name} を外す` });
const sendButton = () => screen.getByRole("button", { name: "送信" }) as HTMLButtonElement;
const notice = () => screen.getByRole("status").textContent;
const data = (files: File[], texts: Record<string, string> = {}) => ({
  files,
  types: ["Files", ...Object.keys(texts)],
  getData: (type: string) => texts[type] ?? "",
});

test("選んだファイルを付け、文が空でも送れる。送ると添付も消える", async () => {
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  const addAttachment = vi.fn(fakeApi().addAttachment);
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ send, addAttachment }) });
  expect(sendButton().disabled).toBe(true);

  await user.upload(screen.getByTestId("file-picker"), [png(), new File(["x"], "server.log")]);
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  expect(addAttachment).toHaveBeenNthCalledWith(1, sampleAgent.id, "画面.png", "YWJj");
  await user.click(sendButton());

  expect(send).toHaveBeenCalledWith(sampleAgent.id, "", ["file-画面.png", "file-server.log"]);
  await waitFor(() => expect(screen.queryByRole("list", { name: "添付ファイル" })).toBeNull());
});

test("外すと、コピーも消して、残りだけを送る", async () => {
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  const removeAttachment = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} initial="見て" />, { api: fakeApi({ send, removeAttachment }) });
  await user.upload(screen.getByTestId("file-picker"), [png("a.png"), png("b.png")]);
  await waitFor(() => expect(sendButton().disabled).toBe(false));

  await user.click(await removeButton("a.png"));
  expect(removeAttachment).toHaveBeenCalledWith(sampleAgent.id, "file-a.png");
  await user.click(sendButton());

  expect(send).toHaveBeenCalledWith(sampleAgent.id, "見て", ["file-b.png"]);
});

test("コピーを置き終わるまで送れない。そのあいだに外したら、置き終わってから消す", async () => {
  const user = userEvent.setup();
  let placed = () => {};
  const addAttachment = () =>
    new Promise<AttachmentView>((resolve) => {
      placed = () => resolve({ id: "f1", name: "画面.png", size: 3, image: true });
    });
  const removeAttachment = vi.fn(async () => {});
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} initial="見て" />, { api: fakeApi({ addAttachment, removeAttachment, send }) });
  await user.upload(screen.getByTestId("file-picker"), png());

  const remove = await removeButton("画面.png");
  expect(sendButton().disabled).toBe(true);
  await user.type(textbox(), "{Enter}");
  expect(send).not.toHaveBeenCalled();

  await user.click(remove);
  expect(removeAttachment).not.toHaveBeenCalled();
  await act(async () => placed());
  expect(removeAttachment).toHaveBeenCalledWith(sampleAgent.id, "f1");
  expect(screen.queryByRole("list", { name: "添付ファイル" })).toBeNull();
});

test("送信に失敗したら、添付も残る", async () => {
  const user = userEvent.setup();
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ send: failing }) });
  await user.upload(screen.getByTestId("file-picker"), png());
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  await user.click(sendButton());

  await screen.findByRole("alert");
  expect(await removeButton("画面.png")).toBeTruthy();
});

test("貼り付けた画像とファイルは添付にし、書式つきの文字と一緒の画像は文字として貼る", async () => {
  renderWithApi(<Written agent={idle} />);

  // 既定の動き(文字の貼り付け)を止めなければ true が返る
  expect(fireEvent.paste(textbox(), { clipboardData: data([]) })).toBe(true);
  const office = data([png("表.png")], { "text/plain": "表", "text/html": "<table></table>" });
  expect(fireEvent.paste(textbox(), { clipboardData: office })).toBe(true);
  expect(screen.queryByRole("list", { name: "添付ファイル" })).toBeNull();

  expect(fireEvent.paste(textbox(), { clipboardData: data([png("a.png")]) })).toBe(false);
  // Finder でコピーしたファイルには、名前の文字が付く
  const finder = data([png("b.png")], { "text/plain": "b.png" });
  expect(fireEvent.paste(textbox(), { clipboardData: finder })).toBe(false);
  await removeButton("a.png");
  await removeButton("b.png");
});

const pasteText = (text: string) =>
  fireEvent.paste(textbox(), { clipboardData: { ...data([], { "text/plain": text }), types: ["text/plain"] } });
const lines = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1} 行目`).join("\n");

test.each([
  ["19 行", lines(19)],
  ["末尾に改行のある 19 行", `${lines(19)}\n`],
  ["1,999 文字", "a".repeat(1999)],
])("%s の貼り付けは、文字として貼る", (_, text) => {
  renderWithApi(<Written agent={idle} />);
  // 既定の動き(文字の貼り付け)を止めなければ true が返る
  expect(pasteText(text)).toBe(true);
  expect(screen.queryByRole("list", { name: "添付ファイル" })).toBeNull();
});

test.each([
  ["20 行", lines(20)],
  ["CRLF の 20 行", lines(20).replace(/\n/g, "\r\n")],
  ["2,000 文字", "a".repeat(2000)],
])("%s の貼り付けは、中身をそのままテキストファイルにして付ける", async (_, text) => {
  const addAttachment = vi.fn(fakeApi().addAttachment);
  renderWithApi(<Written agent={idle} initial="原因を調べて" />, { api: fakeApi({ addAttachment }) });
  expect(pasteText(text)).toBe(false);

  await waitFor(() => expect(sendButton().disabled).toBe(false));
  const base64 = Buffer.from(text, "utf8").toString("base64");
  expect(addAttachment).toHaveBeenCalledWith(sampleAgent.id, "貼り付けたテキスト.txt", base64);
  expect(textbox().value).toBe("原因を調べて");
});

test("長い文字を続けて貼ると、付いているものと重ならない名前にする", async () => {
  const user = userEvent.setup();
  renderWithApi(<Written agent={idle} />);
  pasteText(lines(20));
  pasteText(lines(20));
  await user.click(await removeButton("貼り付けたテキスト.txt"));
  await removeButton("貼り付けたテキスト 2.txt");
  pasteText(lines(20));
  await removeButton("貼り付けたテキスト.txt");
});

test("添付が上限まであれば、長い文字も文字として貼る", async () => {
  renderWithApi(<Written agent={idle} />);
  fireEvent.drop(textbox(), { dataTransfer: data(Array.from({ length: 10 }, (_, i) => png(`${i}.png`))) });
  await removeButton("9.png");
  expect(pasteText(lines(20))).toBe(true);
});

test("長い文字のコピーを置けなければ、書きかけの文の後ろに入れて、理由を出す", async () => {
  renderWithApi(
    <>
      <Written agent={idle} initial="原因を調べて" />
      <NoticeHost />
    </>,
    { api: fakeApi({ addAttachment: failing }) },
  );
  pasteText(lines(20));
  await waitFor(() => expect(textbox().value).toBe(`原因を調べて\n${lines(20)}`));
  expect(notice()).toContain("予期しないエラーが起きました");
  expect(screen.queryByRole("list", { name: "添付ファイル" })).toBeNull();
});

test("ドロップしたファイルを付け、フォルダは断る", async () => {
  renderWithApi(
    <>
      <Written agent={idle} />
      <NoticeHost />
    </>,
  );
  const entry = (isDirectory: boolean, file: File) => ({
    kind: "file",
    webkitGetAsEntry: () => ({ isDirectory }),
    getAsFile: () => file,
  });
  const items = [entry(true, new File([], "src")), entry(false, png())];
  fireEvent.drop(textbox(), { dataTransfer: { ...data([]), items } });

  await removeButton("画面.png");
  expect(screen.queryByText("src")).toBeNull();
  expect(notice()).toContain("フォルダは添付できません");
});

test("大きすぎるファイルと 11 個目からは付けず、理由を出す", async () => {
  renderWithApi(
    <>
      <Written agent={idle} />
      <NoticeHost />
    </>,
  );
  const big = png("big.png");
  Object.defineProperty(big, "size", { value: 20 * 1024 * 1024 + 1 });
  fireEvent.drop(textbox(), { dataTransfer: data([big]) });
  await waitFor(() => expect(notice()).toContain("big.png は大きすぎます。添付できるのは 1 つ 20MB までです"));

  fireEvent.drop(textbox(), { dataTransfer: data(Array.from({ length: 11 }, (_, i) => png(`${i}.png`))) });
  await waitFor(() => expect(notice()).toContain("添付できるのは 10 個までです"));
  expect(screen.getAllByRole("button", { name: /を外す$/ })).toHaveLength(10);
});

test("コピーを置けなければ、添付を外して理由を出す", async () => {
  renderWithApi(
    <>
      <Written agent={idle} />
      <NoticeHost />
    </>,
    { api: fakeApi({ addAttachment: failing }) },
  );
  fireEvent.drop(textbox(), { dataTransfer: data([png()]) });
  await waitFor(() => expect(notice()).toContain("予期しないエラーが起きました"));
  expect(screen.queryByRole("list", { name: "添付ファイル" })).toBeNull();
});

// モデルとエフォートを選んだ、手の空いたエージェント
const chosen = (model: string, effort: string): AgentView => ({ ...idle, choice: { ai: "claude", model, effort } });

const picker = (name: string) => screen.findByRole("button", { name });
// 項目は fireEvent で押す。jsdom には座標が無く、user.click のポインターの移動が一覧の外に出た扱いになって閉じる
const row = (name: string) => screen.findByRole("menuitem", { name });
// 最後に開いた一覧の項目
const rows = () =>
  within(screen.getAllByRole("menu").pop() as HTMLElement)
    .getAllByRole("menuitem")
    .map((r) => r.textContent);

// 会話を開くと、少しあとで入力欄にフォーカスが移る。フォーカスの戻り先を見るテストは、それが済んでから始める
const opened = () => waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox")));

test("モデルの指定は、送信ボタンの行とは別の行に出す", () => {
  renderWithApi(<Written agent={{ ...sampleLead, status: "idle" }} />);

  const group = within(screen.getByRole("group", { name: "モデルの指定" }));
  expect(group.getAllByRole("button", { name: /^リード:/ })).toHaveLength(1);
  expect(group.getAllByRole("button", { name: /^エージェント:/ })).toHaveLength(1);
  expect(group.queryByRole("button", { name: "送信" })).toBeNull();
  expect(screen.getByRole("button", { name: "送信" })).toBeDefined();
});

test("AI、モデル、エフォートの順に開き、エフォートを選ぶと 3 つまとめて 1 回で変える", async () => {
  const user = userEvent.setup();
  const setModel = vi.fn(async () => {});
  renderWithApi(<Written agent={chosen("opus", "high")} />, { api: fakeApi({ setModel }) });

  await user.click(await picker("モデル: Claude Opus・高"));
  expect(rows()).toEqual(["Claude"]);
  fireEvent.click(await row("Claude"));
  expect((await row("Opus")).getAttribute("aria-current")).toBe("true");
  expect(rows()).toEqual(["既定", "Opus", "Haiku"]);
  fireEvent.click(await row("Opus"));
  expect((await row("高")).getAttribute("aria-current")).toBe("true");
  // Opus が対応する段階だけを出す
  expect(rows()).toEqual(["既定", "低", "中", "高", "最大"]);
  expect(setModel).not.toHaveBeenCalled();
  fireEvent.click(await row("最大"));

  await waitFor(() => expect(setModel).toHaveBeenCalledTimes(1));
  expect(setModel).toHaveBeenCalledWith(idle.id, { ai: "claude", model: "opus", effort: "max" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
});

test("エフォートに対応しないモデルは、選んだ時点で決まる", async () => {
  const user = userEvent.setup();
  const setModel = vi.fn(async () => {});
  renderWithApi(<Written agent={chosen("opus", "high")} />, { api: fakeApi({ setModel }) });
  await user.click(await picker("モデル: Claude Opus・高"));
  fireEvent.click(await row("Claude"));
  fireEvent.click(await row("Haiku"));
  await waitFor(() => expect(setModel).toHaveBeenCalledWith(idle.id, { ai: "claude", model: "haiku", effort: "" }));
});

test("矢印のキーだけで選べる。← で前の一覧に戻り、Esc で全部閉じてボタンに戻る", async () => {
  const user = userEvent.setup();
  const setModel = vi.fn(async () => {});
  renderWithApi(<Written agent={chosen("opus", "high")} />, { api: fakeApi({ setModel }) });
  const button = await picker("モデル: Claude Opus・高");
  await opened();
  const focused = (name: string) => waitFor(() => expect(document.activeElement?.textContent).toBe(name));
  act(() => button.focus());
  await user.keyboard("{ArrowDown}");
  await focused("Claude");
  await user.keyboard("{ArrowRight}");
  await focused("既定");
  await user.keyboard("{ArrowDown}");
  await focused("Opus");
  await user.keyboard("{ArrowRight}");
  await focused("既定");
  expect(screen.getAllByRole("menu").length).toBe(3);
  await user.keyboard("{ArrowLeft}");
  await focused("Opus");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(button));

  await user.keyboard("{ArrowDown}");
  await focused("Claude");
  await user.keyboard("{ArrowRight}");
  await focused("既定");
  await user.keyboard("{ArrowDown}");
  await focused("Opus");
  await user.keyboard("{ArrowRight}");
  await focused("既定");
  await user.keyboard("{ArrowDown}");
  await focused("低");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(setModel).toHaveBeenCalledWith(idle.id, { ai: "claude", model: "opus", effort: "low" }));
});

test("会話を開いてすぐメニューを開いても、入力欄がフォーカスを奪って閉じない", async () => {
  // 入力欄がフォーカスを取る前に開けるよう、時計は自分で進めるときだけ進める
  vi.useFakeTimers();
  renderWithApi(<Written agent={chosen("opus", "high")} />);
  await advance(1);
  fireEvent.pointerDown(screen.getByRole("button", { name: "モデル: Claude Opus・高" }), { button: 0 });
  await advance(1);
  expect(rows()).toEqual(["Claude"]);
  await advance(150);
  expect(rows()).toEqual(["Claude"]);
});

test("リードの会話では、リード用と、これから作るエージェント用を別に変える", async () => {
  const user = userEvent.setup();
  const setModel = vi.fn(async () => {});
  const setSpawnModel = vi.fn(async () => {});
  const task: TaskView = { ...sampleTask, spawnChoice: { ai: "claude", model: "haiku", effort: "" } };
  renderWithApi(<Written agent={sampleLead} task={task} />, { api: fakeApi({ setModel, setSpawnModel }) });
  await opened();

  await user.click(await picker("リード: Claude 既定"));
  fireEvent.click(await row("Claude"));
  fireEvent.click(await row("Haiku"));
  const haiku = { ai: "claude", model: "haiku", effort: "" };
  await waitFor(() => expect(setModel).toHaveBeenCalledWith(sampleLead.id, haiku));
  expect(setSpawnModel).not.toHaveBeenCalled();
  // 閉じたメニューは、少しあとでボタンにフォーカスを戻す。その前に次を開くと、次のメニューが閉じる
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: /^リード: / })));

  await user.click(await picker("エージェント: Claude Haiku"));
  fireEvent.click(await row("Claude"));
  fireEvent.click(await row("Opus"));
  fireEvent.click(await row("中"));
  const opus = { ai: "claude", model: "opus", effort: "medium" };
  await waitFor(() => expect(setSpawnModel).toHaveBeenCalledWith(sampleTask.id, opus));
  expect(setModel).toHaveBeenCalledTimes(1);
});

test("リードの会話の「エージェント」だけで、自動を選べる", async () => {
  const user = userEvent.setup();
  const setSpawnModel = vi.fn(async () => {});
  const api = fakeApi({ settings: async () => sampleBothAISettings, setSpawnModel });
  renderWithApi(<Written agent={{ ...sampleLead, started: false }} />, { api });
  await opened();
  await user.click(await picker("リード: Claude 既定"));
  await row("OpenAI");
  expect(rows()).toEqual(["Claude", "OpenAI"]);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: /^リード: / })));

  await user.click(await picker("エージェント: Claude 既定"));
  await row("OpenAI");
  expect(rows()).toEqual(["自動", "Claude", "OpenAI"]);
  fireEvent.click(await row("自動"));
  await waitFor(() => expect(setSpawnModel).toHaveBeenCalledWith(sampleTask.id, { ai: "auto", model: "", effort: "" }));
});

test("オンの AI が 1 つでも自動を選べ、モデルの決まり方を添える", async () => {
  const user = userEvent.setup();
  const setSpawnModel = vi.fn(async () => {});
  const appliedModel = vi.fn(async () => ({ model: "", effort: "" }));
  const api = fakeApi({ appliedModel, setSpawnModel });
  const auto = { ai: "auto" as const, model: "", effort: "" };
  const one = renderWithApi(<Written agent={sampleLead} />, { api });
  await opened();
  await user.click(await picker("エージェント: Claude 既定"));
  await row("Claude");
  expect(rows()).toEqual(["自動作業の種類でモデルを選択", "Claude"]);
  fireEvent.click(await row("自動作業の種類でモデルを選択"));
  await waitFor(() => expect(setSpawnModel).toHaveBeenCalledWith(sampleTask.id, auto));
  one.unmount();

  renderWithApi(<Written agent={sampleLead} task={{ ...sampleTask, spawnChoice: auto }} />, { api });
  await opened();
  await user.click(await picker("エージェント: 自動"));
  expect((await row("自動作業の種類でモデルを選択")).getAttribute("aria-current")).toBe("true");
  expect(appliedModel).not.toHaveBeenCalledWith(sampleLead.id, auto);
});

test("始まった会話では、もう一方の AI を選べない。始まっていなければ選べる", async () => {
  const user = userEvent.setup();
  const setModel = vi.fn(async () => {});
  const api = fakeApi({ settings: async () => sampleBothAISettings, setModel });
  const started = renderWithApi(<Written agent={{ ...idle, started: true }} />, { api });
  await user.click(await picker("モデル: Claude 既定"));
  const locked = await row("OpenAI開始後は変更不可");
  expect(locked.getAttribute("aria-disabled")).toBe("true");
  started.unmount();

  renderWithApi(<Written agent={{ ...idle, started: false }} />, { api });
  await user.click(await picker("モデル: Claude 既定"));
  fireEvent.click(await row("OpenAI"));
  fireEvent.click(await row("GPT-5.5"));
  fireEvent.click(await row("高"));
  await waitFor(() =>
    expect(setModel).toHaveBeenCalledWith(idle.id, { ai: "openai", model: "gpt-5.5", effort: "high" }),
  );
});

test("オフの AI の会話は送れず、理由を出す", async () => {
  const off = {
    ...sampleBothAISettings,
    ai: { ...sampleBothAISettings.ai, claude: { ...sampleBothAISettings.ai.claude, enabled: false } },
  };
  renderWithApi(<Written agent={{ ...idle, started: true }} initial="直して" />, {
    api: fakeApi({ settings: async () => off }),
  });
  expect(await screen.findByText("Claude はオフです。設定でオンにすると送れます")).toBeTruthy();
  expect(screen.getByRole("button", { name: "送信" })).toHaveProperty("disabled", true);
  expect(await picker("モデル: Claude 既定")).toHaveProperty("disabled", true);
});

test("「既定」には、実際に使われるモデルとエフォートを添える", async () => {
  const user = userEvent.setup();
  const appliedModel = vi.fn(async () => ({ model: "Opus 5.6", effort: "medium" }));
  renderWithApi(<Written agent={chosen("", "")} />, { api: fakeApi({ appliedModel }) });
  await user.click(await picker("モデル: Claude 既定（Opus 5.6・中）"));
  fireEvent.click(await row("Claude"));
  fireEvent.click(await row("既定（Opus 5.6）"));
  await row("既定（中）");
  expect(appliedModel).toHaveBeenCalledWith(idle.id, { ai: "claude", model: "", effort: "" });
});

test.each([
  ["", "", "既定（Opus 5.6・高）"],
  ["", "low", "既定（Opus 5.6）・低"],
  ["opus", "", "Opus・既定（高）"],
  ["opus", "low", "Opus・低"],
  ["haiku", "", "Haiku"],
])("モデル「%s」とエフォート「%s」のボタンは「%s」", async (model, effort, label) => {
  renderWithApi(<Written agent={chosen(model, effort)} />, {
    api: fakeApi({ appliedModel: async () => ({ model: "Opus 5.6", effort: "high" }) }),
  });
  await picker(`モデル: Claude ${label}`);
});

test("一覧に無いモデルは ID で出す。変えられなければ理由を出す", async () => {
  const user = userEvent.setup();
  renderWithApi(
    <>
      <Written agent={chosen("old-model", "")} />
      <NoticeHost />
    </>,
    { api: fakeApi({ setModel: failing }) },
  );
  await user.click(await picker("モデル: Claude old-model・既定"));
  fireEvent.click(await row("Claude"));
  fireEvent.click(await row("old-model"));
  fireEvent.click(await row("低"));
  await waitFor(() => expect(notice()).toContain("予期しないエラーが起きました"));
});
