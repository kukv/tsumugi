import { test } from "../app/app";
import { region } from "../app/screen";
import { createTask, seeReply, seeText, send } from "./steps";

test("会話の途中で claude が落ちると、エラーが出て、次の送信で続きから動く", async ({ app }) => {
  const { screen, home } = app;
  await createTask(screen, home);
  await send(screen, "こんにちは");
  await seeReply(screen, "受け取りました: こんにちは");

  await send(screen, "落ちて");
  await seeReply(screen, "途中まで");
  await seeText(screen, "claude が終了しました（コード 3）: 偽の claude が落ちました", region("会話"));

  // 起動し直した claude が、同じセッションの続きから動いている
  await send(screen, "前の発言は");
  await seeReply(screen, "前の発言: 落ちて");
});
