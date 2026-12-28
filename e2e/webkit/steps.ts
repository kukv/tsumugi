// spec が共有する手順
import type { Locator, Page } from "@playwright/test";
import path from "node:path";
import type { Result } from "../../backend/src/rpc/schema";
import { type AppFixture, expect } from "./app";

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

// 初回の設定を済ませ、ワークスペース work にリポ app のタスク greet を作って開く。app の worktree のパスを返す。
// 画面での作り方は setup.spec.ts が確かめるので、ここではバックエンドへ直に要求を送り、画面を読み込み直す
export async function openTask({ page, dir, repo, request }: AppFixture): Promise<string> {
  const locations = { repoRoots: [path.dirname(repo)], workspaceRoot: path.join(dir, "workspaces") };
  value(await request("saveLocations", { input: locations }));
  value(await request("createWorkspace", { name: "work" }));
  const input = { workspace: "work", name: "greet", repos: [{ repo, base: "" }], firstMessage: "" };
  const task = value(await request("createTask", { input }));
  await page.reload();
  await expect(page.getByRole("heading", { name: "greet" })).toBeVisible();
  return path.join(task.agents[0].worktree, "app");
}

// 会話の入力欄からリードに送り、受け付けられる(欄が空に戻る)まで待つ
export async function send(page: Page, text: string): Promise<void> {
  const composer = page.getByRole("textbox", { name: "あなたとして リード に送信" });
  await composer.fill(text);
  await page.getByRole("button", { name: "送信" }).click();
  await expect(composer).toHaveValue("");
}

// リードの発言
export function replies(page: Page): Locator {
  return page.getByRole("article", { name: "リード" });
}
