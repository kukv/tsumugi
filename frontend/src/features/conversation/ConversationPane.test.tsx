import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import type { AgentView, TaskView } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { stubScroll } from "../../testing/stubScroll";
import {
  sampleAgent,
  sampleOrchestrator,
  sampleQuestion,
  sampleTask,
  sampleTeamAgent,
  sampleTeamTask,
  sampleTimeline,
  sampleNoticeTimeline,
} from "../../testing/samples";
import { ConversationHeader, ConversationPane } from "./ConversationPane";

test("⌘Enter で送信し、入力欄が空になる", async () => {
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<ConversationPane agent={sampleAgent} />, {
    api: fakeApi({ send }),
  });
  const box = screen.getByRole("textbox", { name: "あなたとして zitadel-tf に送る" }) as HTMLTextAreaElement;

  // Enter だけでは送らず、改行になる
  await user.type(box, "末尾スラッシュは{Enter}なしで");
  expect(send).not.toHaveBeenCalled();
  expect(box.value).toBe("末尾スラッシュは\nなしで");

  await user.keyboard("{Meta>}{Enter}{/Meta}");

  expect(send).toHaveBeenCalledWith(sampleAgent.id, "末尾スラッシュは\nなしで");
  await waitFor(() => expect(box.value).toBe(""));
});

test("許可を押すと respondPermission(agentId, requestId, true)", async () => {
  const user = userEvent.setup();
  const respondPermission = vi.fn(async () => {});
  renderWithApi(<ConversationPane agent={sampleAgent} />, {
    api: fakeApi({ respondPermission }),
  });

  // 返事待ちの許可確認(git push)にだけボタンが出る。止まって無効になったもの(terraform plan)には出ない
  expect(await screen.findByText("プロセスが止まったため無効になりました")).toBeTruthy();
  expect(screen.getByText("Bash git push origin fix-zitadel-login")).toBeTruthy();
  const allow = screen.getAllByRole("button", { name: "許可" });
  expect(allow).toHaveLength(1);

  await user.click(allow[0]);

  expect(respondPermission).toHaveBeenCalledWith(sampleAgent.id, "req_01", true);
});

test("質問の項目は許可確認ではなく、答える欄で出す", async () => {
  const user = userEvent.setup();
  const answerQuestion = vi.fn(async () => {});
  renderWithApi(<ConversationPane agent={sampleAgent} />, {
    api: fakeApi({ timeline: async () => [sampleQuestion], answerQuestion }),
  });

  await user.click(await screen.findByRole("radio", { name: "push だけ" }));
  expect(screen.queryByRole("button", { name: "許可" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "回答する" }));

  expect(answerQuestion).toHaveBeenCalledWith(sampleAgent.id, "req_02", [
    { question: "push したあと PR を作りますか？", labels: ["push だけ"], other: "" },
  ]);
});

