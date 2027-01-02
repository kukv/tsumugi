import { expect, test } from "../app/app";
import { article } from "../app/screen";
import { createTask, replies, seeReply, seeText, send } from "./steps";

test("起動し直しても、会話が残る", async ({ app }) => {
  const { screen, home } = app;
  await createTask(screen, home);
  await send(screen, "起動し直す前");
  await seeReply(screen, "受け取りました: 起動し直す前");

  await app.restart();

  await seeText(screen, "起動し直す前", article("あなた"));
  await seeReply(screen, "受け取りました: 起動し直す前");
  await send(screen, "起動し直したあと");
  await seeReply(screen, "受け取りました: 起動し直したあと");
  expect(await replies(screen)).toHaveLength(2);
});

test("返事の途中で強制終了して開き直しても、会話が残り、続きを送れる", async ({ app }) => {
  const { screen, home } = app;
  await createTask(screen, home);
  await send(screen, "落とす前");
  await seeReply(screen, "受け取りました: 落とす前");
  // 合図を送らないので、返事を待ったまま
  await send(screen, "合図を待って");
  await seeText(screen, "合図を待って", article("あなた"));

  await app.crash();
  await app.start();

  await seeText(screen, "落とす前", article("あなた"));
  await seeReply(screen, "受け取りました: 落とす前");
  await seeText(screen, "合図を待って", article("あなた"));
  // 同じセッションの続きから動いている
  await send(screen, "前の発言は");
  await seeReply(screen, "前の発言: 合図を待って");
});
