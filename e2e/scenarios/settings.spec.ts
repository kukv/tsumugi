import { test } from "../app/app";
import { button, dialog, heading, textbox } from "../app/screen";
import { createTask } from "./steps";

test("確認用の版の設定に、リモート接続の欄が出る", async ({ app }) => {
  const { screen, home } = app;
  await createTask(screen, home);
  await screen.press(button("設定"));
  const settings = dialog("設定");
  await screen.see(settings, heading("リモート接続"));
  await screen.see(settings, textbox("PC の名前"));
});
