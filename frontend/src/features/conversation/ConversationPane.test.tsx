import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { AgentView, TaskView } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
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