test("terminal のときは入力欄が無効で「アプリに戻す」が出る", async () => {
  const user = userEvent.setup();
  const returnFromTerminal = vi.fn(async () => {});
  const agent = { ...sampleAgent, status: "terminal" };
  renderWithApi(
    <>
      <ConversationHeader task={sampleTask} agent={agent} onCloseTask={() => {}} />
      <ConversationPane agent={agent} />
    </>,
    {
      api: fakeApi({ returnFromTerminal }),
    },
  );

  const box = screen.getByRole("textbox", { name: "あなたとして zitadel-tf に送る" }) as HTMLTextAreaElement;
  expect(box.disabled).toBe(true);
  expect(screen.getByText("ターミナルで操作中")).toBeTruthy();
  expect(screen.getByText("ターミナルの claude を終了してから戻してください。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "ターミナルで開く" })).toBeNull();

  await user.click(screen.getByRole("button", { name: "アプリに戻す" }));

  expect(returnFromTerminal).toHaveBeenCalledWith(agent.id);
});

// 名前(「A → B」の形を含む)で会話の 1 通を探し、置かれた側を返す
async function sideOf(name: string, text: string): Promise<string | undefined> {
  const messages = await screen.findAllByRole("article", { name });
  const message = messages.find((m) => m.textContent?.includes(text));
  if (!message) throw new Error(`${name} の「${text}」がありません`);
  return message.dataset.side;
}

test("エージェントの会話では、オーケストレーターからの指示が右で名前つき", async () => {
  renderWithApi(<ConversationPane agent={sampleTeamAgent} />);

  // from: "orchestrator" の user は、あなたの発言と同じ右
  expect(await sideOf("オーケストレーター", "ingress のコールバック")).toBe("right");
  expect(await sideOf("あなた", "PR は下書きで作って")).toBe("right");
});

test("エージェントの会話では、ws_msg で送った報告が左に「br-cluster → オーケストレーター」で出る", async () => {
  renderWithApi(<ConversationPane agent={sampleTeamAgent} />);

  expect(await sideOf("br-cluster → オーケストレーター", "kustomize build も通っています")).toBe("left");
});

test("ws_msg で送れなかった文は、吹き出しの下に送れなかった理由を出す", async () => {
  renderWithApi(<ConversationPane agent={sampleTeamAgent} />);

  const [failed] = await screen.findAllByRole("article", { name: "br-cluster → zitadel-tf" });
  expect(failed.textContent).toContain("そちらも /auth/callback に合わせてください");
  expect(within(failed).getByText("送れませんでした: 入力が正しくありません: エージェントが送れる宛先は orchestrator だけです")).toBeTruthy();
  // 送れた報告には出さない
  const [sent] = screen.getAllByRole("article", { name: "br-cluster → オーケストレーター" });
  expect(within(sent).queryByText(/送れませんでした/)).toBeNull();
});

test("オーケストレーターの会話は、あなたとオーケストレーターの発言だけが吹き出しで、エージェントとのやり取りは作業の行", async () => {
  const user = userEvent.setup();
  renderWithApi(<ConversationPane agent={sampleOrchestrator} />);

  expect(await sideOf("あなた", "/auth/callback に揃えて")).toBe("right");
  expect(await sideOf("オーケストレーター", "リポごとにエージェントを作って")).toBe("left");
  expect(screen.getAllByRole("article").map((a) => a.getAttribute("aria-label"))).toEqual([
    "あなた",
    "オーケストレーター",
    "オーケストレーター",
  ]);
  expect(screen.getByRole("textbox", { name: "あなたとして オーケストレーター に送る" })).toBeTruthy();

  // 作業を開き、届いた報告の行を開くと全文が読める
  await user.click(screen.getByRole("button", { name: /作業 4 件/ }));
  const report = screen.getByRole("button", { name: /^br-cluster 【やったこと】/ });
  await user.click(report);
  expect(report.nextElementSibling?.textContent).toBe("【やったこと】ingress を直しました。\nkustomize build も通っています。");
  // ws の道具は CLI の名前でなく、利用者向けの名前で出す
  expect(screen.queryByText(/mcp__/)).toBeNull();
});

test("エージェントとオーケストレーターの発言は Markdown で描き、あなたの発言は書いたまま出す", async () => {
  const [mine, theirs] = sampleTimeline.filter((it) => it.kind === "message");
  const timeline = async () => [
    { ...mine, text: "**ここ**を直して" },
    { ...theirs, text: "直しました。\n\n- **main.tf**: 1 行\n- `README.md`: 変更なし" },
  ];
  renderWithApi(<ConversationPane agent={sampleAgent} />, { api: fakeApi({ timeline }) });

  const [you] = await screen.findAllByRole("article", { name: "あなた" });
  expect(you.textContent).toContain("**ここ**を直して");
  const [agent] = screen.getAllByRole("article", { name: "zitadel-tf" });
  expect(within(agent).getAllByRole("listitem")).toHaveLength(2);
  expect(within(agent).getByText("main.tf").tagName).toBe("STRONG");
});

test("ソロの会話では、あなたの発言が右、エージェントの発言が左", async () => {
  renderWithApi(<ConversationPane agent={sampleAgent} />);

  expect(await sideOf("あなた", "redirect_uris に末尾スラッシュ付きの URL を足して")).toBe("right");
  expect(await sideOf("zitadel-tf", "push してよいですか?")).toBe("left");
});

test("アプリからの知らせは吹き出しでなく案内にする", async () => {
  renderWithApi(<ConversationPane agent={sampleAgent} />, { api: fakeApi({ timeline: async () => sampleNoticeTimeline }) });

  const notice = await screen.findByText(/オーケストレーターが付きました/);
  // エージェントに宛てた文だと分かる見出しが付き、本文の `ws_msg` はコードとして描かれる(バッククォートは見えない)
  expect(screen.getByText("アプリからエージェントへの知らせ")).toBeTruthy();
  expect(screen.getByText("ws_msg").tagName).toBe("CODE");
  expect(notice.textContent).not.toContain("`");
  // 知らせは吹き出し(article)でなく、名前(あなた、@tsumugi)も付かない。吹き出しは 1 つ目のあなたの指示だけ
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(notice.closest("article")).toBeNull();
  expect(screen.queryByText("@tsumugi")).toBeNull();
  expect(notice.closest("div.ml-11")).toBeTruthy();
});

test("見出しは、オーケストレーターなら「あなた ⇄ オーケストレーター」、そのタスクのエージェントなら「オーケストレーター ⇄ 名前」", () => {
  const header = (task: TaskView, agent: AgentView) =>
    renderWithApi(<ConversationHeader task={task} agent={agent} onCloseTask={() => {}} />);

  header(sampleTeamTask, sampleOrchestrator);
  expect(screen.getByRole("heading", { name: "あなた ⇄ オーケストレーター" })).toBeTruthy();
  cleanup();
  header(sampleTeamTask, sampleTeamAgent);
  expect(screen.getByRole("heading", { name: "オーケストレーター ⇄ br-cluster" })).toBeTruthy();
  cleanup();
  header(sampleTask, sampleAgent);
  expect(screen.getByRole("heading", { name: "あなた ⇄ zitadel-tf" })).toBeTruthy();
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
      <ConversationPane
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

  const command = await screen.findByText("Bash git push origin fix-zitadel-login");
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
  renderWithApi(<ConversationPane agent={sampleAgent} focusRequestId="req_02" />, {
    api: fakeApi({ timeline: async () => [sampleQuestion, ...later] }),
  });

  const radio = await screen.findByRole("radio", { name: "push だけ" });
  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  expect(document.activeElement?.contains(radio)).toBe(true);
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
        <ConversationPane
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
  await screen.findByText("Bash git push origin fix-zitadel-login");

  await user.click(screen.getByRole("button", { name: "ほかの会話へ" }));
  items = [...waiting, ...later];
  const before = scrollTops.length;
  await user.click(screen.getByRole("button", { name: "通知を押す" }));

  await screen.findByText("push してよいですか?");
  await waitFor(() => expect(onFocused).toHaveBeenCalledTimes(1));
  const command = screen.getByText("Bash git push origin fix-zitadel-login");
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

  const command = await screen.findByText("Bash git push origin fix-zitadel-login");
  await waitFor(() => expect(onFocused).toHaveBeenCalledTimes(1));
  expect(document.activeElement).toBe(command.closest('[tabindex="-1"]'));
  expect(scrollTops).toEqual([]);
});

test("focusRequestId が無ければ、いままでどおりいちばん下を見せる", async () => {
  const { scrollIntoView, scrollTops } = stubScroll();
  let items = waiting;
  const { queryClient } = renderWithApi(<ConversationPane agent={sampleAgent} />, {
    api: fakeApi({ timeline: async () => items }),
  });

  await screen.findByText("Bash git push origin fix-zitadel-login");
  await waitFor(() => expect(scrollTops[scrollTops.length - 1]).toBe(1000));
  expect(scrollIntoView).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(document.body);

  const before = scrollTops.length;
  items = [...waiting, ...later];
  await act(() => queryClient.invalidateQueries({ queryKey: ["timeline", sampleAgent.id] }));
  await waitFor(() => expect(scrollTops).toHaveLength(before + 1));
});
