import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "../app/app";
import { article } from "../app/screen";
import { createTask, replies, seeReply, seeText, send } from "./steps";

test("初回の設定からタスクを作り、送った文に返事が出る", async ({ app }) => {
  const { screen, home } = app;
  const worktree = await createTask(screen, home);
  await send(screen, "こんにちは");
  await seeReply(screen, "受け取りました: こんにちは");
  expect(existsSync(path.join(worktree, ".git"))).toBe(true);
  expect(readFileSync(path.join(app.places.data, "state.json"), "utf8")).toContain("greet");
  expect(readFileSync(path.join(app.places.log, "tsumugi.log"), "utf8")).toContain("起動しました");

  // 画面は、送った直後に自分で時系列を取り直す。それが済んでから返事をさせ、
  // バックエンドからのメッセージだけで、あとから来た返事が出ることを確かめる
  await send(screen, "合図を待って");
  await seeText(screen, "合図を待って", article("あなた"));
  expect(await replies(screen)).toHaveLength(1);
  writeFileSync(path.join(home, "signal"), "");
  await seeReply(screen, "受け取りました: 合図を待って");
});
