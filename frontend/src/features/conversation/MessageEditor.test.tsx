import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { expect, test, vi } from "vitest";
import { type Api, ApiError, type ItemView } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleAgent, sampleAttachmentItem, sampleRewritableTimeline, sampleTask } from "../../testing/samples";
import { ConversationPane } from "./ConversationPane";
import { createDrafts } from "./drafts";

const [first, , second] = sampleRewritableTimeline;

function Pane() {
  const [drafts] = useState(createDrafts);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  return <ConversationPane agent={sampleAgent} task={sampleTask} drafts={drafts} composerRef={composerRef} />;
}

const edits = () => screen.findAllByRole("button", { name: "編集" });
const editor = () => screen.getByRole("textbox", { name: "発言" }) as HTMLTextAreaElement;
const closed = () => expect(screen.queryByRole("textbox", { name: "発言" })).toBeNull();

// open は index 番目の書き直せる発言の編集を開く
async function open(overrides: Partial<Api> = {}, index = 1) {
  const user = userEvent.setup();
  const rewrite = vi.fn(async () => {});
  const timeline = vi.fn(async (): Promise<ItemView[]> => sampleRewritableTimeline);
  const tree = vi.fn(async () => []);
  const r = renderWithApi(<Pane />, { api: fakeApi({ timeline, rewrite, tree, ...overrides }) });
  const buttons = await edits();
  // 入力欄は、会話を開いて少したってからフォーカスを取る。先に済ませないと、編集を閉じて戻したフォーカスを取られることがある
  await waitFor(() => expect(document.activeElement?.matches("textarea")).toBe(true));
  await user.click(buttons[index]);
  return { user, rewrite, timeline, ...r };
}

test("書き直せる発言にだけ「編集」がある", async () => {
  renderWithApi(<Pane />, { api: fakeApi({ timeline: async () => sampleRewritableTimeline }) });
  expect(await edits()).toHaveLength(sampleRewritableTimeline.filter((it) => it.rewritable).length);
  expect(sampleRewritableTimeline.some((it) => it.role === "user" && !it.rewritable)).toBe(true);
});

test("「編集」を押すと、元の文の入った欄にフォーカスが移り、案内が出る", async () => {
  await open();
  expect(editor().value).toBe(second.text);
  expect(document.activeElement).toBe(editor());
  expect(screen.getByText("以降のやり取りは取り消されます。変更済みのファイルは元に戻りません。")).toBeTruthy();
});

test("Enter で 1 回だけ送り、済んだら欄を閉じて取り直す", async () => {
  const { user, rewrite, timeline, queryClient } = await open();
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  const before = timeline.mock.calls.length;
  await user.clear(editor());
  await user.type(editor(), "こう{Shift>}{Enter}{/Shift}直して{Enter}");
  expect(rewrite.mock.calls).toEqual([[sampleAgent.id, second.messageId, "こう\n直して"]]);
  await waitFor(closed);
  await waitFor(() => expect(timeline.mock.calls.length).toBeGreaterThan(before));
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["tree"] });
});

test("文を変えなくても送れる", async () => {
  const { user, rewrite } = await open();
  await user.click(within(screen.getByRole("form", { name: "発言の編集" })).getByRole("button", { name: "送信" }));
  expect(rewrite).toHaveBeenCalledWith(sampleAgent.id, second.messageId, second.text);
});

test("日本語の変換中の Enter と Esc は使わない", async () => {
  const { rewrite } = await open();
  for (const key of ["Enter", "Escape"]) {
    fireEvent.keyDown(editor(), { key, isComposing: true });
    fireEvent.keyDown(editor(), { key, keyCode: 229 });
  }
  expect(rewrite).not.toHaveBeenCalled();
  expect(editor()).toBeTruthy();
});

test("Esc とキャンセルで、送らずに閉じる。「編集」にフォーカスが戻る", async () => {
  const { user, rewrite } = await open();
  await user.keyboard("{Escape}");
  closed();
  expect(document.activeElement).toBe((await edits())[1]);
  await user.click((await edits())[1]);
  await user.click(screen.getByRole("button", { name: "キャンセル" }));
  closed();
  expect(rewrite).not.toHaveBeenCalled();
});

