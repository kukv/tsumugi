import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { ItemView, QuestionView } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleAgent } from "../../testing/samples";
import { QuestionCard } from "./QuestionCard";

const color: QuestionView = {
  text: "好きな色は？",
  header: "色",
  multiSelect: false,
  options: [
    { label: "赤", description: "暖色" },
    { label: "青", description: "寒色" },
  ],
  answer: "",
};

const fruits: QuestionView = {
  text: "好きな果物は？",
  header: "果物",
  multiSelect: true,
  options: [
    { label: "りんご", description: "" },
    { label: "みかん", description: "" },
    { label: "ぶどう", description: "" },
  ],
  answer: "",
};

function question(questions: QuestionView[], permission: ItemView["permission"] = "pending"): ItemView {
  return {
    kind: "question",
    at: "2026-12-20T10:01:10Z",
    role: "",
    text: "",
    from: "",
    to: "",
    outgoing: false,
    failure: "",
    messageId: "",
    rewritable: false,
    via: "",
    attachments: [],
    requestId: "q1",
    toolName: "AskUserQuestion",
    input: "",
    permission,
    tools: [],
    questions,
  };
}

function setup(item: ItemView) {
  const answerQuestion = vi.fn(async () => {});
  const respondPermission = vi.fn(async () => {});
  renderWithApi(<QuestionCard agentId={sampleAgent.id} item={item} />, {
    api: fakeApi({ answerQuestion, respondPermission }),
  });
  return { user: userEvent.setup(), answerQuestion, respondPermission };
}

test("1 つを選んで回答すると、選んだ選択肢を answerQuestion に渡す", async () => {
  const { user, answerQuestion } = setup(question([color]));

  await user.click(screen.getByRole("radio", { name: "青" }));
  await user.click(screen.getByRole("button", { name: "回答" }));

  expect(answerQuestion).toHaveBeenCalledWith(sampleAgent.id, "q1", [
    { question: "好きな色は？", labels: ["青"], other: "" },
  ]);
});

test("複数選べる質問は、選んだ選択肢をすべて渡す", async () => {
  const { user, answerQuestion } = setup(question([fruits]));

  await user.click(screen.getByRole("checkbox", { name: "ぶどう" }));
  await user.click(screen.getByRole("checkbox", { name: "りんご" }));
  await user.click(screen.getByRole("button", { name: "回答" }));

  // 並びは選択肢の順
  expect(answerQuestion).toHaveBeenCalledWith(sampleAgent.id, "q1", [
    { question: "好きな果物は？", labels: ["りんご", "ぶどう"], other: "" },
  ]);
});

test("1 つだけ選ぶ質問で「その他」に書くと、選んだ選択肢の代わりにその文を渡す", async () => {
  const { user, answerQuestion } = setup(question([color]));

  await user.click(screen.getByRole("radio", { name: "赤" }));
  await user.type(screen.getByLabelText("その他"), "緑");
  expect(screen.getByRole("radio", { name: "赤" }).getAttribute("aria-checked")).toBe("false");
  await user.click(screen.getByRole("button", { name: "回答" }));

  expect(answerQuestion).toHaveBeenCalledWith(sampleAgent.id, "q1", [
    { question: "好きな色は？", labels: [], other: "緑" },
  ]);
});

test("複数選べる質問の「その他」は、選んだ選択肢と一緒に渡す", async () => {
  const { user, answerQuestion } = setup(question([fruits]));

  await user.click(screen.getByRole("checkbox", { name: "みかん" }));
  await user.type(screen.getByLabelText("その他"), "なし");
  await user.click(screen.getByRole("button", { name: "回答" }));

  expect(answerQuestion).toHaveBeenCalledWith(sampleAgent.id, "q1", [
    { question: "好きな果物は？", labels: ["みかん"], other: "なし" },
  ]);
});

test("答えないを押すと respondPermission(agentId, requestId, false)", async () => {
  const { user, respondPermission, answerQuestion } = setup(question([color]));

  await user.click(screen.getByRole("button", { name: "スキップ" }));

  expect(respondPermission).toHaveBeenCalledWith(sampleAgent.id, "q1", false);
  expect(answerQuestion).not.toHaveBeenCalled();
});

test("すべての質問に答えるまで回答するは押せない", async () => {
  const { user } = setup(question([color, fruits]));
  const submit = screen.getByRole("button", { name: "回答" }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);

  await user.click(screen.getByRole("radio", { name: "青" }));
  expect(submit.disabled).toBe(true);

  // 空白だけの「その他」は答えにならない
  await user.type(screen.getAllByLabelText("その他")[1], "  ");
  expect(submit.disabled).toBe(true);

  await user.click(screen.getByRole("checkbox", { name: "りんご" }));
  expect(submit.disabled).toBe(false);
});

test("答えた質問は答えを出し、操作は出さない", () => {
  setup(question([{ ...color, answer: "青" }], "allow"));

  expect(screen.getByText("回答しました")).toBeTruthy();
  expect(screen.getByText("好きな色は？")).toBeTruthy();
  expect(screen.getByText("青")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "回答" })).toBeNull();
  expect(screen.queryByRole("radio")).toBeNull();
});

test("答えなかった質問には操作を出さない", () => {
  setup(question([color], "deny"));
  expect(screen.getByText("スキップしました")).toBeTruthy();
  expect(screen.getByRole("listitem").textContent).toBe("好きな色は？");
  expect(screen.queryByRole("button", { name: "回答" })).toBeNull();
});

test("無効になった質問には操作を出さない", () => {
  setup(question([color], "expired"));
  expect(screen.getByText("プロセスが停止したため無効になりました")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "回答" })).toBeNull();
  expect(screen.queryByRole("button", { name: "スキップ" })).toBeNull();
});
