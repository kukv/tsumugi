import type { Page } from "@playwright/test";
import { existsSync } from "node:fs";
import path from "node:path";
import { replies, send } from "../webkit/steps";
import { expect, test } from "./app";

// 初回の設定から、ワークスペース work にリポ app のタスク greet を作って開くまで。
// OS のダイアログは操作できないので、リポの置き場所は候補(偽の ghq が答える)から、ワークスペースの置き場所は欄に打って決める
async function createTask({ page, home }: { page: Page; home: string }): Promise<void> {
  await expect(page.getByRole("heading", { name: "はじめに" })).toBeVisible();
  await page.getByRole("button", { name: `候補: ${path.join(home, "repos")}` }).click();
  await expect(page.getByRole("list", { name: "リポジトリの置き場所" })).toContainText("1 個");
  const workspaces = page.getByRole("textbox", { name: "ワークスペースの置き場所" });
  await workspaces.fill(path.join(home, "workspaces"));
  await workspaces.press("Enter");
  await page.getByRole("button", { name: "開始" }).click();

  await page.getByRole("button", { name: "ワークスペースを作成" }).click();
  const newWorkspace = page.getByRole("dialog", { name: "新しいワークスペース" });
  await newWorkspace.getByRole("textbox", { name: "名前" }).fill("work");
  await newWorkspace.getByRole("button", { name: "作成" }).click();

  await page.getByRole("button", { name: "新しいタスク" }).click();
  const newTask = page.getByRole("dialog", { name: "work に新しいタスク" });
  await newTask.getByRole("textbox", { name: "タスク名" }).fill("greet");
  await newTask.getByRole("textbox", { name: "リポジトリ" }).fill("app");
  await newTask.getByRole("list", { name: "検索結果" }).getByRole("button").click();
  await newTask.getByRole("button", { name: "作成" }).click();
  await expect(page.getByRole("heading", { name: "greet" })).toBeVisible();
}

test("初回の設定からタスクを作り、送った文に返事が出る", async ({ app }) => {
  const { page, home } = app;
  await createTask(app);
  await send(page, "こんにちは");
  await expect(replies(page)).toContainText("受け取りました: こんにちは");
  expect(existsSync(path.join(home, "workspaces", "work", "tasks", "greet", "app", ".git"))).toBe(true);
});

test("許可の確認に答えると、続きが進む", async ({ app }) => {
  const { page } = app;
  await createTask(app);
  await send(page, "許可をください");
  const conversation = page.getByRole("region", { name: "会話" });
  await expect(conversation.getByText("Bash echo こんにちは")).toBeVisible();
  await expect(replies(page)).toHaveCount(0);
  await conversation.getByRole("button", { name: "許可", exact: true }).click();
  await expect(replies(page)).toContainText("許可されました");
});
