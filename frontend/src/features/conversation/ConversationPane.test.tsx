import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ComponentProps, useRef, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { advance } from "../../testing/advance";
import { failing, fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import {
  sampleAgent,
  sampleLead,
  sampleAttachmentItem,
  sampleQuestion,
  sampleTask,
  sampleTeamAgent,
  sampleTimeline,
  sampleNoticeTimeline,
  sampleRestartedTimeline,
  sampleCompactedTimeline,
  sampleClearedTimeline,
} from "../../testing/samples";
import { stubScroll } from "../../testing/stubScroll";
import { ConversationPane } from "./ConversationPane";
import { createDrafts } from "./drafts";

afterEach(() => vi.useRealTimers());

// 書きかけの文と入力欄の ref は外側が持つ(本番では Shell)
function Pane(props: Omit<ComponentProps<typeof ConversationPane>, "task" | "drafts" | "composerRef">) {
  const [drafts] = useState(createDrafts);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  return <ConversationPane {...props} task={sampleTask} drafts={drafts} composerRef={composerRef} />;
}

test("送信の返事を待つあいだに書き足した文は消さない", async () => {
  const user = userEvent.setup();
  let sent = () => {};
  const send = () => new Promise<void>((resolve) => (sent = resolve));
  renderWithApi(<Pane agent={sampleAgent} />, { api: fakeApi({ send }) });
  await user.type(composer(), "直して{Enter}。あとテストも");

  await act(async () => sent());

  expect(composer().value).toBe("直して。あとテストも");
});

test("許可を押すと respondPermission(agentId, requestId, true)", async () => {
  const user = userEvent.setup();
  const respondPermission = vi.fn(async () => {});
  renderWithApi(<Pane agent={sampleAgent} />, {
    api: fakeApi({ respondPermission }),
  });

  // 返事待ちの許可確認(git push)にだけボタンが出る。止まって無効になったもの(terraform plan)には出ない
  expect(await screen.findByText("プロセスが停止したため無効になりました")).toBeTruthy();
  expect(screen.getByText("Bash git push origin fix-warden-login")).toBeTruthy();
  const allow = screen.getAllByRole("button", { name: "許可" });
  expect(allow).toHaveLength(1);

  await user.click(allow[0]);

  expect(respondPermission).toHaveBeenCalledWith(sampleAgent.id, "req_01", true);
});

test("質問の項目は許可確認ではなく、答える欄で出す", async () => {
  const user = userEvent.setup();
  const answerQuestion = vi.fn(async () => {});
  renderWithApi(<Pane agent={sampleAgent} />, {
    api: fakeApi({ timeline: async () => [sampleQuestion], answerQuestion }),
  });

  await user.click(await screen.findByRole("radio", { name: "push だけ" }));
  expect(screen.queryByRole("button", { name: "許可" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "回答" }));

  expect(answerQuestion).toHaveBeenCalledWith(sampleAgent.id, "req_02", [
    { question: "push したあと PR を作りますか？", labels: ["push だけ"], other: "" },
  ]);
});

const composerName = "あなたとして warden-tf に送信";
const composer = () => screen.getByRole("textbox", { name: composerName }) as HTMLTextAreaElement;
// フォーカスを移すのは少し後なので、移すならここまでに移る
const settle = () => advance(150);

test("会話を開くと入力欄にフォーカスが移る", async () => {
  renderWithApi(<Pane agent={sampleAgent} />);
  await waitFor(() => expect(document.activeElement).toBe(composer()));
});

test.each([
  ["input", <input key="other" aria-label="ほかの欄" />],
  ["textarea", <textarea key="other" aria-label="ほかの欄" />],
])("ほかの入力欄(%s)にフォーカスがあるときは、会話を開いても奪わない", async (_, field) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  renderWithApi(
    <>
      {field}
      <Pane agent={sampleAgent} />
    </>,
  );
  const other = screen.getByRole("textbox", { name: "ほかの欄" });
  act(() => other.focus());
  await settle();
  expect(document.activeElement).toBe(other);
});

