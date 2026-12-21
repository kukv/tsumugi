import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleAgent, sampleQuestion, sampleTask } from "../../testing/samples";
import { ConversationPane } from "./ConversationPane";

test("⌘Enter で送信し、入力欄が空になる", async () => {
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<ConversationPane task={sampleTask} agent={sampleAgent} onCloseTask={() => {}} />, {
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
  renderWithApi(<ConversationPane task={sampleTask} agent={sampleAgent} onCloseTask={() => {}} />, {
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
  renderWithApi(<ConversationPane task={sampleTask} agent={sampleAgent} onCloseTask={() => {}} />, {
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
  renderWithApi(<ConversationPane task={sampleTask} agent={agent} onCloseTask={() => {}} />, {
    api: fakeApi({ returnFromTerminal }),
  });

  const box = screen.getByRole("textbox", { name: "あなたとして zitadel-tf に送る" }) as HTMLTextAreaElement;
  expect(box.disabled).toBe(true);
  expect(screen.getByText("ターミナルで操作中")).toBeTruthy();
  expect(screen.getByText("ターミナルの claude を終了してから戻してください。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "ターミナルで開く" })).toBeNull();

  await user.click(screen.getByRole("button", { name: "アプリに戻す" }));

  expect(returnFromTerminal).toHaveBeenCalledWith(agent.id);
});
