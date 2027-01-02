import { test } from "../app/app";
import { article, button } from "../app/screen";
import { createTask, seeReply, seeText, send } from "./steps";

// 偽の claude に、アプリの道具を呼ばせる文
const call = (tool: string, args: Record<string, string>) => `道具 ${tool} ${JSON.stringify(args)}`;

test("リードがエージェントを作り、エージェントの報告がリードに届く", async ({ app }) => {
  const { screen, home } = app;
  await createTask(screen, home);
  const title = "挨拶を直す";
  const instruction = call("ws_msg", { to: "lead", text: "直し終わりました" });
  await send(screen, call("ws_spawn", { repo: "app", title, branch: "fix-greeting", instruction }));

  await screen.see(button(`${title} のメニュー`));
  // リードの会話に、エージェントの発言として出て、リードの claude にも渡っている
  await seeText(screen, "直し終わりました", article(title));
  await seeReply(screen, "受け取りました: ［app より］直し終わりました");
});