test.each(["dialog", "alertdialog"])(
  "%s が開いているあいだは、会話を開いても入力欄へフォーカスを移さない",
  async (role) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderWithApi(
      <>
        <div role={role} aria-label="新しいタスク">
          <button>閉じる</button>
        </div>
        <Pane agent={sampleAgent} />
      </>,
    );
    const close = screen.getByRole("button", { name: "閉じる" });
    act(() => close.focus());
    await settle();
    expect(document.activeElement).toBe(close);
  },
);

test.each([
  ["下端にいるときは、下端に付いて行く", 600, 700],
  ["上を読んでいるときは、動かさない", 200, 200],
])("入力欄が伸びて時系列の高さが縮んだとき、%s", async (_, before, after) => {
  const callbacks: (() => void)[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  // jsdom は高さを測らないので、中身 1000px が 400px の欄に入っていることにする
  let height = 400;
  const size = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => height);
  const content = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(1000);
  try {
    renderWithApi(<Pane agent={sampleAgent} />);
    const [message] = await screen.findAllByRole("article");
    const scroller = message.closest(".overflow-y-auto") as HTMLElement;
    scroller.scrollTop = before;

    height = 300;
    act(() => callbacks.forEach((callback) => callback()));

    // jsdom は scrollTop を下端で止めないので、下端までの残りで比べる
    expect(Math.min(scroller.scrollTop, 1000 - height)).toBe(after);
  } finally {
    size.mockRestore();
    content.mockRestore();
    vi.unstubAllGlobals();
  }
});

test("やり取りが無いと「warden-tf に何を頼みますか?」と出す", async () => {
  renderWithApi(<Pane agent={sampleAgent} />, { api: fakeApi({ timeline: async () => [] }) });
  expect(await screen.findByText("warden-tf に何を頼みますか?")).toBeTruthy();
});

test("あなたの発言には頭文字を付けない。左の発言には付ける", async () => {
  renderWithApi(<Pane agent={sampleAgent} />);

  const [mine] = await screen.findAllByRole("article", { name: "あなた" });
  expect(within(mine).queryByText("あ")).toBeNull();
  const [theirs] = screen.getAllByRole("article", { name: "warden-tf" });
  expect(within(theirs).getByText("W")).toBeTruthy();
});

// 名前(「A → B」の形を含む)で会話の 1 通を探し、置かれた側を返す
async function sideOf(name: string, text: string): Promise<string | undefined> {
  const messages = await screen.findAllByRole("article", { name });
  const message = messages.find((m) => m.textContent?.includes(text));
  if (!message) throw new Error(`${name} の「${text}」がありません`);
  return message.dataset.side;
}

test("エージェントの会話では、リードからの指示が右で名前つき", async () => {
  renderWithApi(<Pane agent={sampleTeamAgent} />);

  // from: "lead" の user は、あなたの発言と同じ右
  expect(await sideOf("リード", "ingress のコールバック")).toBe("right");
  expect(await sideOf("あなた", "PR は下書きで作って")).toBe("right");
});

test("エージェントの会話では、ws_msg で送った報告が左に「aurora → リード」で出る", async () => {
  renderWithApi(<Pane agent={sampleTeamAgent} />);

  expect(await sideOf("aurora → リード", "kustomize build も通っています")).toBe("left");
});

test("ws_msg で送れなかった文は、吹き出しの下に送れなかった理由を出す", async () => {
  renderWithApi(<Pane agent={sampleTeamAgent} />);

  const [failed] = await screen.findAllByRole("article", { name: "aurora → warden-tf" });
  expect(failed.textContent).toContain("そちらも /auth/callback に合わせてください");
  expect(
    within(failed).getByText("送信できませんでした: 入力が正しくありません: エージェントが送れる宛先は lead だけです"),
  ).toBeTruthy();
  // 送れた報告には出さない
  const [sent] = screen.getAllByRole("article", { name: "aurora → リード" });
  expect(within(sent).queryByText(/送信できませんでした/)).toBeNull();
});

