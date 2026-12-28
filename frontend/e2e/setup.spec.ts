import { existsSync } from "node:fs";
import path from "node:path";
import { expect, test } from "./fixture";

test("初回の設定からタスクを作り、送った文に返事が出る", async ({ app }) => {
  const { page, dir, request } = app;

  // 置き場所を決める。フォルダは OS のダイアログの代わりに、fixture が渡した順に返る
  await expect(page.getByRole("heading", { name: "はじめに" })).toBeVisible();
  await page.getByRole("button", { name: "置き場所を追加" }).click();
  await expect(page.getByRole("list", { name: "リポジトリの置き場所" })).toContainText("1 個");
  await page.getByRole("button", { name: "ワークスペースの置き場所を選択" }).click();
  await expect(page.getByRole("textbox", { name: "ワークスペースの置き場所" })).toHaveValue(
    path.join(dir, "workspaces"),
  );
  await page.getByRole("button", { name: "開始" }).click();

  await page.getByRole("button", { name: "ワークスペースを作成" }).click();
  const newWorkspace = page.getByRole("dialog", { name: "新しいワークスペース" });
  await newWorkspace.getByRole("textbox", { name: "名前" }).fill("work");
  await newWorkspace.getByRole("button", { name: "作成" }).click();
  await expect(page.getByText("work で何を進めますか?")).toBeVisible();

  await page.getByRole("button", { name: "新しいタスク" }).click();
  const newTask = page.getByRole("dialog", { name: "work に新しいタスク" });
  await newTask.getByRole("textbox", { name: "タスク名" }).fill("greet");
  await newTask.getByRole("textbox", { name: "リポジトリ" }).fill("app");
  await newTask.getByRole("list", { name: "検索結果" }).getByRole("button").click();
  await expect(newTask.getByRole("list", { name: "選択したリポジトリ" })).toContainText("app");
  await newTask.getByRole("button", { name: "作成" }).click();

  const composer = page.getByRole("textbox", { name: "あなたとして リード に送信" });
  await composer.fill("こんにちは");
  await page.getByRole("button", { name: "送信" }).click();
  await expect(page.getByRole("article", { name: "リード" })).toContainText("受け取りました: こんにちは");
  await expect(composer).toHaveValue("");

  // 画面から送ると、その成功で時系列を取り直すので、子からのメッセージが届かなくても返事が出ることがある。
  // メッセージが届いて取り直すことは、ここだけ画面を通さずに送って確かめる
  const tree = await request("tree", undefined);
  if (!tree.ok) throw new Error(tree.error.message);
  const agentId = tree.value[0].tasks[0].agents[0].id;
  expect(await request("send", { agentId, text: "画面の外から", attachments: [] })).toEqual({ ok: true });
  await expect(
    page.getByRole("article", { name: "リード" }).filter({ hasText: "受け取りました: 画面の外から" }),
  ).toBeVisible();

  expect(existsSync(path.join(dir, "workspaces", "work", "tasks", "greet", "app", ".git"))).toBe(true);
});
