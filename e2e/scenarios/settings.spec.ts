import { test } from "../app/app";
import { button, dialog, heading, list } from "../app/screen";
import { createTask, seeText } from "./steps";

test("配る版の設定に、リモート接続の欄が出ない", async ({ app }) => {
  const { screen, home } = app;
  await createTask(screen, home);
  await screen.press(button("設定"));
  const settings = dialog("設定");
  // 欄は読み終えるまで出ない。リポの数は設定を読んだあとに数えるので、出たころには欄を出すかも決まっている
  await seeText(screen, "1 個", settings, list("リポジトリの置き場所"));
  await screen.gone(settings, heading("リモート接続"));
});
