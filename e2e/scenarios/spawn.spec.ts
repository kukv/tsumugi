import { test } from "../app/app";
import { button, region } from "../app/screen";
import { createTask, seeReply, seeText, send } from "./steps";

// 偽の claude に、アプリの道具を呼ばせる文
const call = (tool: string, args: Record<string, string>) => `道具 ${tool} ${new URLSearchParams(args)}`;

test("リードがエージェントを作り、エージェントの報告がリードに届く", async ({ app }) => {
  const { screen, home } = app;
  await createTask(screen, home);
  const title = "挨拶を直す";
  const instruction = call("ws_msg", { to: "lead", text: "直し終わりました" });
  await send(screen, call("ws_spawn", { repo: "app", title, branch: "fix-greeting", instruction }));

  await screen.see(button(`${title} のメニュー`));
  // リードの会話に、エージェントから届いたこととして出て、リードの claude にも渡っている
  // 報告が「道具の結果」の発言より先に届くと、エージェントを作った作業と同じ行にまとまるので、件数は決めない
  await seeText(screen, `メッセージを受信 ${title} 直し終わりました`, region("会話"), button());
  await seeReply(screen, "受け取りました: ［app より］直し終わりました");
});