test("リードの会話は、あなたとリードの発言だけが吹き出しで、エージェントとのやり取りは作業の行", async () => {
  const user = userEvent.setup();
  renderWithApi(<Pane agent={sampleLead} />);

  expect(await sideOf("あなた", "/auth/callback に揃えて")).toBe("right");
  expect(await sideOf("リード", "リポごとにエージェントを作って")).toBe("left");
  expect(screen.getAllByRole("article").map((a) => a.getAttribute("aria-label"))).toEqual([
    "あなた",
    "リード",
    "リード",
  ]);
  expect(screen.getByRole("textbox", { name: "あなたとして リード に送信" })).toBeTruthy();

  // 作業を開き、届いた報告の行を開くと全文が読める
  await user.click(screen.getByRole("button", { name: /作業 4 件/ }));
  const report = screen.getByRole("button", { name: /^aurora 【やったこと】/ });
  await user.click(report);
  expect(report.nextElementSibling?.textContent).toBe(
    "【やったこと】ingress を直しました。\nkustomize build も通っています。",
  );
  // ws の道具は CLI の名前でなく、利用者向けの名前で出す
  expect(screen.queryByText(/mcp__/)).toBeNull();
});

test("エージェントとリードの発言は Markdown で描き、あなたの発言は書いたまま出す", async () => {
  const [mine, theirs] = sampleTimeline.filter((it) => it.kind === "message");
  const timeline = async () => [
    { ...mine, text: "**ここ**を直して" },
    { ...theirs, text: "直しました。\n\n- **main.tf**: 1 行\n- `README.md`: 変更なし" },
  ];
  renderWithApi(<Pane agent={sampleAgent} />, { api: fakeApi({ timeline }) });

  const [you] = await screen.findAllByRole("article", { name: "あなた" });
  expect(you.textContent).toContain("**ここ**を直して");
  const [agent] = screen.getAllByRole("article", { name: "warden-tf" });
  expect(within(agent).getAllByRole("listitem")).toHaveLength(2);
  expect(within(agent).getByText("main.tf").tagName).toBe("STRONG");
});

test("ソロの会話では、あなたの発言が右、エージェントの発言が左", async () => {
  renderWithApi(<Pane agent={sampleAgent} />);

  expect(await sideOf("あなた", "redirect_uris に末尾スラッシュ付きの URL を足して")).toBe("right");
  expect(await sideOf("warden-tf", "push してよいですか?")).toBe("left");
});

test("アプリからの知らせは吹き出しでなく案内にする", async () => {
  renderWithApi(<Pane agent={sampleAgent} />, { api: fakeApi({ timeline: async () => sampleNoticeTimeline }) });

  const notice = await screen.findByText(/リードが付きました/);
  // エージェントに宛てた文だと分かる見出しが付き、本文の `ws_msg` はコードとして描かれる(バッククォートは見えない)
  expect(screen.getByText("アプリからエージェントへの通知")).toBeTruthy();
  expect(screen.getByText("ws_msg").tagName).toBe("CODE");
  expect(notice.textContent).not.toContain("`");
  // 知らせは吹き出し(article)でなく、名前(あなた、@tsumugi)も付かない。吹き出しは 1 つ目のあなたの指示だけ
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(notice.closest("article")).toBeNull();
  expect(screen.queryByText("@tsumugi")).toBeNull();
  expect(notice.closest("div.ml-\\[38px\\]")).toBeTruthy();
});

test("会話を始め直した知らせは、エージェント宛ての見出しを付けずに案内にする", async () => {
  renderWithApi(<Pane agent={sampleAgent} />, { api: fakeApi({ timeline: async () => sampleRestartedTimeline }) });

  const notice = await screen.findByText(/新しい会話で続けます/);
  expect(notice.closest("article")).toBeNull();
  expect(screen.queryByText("アプリからエージェントへの通知")).toBeNull();
  expect(screen.queryByText(/@tsumugi/)).toBeNull();
});

test("圧縮された所に目印を出し、前後の作業を分ける。編集できるのは後の発言だけ", async () => {
  renderWithApi(<Pane agent={sampleAgent} />, { api: fakeApi({ timeline: async () => sampleCompactedTimeline }) });

  const mark = await screen.findByText("会話が圧縮されました。次の応答より前の発言は編集できません。");
  const before = screen.getByText("作業 2 件");
  const after = screen.getByText("作業 1 件");
  expect(before.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(mark.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "編集" })).toHaveLength(1);
});

