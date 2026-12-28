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
