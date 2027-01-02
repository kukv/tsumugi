import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { expect, test } from "../app/app";
import { button, navigation } from "../app/screen";
import { createRepo, isolatedEnv } from "../temp-home";
import { call, createTask, seeReply, send } from "./steps";

const title = "直し方を決める";
const rowMenu = button(`${title} のメニュー`);

test("リードがエージェントの spec を承認し、閉じ、開き直し、削除できる。リポを足してブランチを切れる", async ({
  app,
}) => {
  const { screen, home } = app;
  const worktree = await createTask(screen, home);
  const instruction = call("ws_spec", { text: "挨拶の直し方" });
  await send(screen, call("ws_spawn", { repo: "app", title, branch: "fix-greeting", instruction }));
  // 承認の依頼が、リードの claude に渡っている
  await seeReply(screen, "挨拶の直し方");
  await send(screen, call("ws_approve", { name: "app" }));
  await seeReply(screen, "道具の結果: app の spec を承認しました");

  // 承認の知らせに答え終わって、報告を返してくるまで待つ。作業中は閉じられない
  await send(screen, call("ws_msg", { to: "app", text: call("ws_msg", { to: "lead", text: "実装しました" }) }));
  await seeReply(screen, "受け取りました: ［app より］実装しました");
  const status = async () => (await screen.read(navigation())).join("").split(title).at(-1);
  await expect.poll(status, { message: "エージェントが待機中になる" }).toContain("待機中");
  await send(screen, call("ws_ls"));
  await seeReply(screen, `道具の結果: app: 表示名「${title}」`);

  await send(screen, call("ws_close", { name: "app" }));
  await seeReply(screen, "app を閉じました");
  await screen.gone(rowMenu);
  await send(screen, call("ws_reopen", { name: "app" }));
  await seeReply(screen, "app を開き直しました");
  await screen.see(rowMenu);
  await send(screen, call("ws_close", { name: "app" }));
  await screen.gone(rowMenu);
  await send(screen, call("ws_delete", { name: "app" }));
  await seeReply(screen, `削除しました: app（${title}）`);
  expect(existsSync(worktree)).toBe(false);

  createRepo(home, "lib");
  await send(screen, call("ws_add", { repo: "lib" }));
  await seeReply(screen, "道具の結果: lib を足しました");
  await send(screen, call("ws_branch", { name: "add-lib", worktree: "lib" }));
  await seeReply(screen, "ブランチ add-lib を切りました");
  const options = { env: isolatedEnv(home), encoding: "utf8", windowsHide: true } as const;
  const lib = path.join(path.dirname(worktree), "lib");
  expect(execFileSync("git", ["-C", lib, "branch", "--show-current"], options).trim()).toBe("add-lib");
});
