import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "../app/app";
import { button, region } from "../app/screen";
import { call, createTask, replies, seeReply, seeText, send } from "./steps";

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("ws_launch は初めてのコマンドだけ許可を求め、起動したものを止められる", async ({ app }) => {
  const { screen, home } = app;
  await createTask(screen, home);
  const conversation = region("会話");
  const allow = [conversation, button("許可")];
  // 動き続け、自分の pid を残すだけのアプリ
  const pids = path.join(home, "pids");
  const script = path.join(home, "app.cjs");
  writeFileSync(
    script,
    `require("node:fs").appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n"); setInterval(() => {}, 1000);`,
  );
  const started = () => readFileSync(pids, "utf8").trim().split("\n").map(Number);
  const launch = call("ws_launch", { command: `"${process.execPath}" "${script}"`, worktree: "app" });

  await send(screen, launch);
  await seeText(screen, "サンドボックスの外でアプリを起動する許可を求めています", conversation);
  expect(await replies(screen)).toHaveLength(0);
  await screen.press(...allow);
  await seeReply(screen, "道具の結果: 1: 動作中");

  // 同じコマンドは、確かめずに起動し直す
  await send(screen, launch);
  await seeReply(screen, "道具の結果: 2: 動作中");
  const [first, second] = started();
  expect(isAlive(first)).toBe(false);
  expect(isAlive(second)).toBe(true);
  await send(screen, call("ws_launches"));
  await expect.poll(async () => (await replies(screen)).length, { message: "一覧の返事が出る" }).toBe(3);
  expect((await replies(screen))[2]).toContain("道具の結果:2:動作中");

  await send(screen, call("ws_launch_stop", { id: "2" }));
  await seeReply(screen, "道具の結果: 2: 終了");
  expect(isAlive(second)).toBe(false);
});
