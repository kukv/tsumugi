import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "../app/app";
import { article, button, dialog, navigation, region, type Screen } from "../app/screen";
import { createTask, seeReply, seeText, send } from "./steps";

// サイドバーの greet の行のメニュー。行があるかどうかも、これで見る
const rowMenu = button("greet のメニュー");
const archived = button("アーカイブ済み 1");

async function choose(screen: Screen, item: string): Promise<void> {
  await screen.press(rowMenu);
  await screen.press(dialog("greet"), button(item));
}

test("破棄すると、一覧とフォルダから消える", async ({ app }) => {
  const { screen, home } = app;
  const worktree = await createTask(screen, home);
  // 未コミットの変更があるときだけ、破棄になる
  writeFileSync(path.join(worktree, "memo.txt"), "書きかけ");

  await choose(screen, "タスクを削除");
  const confirm = dialog("タスクを削除");
  await seeText(screen, "memo.txt", confirm);
  await screen.press(confirm, button("破棄して削除"));

  await screen.gone(confirm);
  await screen.gone(rowMenu);
  await seeText(screen, "まだありません", navigation());
  // アーカイブに移っただけではない
  await screen.gone(archived);
  await expect.poll(() => existsSync(path.dirname(worktree))).toBe(false);
});

test("アーカイブすると、フォルダは残り、戻せる", async ({ app }) => {
  const { screen, home } = app;
  const memo = path.join(await createTask(screen, home), "memo.txt");
  writeFileSync(memo, "書きかけ");

  await choose(screen, "アーカイブ");
  await screen.see(archived);
  await screen.gone(rowMenu);
  expect(existsSync(memo)).toBe(true);

  await screen.press(archived);
  await screen.press(button("greet を戻す"));
  await screen.see(rowMenu);
  await screen.gone(archived);
  expect(existsSync(memo)).toBe(true);
  // アーカイブ中は断られる送信が、また通る
  await send(screen, "戻したあと");
  await seeReply(screen, "受け取りました: 戻したあと");
});

// 許可の答えを待っているあいだは、claude が動いたまま
test("claude が動いているタスクをアーカイブすると、止まり、戻して続けられる", async ({ app }) => {
  const { screen, home } = app;
  await createTask(screen, home);
  const conversation = region("会話");
  await send(screen, "許可をください");
  await seeText(screen, "実行の許可を求めています", conversation);

  await choose(screen, "アーカイブ");
  await screen.press(dialog("タスクをアーカイブ"), button("アーカイブ"));
  await screen.see(archived);
  await screen.gone(rowMenu);

  await screen.press(archived);
  await screen.press(button("greet を戻す"));
  await screen.see(rowMenu);
  await seeText(screen, "許可をください", article("あなた"));
  // 止めたときに、待っていた確認が無効になっている
  await seeText(screen, "プロセスが停止したため無効になりました", conversation);
  await send(screen, "戻したあと");
  await seeReply(screen, "受け取りました: 戻したあと");
});
