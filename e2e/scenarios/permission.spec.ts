import { expect, test } from "../app/app";
import { button, region } from "../app/screen";
import { createTask, replies, seeReply, seeText, send } from "./steps";

test("許可の確認に答えると、続きが進む", async ({ app }) => {
  const { screen, home } = app;
  await createTask(screen, home);
  const conversation = region("会話");
  const allow = [conversation, button("許可")];
  const deny = [conversation, button("拒否")];

  await send(screen, "許可をください");
  await seeText(screen, "実行の許可を求めています", conversation);
  await seeText(screen, "Bash echo こんにちは", conversation);
  // 答えるまでは進まない
  expect(await replies(screen)).toHaveLength(0);
  await screen.press(...allow);
  await seeReply(screen, "許可されました");
  await seeText(screen, "許可しました", conversation);
  await screen.gone(...allow);

  await send(screen, "許可をください");
  await screen.press(...deny);
  await seeReply(screen, "拒否されました");
  await seeText(screen, "拒否しました", conversation);
  await screen.gone(...deny);
  expect(await replies(screen)).toHaveLength(2);
});