test("空白だけなら送れない", async () => {
  const { user, rewrite } = await open();
  await user.clear(editor());
  await user.type(editor(), " 　{Enter}");
  expect(rewrite).not.toHaveBeenCalled();
});

test("送信中は二重に送れない", async () => {
  let done = () => {};
  const rewrite = vi.fn(() => new Promise<void>((r) => (done = r)));
  const { user } = await open({ rewrite });
  await user.keyboard("{Enter}{Enter}{Escape}");
  expect(rewrite).toHaveBeenCalledTimes(1);
  expect(editor()).toBeTruthy();
  await act(async () => done());
  await waitFor(closed);
});

test("失敗したら、欄を開いたまま理由を出す", async () => {
  const rewrite = vi.fn(async () => {
    throw new ApiError("conflict", "この発言は編集できません");
  });
  const { user } = await open({ rewrite });
  await user.type(editor(), "追記{Enter}");
  expect((await screen.findByRole("alert")).textContent).toBe("この発言は編集できません");
  expect(editor().value).toBe(`${second.text}追記`);
});

test("書きかけの間に時系列が増えても、文が残る", async () => {
  let items = sampleRewritableTimeline;
  const { user, queryClient } = await open({ timeline: async () => items });
  await user.type(editor(), "追記");
  items = [...items, { ...first, text: "あとから届いた文", messageId: "m9" }];
  await act(() => queryClient.invalidateQueries({ queryKey: ["timeline", sampleAgent.id] }));
  expect(await screen.findByText("あとから届いた文")).toBeTruthy();
  expect(editor().value).toBe(`${second.text}追記`);
});

test("元の添付を外せない形で出し、文が空でも送れる", async () => {
  const item = { ...second, attachments: sampleAttachmentItem.attachments };
  const { user, rewrite } = await open({ timeline: async () => [item] }, 0);
  const files = within(screen.getByRole("form", { name: "発言の編集" })).getByRole("list", { name: "添付ファイル" });
  expect(within(files).getAllByRole("listitem")).toHaveLength(item.attachments.length);
  expect(within(files).queryByRole("button")).toBeNull();
  await user.clear(editor());
  await user.keyboard("{Enter}");
  expect(rewrite.mock.calls).toEqual([[sampleAgent.id, item.messageId, ""]]);
});

test("書きかけの間に時系列の取り直しに失敗しても、文が残る", async () => {
  let fail = false;
  const { user, queryClient } = await open({
    timeline: async () => {
      if (fail) throw new Error("読めません");
      return sampleRewritableTimeline;
    },
  });
  await user.type(editor(), "追記");
  fail = true;
  await act(() => queryClient.invalidateQueries({ queryKey: ["timeline", sampleAgent.id] }));
  await waitFor(() => expect(queryClient.getQueryState(["timeline", sampleAgent.id])?.status).toBe("error"));
  expect(editor().value).toBe(`${second.text}追記`);
});

test("書きかけの間に時系列が増えても、いちばん下へ送らない", async () => {
  let items = sampleRewritableTimeline;
  const { queryClient } = await open({ timeline: async () => items });
  const scrollTop = vi.spyOn(Element.prototype, "scrollTop", "set");
  try {
    items = [...items, { ...first, text: "あとから届いた文", messageId: "m9" }];
    await act(() => queryClient.invalidateQueries({ queryKey: ["timeline", sampleAgent.id] }));
    expect(await screen.findByText("あとから届いた文")).toBeTruthy();
    expect(scrollTop).not.toHaveBeenCalled();
  } finally {
    scrollTop.mockRestore();
  }
});

test("開ける欄は 1 つ。下の入力欄の書きかけは変わらない", async () => {
  const { user } = await open();
  const composer = screen.getByRole("textbox", { name: "あなたとして warden-tf に送信" }) as HTMLTextAreaElement;
  await user.type(composer, "下の書きかけ");
  await user.click((await edits())[0]);
  expect(editor().value).toBe(first.text);
  await user.keyboard("{Escape}");
  expect(composer.value).toBe("下の書きかけ");
});

test("送信中に別の発言の編集を開いたら、済んでもそちらは閉じない", async () => {
  let done = () => {};
  const { user } = await open({ rewrite: () => new Promise<void>((r) => (done = r)) });
  await user.keyboard("{Enter}");
  await user.click((await edits())[0]);
  await act(async () => done());
  expect(editor().value).toBe(first.text);
});
