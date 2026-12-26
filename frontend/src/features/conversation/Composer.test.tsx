import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { AgentView } from "../../api/client";
import { clearNotice } from "../../app/notice";
import { NoticeHost } from "../../app/NoticeHost";
import { failing, fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleAgent, sampleCommands } from "../../testing/samples";
import { Composer } from "./Composer";

// 通知はアプリ全体で 1 つのストアなので、テストごとに消す
afterEach(() => act(clearNotice));

const idle = { ...sampleAgent, status: "idle" };

// 書きかけの文は外側が持つ(本番では ConversationPane)
function Written({ agent, initial = "" }: { agent: AgentView; initial?: string }) {
  const [text, setText] = useState(initial);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  return <Composer agent={agent} text={text} onTextChange={setText} onSent={() => setText("")} inputRef={inputRef} />;
}

const textbox = () => screen.getByRole("textbox", { name: "あなたとして warden-tf に送る" }) as HTMLTextAreaElement;

test.each([
  ["idle", "", ["送信"]],
  ["stopped", "", ["送信"]],
  ["idle", "直して", ["送信"]],
  ["starting", "", ["止める"]],
  ["working", "", ["止める"]],
  ["waiting", "", ["止める"]],
  ["starting", "直して", ["止める", "送信"]],
  ["working", "直して", ["止める", "送信"]],
  ["waiting", "直して", ["止める", "送信"]],
])("%s で「%s」と書いてあるとき、ボタンは %j", (status, text, names) => {
  renderWithApi(<Written agent={{ ...sampleAgent, status }} initial={text} />);
  expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(names);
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

  expect(send).toHaveBeenCalledWith(sampleAgent.id, " 直して");
  await waitFor(() => expect(textbox().value).toBe(""));
});

test("止めるを押すと interrupt(agentId) を呼び、書きかけの文は送らずに残す", async () => {
  const user = userEvent.setup();
  const interrupt = vi.fn(async () => {});
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={{ ...sampleAgent, status: "working" }} initial="直して" />, {
    api: fakeApi({ interrupt, send }),
  });

  await user.click(screen.getByRole("button", { name: "止める" }));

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

  await user.click(screen.getByRole("button", { name: "止める" }));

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

  expect(send).toHaveBeenCalledWith(sampleAgent.id, "直して");
  await waitFor(() => expect(textbox().value).toBe(""));
});

test("空の欄(空白だけのときも)の Enter では送らず、改行も入らない", async () => {
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ send }) });

  await user.type(textbox(), "{Enter} {Enter}");
  await act(() => new Promise((r) => setTimeout(r, 50)));

  expect(send).not.toHaveBeenCalled();
  expect(textbox().value).toBe(" ");
});

test("Shift+Enter では改行し、送らない", async () => {
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ send }) });

  await user.type(textbox(), "直して{Shift>}{Enter}{/Shift}ください");
  await act(() => new Promise((r) => setTimeout(r, 50)));

  expect(send).not.toHaveBeenCalled();
  expect(textbox().value).toBe("直して\nください");
});

test("変換中の Enter では送らない", async () => {
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={sampleAgent} />, { api: fakeApi({ send }) });
  const box = textbox();
  await user.type(box, "なしで");

  // 変換の確定。isComposing が真のものと、Safari のように偽で keyCode 229 のもの
  fireEvent.keyDown(box, { key: "Enter", isComposing: true });
  fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
  // 送るのは非同期なので、呼ばれるならここまでに呼ばれる
  await act(() => new Promise((r) => setTimeout(r, 50)));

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
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} initial="直して" />, { api: fakeApi({ send }), platform });

  fireEvent.keyDown(textbox(), { key: "Enter", ...keys });
  await act(() => new Promise((r) => setTimeout(r, 50)));

  expect(send).toHaveBeenCalledTimes(sends ? 1 : 0);
});

test.each(["mac", "windows"] as const)("%s でも、送るキーを Enter と出す", (platform) => {
  renderWithApi(<Written agent={idle} />, { platform });
  expect(screen.getByText("Enter で送信")).toBeTruthy();
  expect(screen.getByRole("button", { name: "送信" }).getAttribute("title")).toBe("送信 Enter");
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
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ commands: async () => sampleCommands, send }) });

  await user.type(textbox(), "/zzz");
  await act(() => new Promise((r) => setTimeout(r, 20)));
  expect(screen.queryByRole("listbox")).toBeNull();

  await user.keyboard("{Enter}");
  expect(send).toHaveBeenCalledWith(sampleAgent.id, "/zzz");
});

test("文の途中の / では候補を出さない", async () => {
  const user = userEvent.setup();
  renderWithApi(<Written agent={idle} />, { api: withCommands() });

  await user.type(textbox(), "直して /bra");
  await act(() => new Promise((r) => setTimeout(r, 20)));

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
  await act(() => new Promise((r) => setTimeout(r, 20)));

  expect(screen.queryByRole("listbox")).toBeNull();
  expect(screen.queryByRole("status")?.textContent ?? "").toBe("");
});

test("候補が出ているときの Enter は候補を選び、送らない", async () => {
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ commands: async () => sampleCommands, send }) });

  await user.type(textbox(), "/brain");
  await suggestions();
  await user.keyboard("{Enter}");
  await act(() => new Promise((r) => setTimeout(r, 50)));

  expect(textbox().value).toBe("/superpowers:brainstorming ");
  expect(send).not.toHaveBeenCalled();
});

test("候補が出ているときの Shift+Enter は改行し、候補を選ばない", async () => {
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ commands: async () => sampleCommands, send }) });

  await user.type(textbox(), "/bra");
  await suggestions();
  await user.keyboard("{Shift>}{Enter}{/Shift}");
  await act(() => new Promise((r) => setTimeout(r, 50)));

  expect(textbox().value).toBe("/bra\n");
  expect(send).not.toHaveBeenCalled();
});

test.each([
  ["mac", { metaKey: true }],
  ["windows", { ctrlKey: true }],
] as const)("候補が出ているとき、%s で %o の Enter は候補を選ばず、送らない", async (platform, keys) => {
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={idle} />, { api: fakeApi({ commands: async () => sampleCommands, send }), platform });

  await user.type(textbox(), "/bra");
  await suggestions();
  fireEvent.keyDown(textbox(), { key: "Enter", ...keys });
  await act(() => new Promise((r) => setTimeout(r, 50)));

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
