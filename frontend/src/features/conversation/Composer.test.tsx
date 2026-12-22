import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { AgentView } from "../../api/client";
import { clearNotice } from "../../app/notice";
import { NoticeHost } from "../../app/NoticeHost";
import { failing, fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleAgent } from "../../testing/samples";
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

const textbox = () => screen.getByRole("textbox", { name: "あなたとして zitadel-tf に送る" }) as HTMLTextAreaElement;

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

  const hint = screen.getByText("⌘Enter で送信");

  await user.click(screen.getByRole("button", { name: "送信" }));

  const reason = await screen.findByRole("alert");
  expect(reason.textContent).toBe("予期しないエラーが起きました");
  // 前からある要素に role を後から付けると、読み上げられないことがある。別の要素として出す
  expect(reason).not.toBe(hint);
  expect(document.getElementById(textbox().getAttribute("aria-describedby") ?? "")?.textContent).toBe(reason.textContent);
  expect(textbox().value).toBe("直して");
  expect(textbox().getAttribute("aria-invalid")).toBe("true");

  await user.type(textbox(), "ください");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("変換中の ⌘Enter では送らない", async () => {
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Written agent={sampleAgent} />, { api: fakeApi({ send }) });
  const box = textbox();
  await user.type(box, "なしで");

  // 変換の確定。isComposing が真のものと、Safari のように偽で keyCode 229 のもの
  fireEvent.keyDown(box, { key: "Enter", metaKey: true, isComposing: true });
  fireEvent.keyDown(box, { key: "Enter", metaKey: true, keyCode: 229 });
  // 送るのは非同期なので、呼ばれるならここまでに呼ばれる
  await act(() => new Promise((r) => setTimeout(r, 50)));

  expect(send).not.toHaveBeenCalled();
  expect(box.value).toBe("なしで");
});