test("クリアされた所に目印を出し、前のやり取りも残す", async () => {
  renderWithApi(<Pane agent={sampleAgent} />, { api: fakeApi({ timeline: async () => sampleClearedTimeline }) });

  const mark = await screen.findByText(
    "会話がクリアされました。これより前のやり取りは、エージェントに引き継がれません。",
  );
  const before = screen.getByText("直しました。");
  const after = screen.getByText("次は README を直して");
  expect(before.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(mark.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

// sampleTimeline の返事待ちの確認(req_01)と、その後ろに続くメッセージ
const waiting = sampleTimeline.filter((it) => it.requestId === "req_01");
const later = sampleTimeline.filter((it) => it.kind === "message");

// Shell の代わりに focusRequestId を持つ。onFocused で null に戻し、ボタンで通知をもう一度押したことにする
function Opened({ onFocused }: { onFocused: () => void }) {
  const [requestId, setRequestId] = useState<string | null>("req_01");
  return (
    <>
      <button type="button" onClick={() => setRequestId("req_01")}>
        通知を押す
      </button>
      <Pane
        agent={sampleAgent}
        focusRequestId={requestId}
        onFocused={() => {
          onFocused();
          setRequestId(null);
        }}
      />
    </>
  );
}

test("通知から開くと、その確認まで送る。同じ通知をもう一度押すと、また送る", async () => {
  const user = userEvent.setup();
  const { scrollIntoView, scrollTops } = stubScroll();
  const onFocused = vi.fn();
  renderWithApi(<Opened onFocused={onFocused} />, {
    api: fakeApi({ timeline: async () => [...waiting, ...later] }),
  });

  const command = await screen.findByText("Bash git push origin fix-warden-login");
  await waitFor(() => expect(onFocused).toHaveBeenCalledTimes(1));
  const card = command.closest<HTMLElement>('[tabindex="-1"]');
  expect(document.activeElement).toBe(card);
  expect(scrollIntoView.mock.contexts).toEqual([card]);
  expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });
  // focusRequestId が null に戻っても、いちばん下へは飛ばない
  expect(scrollTops).toEqual([]);

  await user.click(screen.getByRole("button", { name: "通知を押す" }));

  expect(scrollIntoView.mock.contexts).toEqual([card, card]);
  expect(document.activeElement).toBe(card);
  expect(onFocused).toHaveBeenCalledTimes(2);
  expect(scrollTops).toEqual([]);
});

test("質問の確認にも送る", async () => {
  stubScroll();
  renderWithApi(<Pane agent={sampleAgent} focusRequestId="req_02" />, {
    api: fakeApi({ timeline: async () => [sampleQuestion, ...later] }),
  });

  const radio = await screen.findByRole("radio", { name: "push だけ" });
  await waitFor(() => expect(document.activeElement?.contains(radio)).toBe(true));
  expect(document.activeElement).not.toBe(document.body);
  expect(document.activeElement?.contains(screen.getByText("push してよいですか?"))).toBe(false);
});

// 会話を開いたあと別の会話へ移り、通知から戻る。時系列はキャッシュに残っている
function Returned({ onFocused }: { onFocused: () => void }) {
  const [shown, setShown] = useState(true);
  const [requestId, setRequestId] = useState<string | null>(null);
  return (
    <>
      <button type="button" onClick={() => setShown(false)}>
        ほかの会話へ
      </button>
      <button
        type="button"
        onClick={() => {
          setShown(true);
          setRequestId("req_01");
        }}
      >
        通知を押す
      </button>
      {shown && (
        <Pane
          agent={sampleAgent}
          focusRequestId={requestId}
          onFocused={() => {
            onFocused();
            setRequestId(null);
          }}
        />
      )}
    </>
  );
}

test("キャッシュに確認があるときは、取り直しを待ってから送り、増えた項目でいちばん下へ飛ばない", async () => {
  const user = userEvent.setup();
  const { scrollTops } = stubScroll();
  const onFocused = vi.fn();
  let items = waiting;
  renderWithApi(<Returned onFocused={onFocused} />, { api: fakeApi({ timeline: async () => items }) });
  await screen.findByText("Bash git push origin fix-warden-login");

  await user.click(screen.getByRole("button", { name: "ほかの会話へ" }));
  items = [...waiting, ...later];
  const before = scrollTops.length;
  await user.click(screen.getByRole("button", { name: "通知を押す" }));

  await screen.findByText("push してよいですか?");
  await waitFor(() => expect(onFocused).toHaveBeenCalledTimes(1));
  const command = screen.getByText("Bash git push origin fix-warden-login");
  expect(document.activeElement).toBe(command.closest('[tabindex="-1"]'));
  expect(scrollTops.slice(before)).toEqual([]);
});

test("確認がまだ届いていなければ、届いてから送る", async () => {
  const { scrollIntoView, scrollTops } = stubScroll();
  const onFocused = vi.fn();
  let items = later;
  const { queryClient } = renderWithApi(<Opened onFocused={onFocused} />, {
    api: fakeApi({ timeline: async () => items }),
  });

  await screen.findByText("push してよいですか?");
  expect(scrollIntoView).not.toHaveBeenCalled();
  expect(onFocused).not.toHaveBeenCalled();
  expect(scrollTops).toEqual([]);

  items = [...later, ...waiting];
  await act(() => queryClient.invalidateQueries({ queryKey: ["timeline", sampleAgent.id] }));

  const command = await screen.findByText("Bash git push origin fix-warden-login");
  await waitFor(() => expect(onFocused).toHaveBeenCalledTimes(1));
  expect(document.activeElement).toBe(command.closest('[tabindex="-1"]'));
  expect(scrollTops).toEqual([]);
});

test("focusRequestId が無ければ、いままでどおりいちばん下を見せる", async () => {
  const { scrollIntoView, scrollTops } = stubScroll();
  let items = waiting;
  const { queryClient } = renderWithApi(<Pane agent={sampleAgent} />, {
    api: fakeApi({ timeline: async () => items }),
  });

  await screen.findByText("Bash git push origin fix-warden-login");
  await waitFor(() => expect(scrollTops[scrollTops.length - 1]).toBe(1000));
  expect(scrollIntoView).not.toHaveBeenCalled();

  const before = scrollTops.length;
  items = [...waiting, ...later];
  await act(() => queryClient.invalidateQueries({ queryKey: ["timeline", sampleAgent.id] }));
  await waitFor(() => expect(scrollTops).toHaveLength(before + 1));
});

test("添付した画像は縮小表示、ほかのファイルは名前で出す。中身が無くなった画像も名前は残る", async () => {
  const item = { ...sampleAttachmentItem, text: "" };
  const { container, unmount } = renderWithApi(<Pane agent={sampleAgent} />, {
    api: fakeApi({ timeline: async () => [item] }),
  });
  const list = await screen.findByRole("list", { name: "添付ファイル" });
  expect(within(list).getByText("server.log")).toBeTruthy();
  await waitFor(() => expect(container.querySelectorAll('img[src^="data:image/png;base64,"]')).toHaveLength(1));
  // 会話に出したものは外せない
  expect(within(list).queryByRole("button")).toBeNull();
  unmount();

  const gone = renderWithApi(<Pane agent={sampleAgent} />, {
    api: fakeApi({ timeline: async () => [item], attachmentData: failing }),
  });
  expect(await screen.findByText("画面.png")).toBeTruthy();
  expect(gone.container.querySelector("img")).toBeNull();
});

// 送った PC の名前は相手が決めるので、この PC の送り手と同じ名前でも取り違えない
test.each(["windows-pc", "あなた", "リード", "@tsumugi"])(
  "別の PC(名前が %s)から届いた文は、「別の PC から」と名前の行を付けて、書いたまま出す",
  async (name) => {
    const [mine] = sampleTimeline.filter((it) => it.kind === "message");
    // from があっても、via を先に見る
    const timeline = async () => [{ ...mine, via: name, from: name, text: "**ここ**を直して" }];
    renderWithApi(<Pane agent={sampleAgent} />, { api: fakeApi({ timeline }) });

    const sent = await screen.findByRole("article", { name: "別の PC から" });
    expect(sent.getAttribute("data-side")).toBe("right");
    expect(sent.textContent).toContain("**ここ**を直して");
    const line = within(sent).getByText(`相手の名前: ${name}`);
    // 名前の行は本文と分け、長ければ切る
    expect(line.title).toBe(line.textContent);
    expect(line.className.split(" ")).toContain("truncate");
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.queryByText("アプリからエージェントへの通知")).toBeNull();
  },
);
