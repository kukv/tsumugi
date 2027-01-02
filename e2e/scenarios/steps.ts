// シナリオが共有する手順
import path from "node:path";
import { expect } from "../app/app";
import {
  article,
  button,
  describe,
  dialog,
  heading,
  list,
  type Part,
  type Screen,
  squeeze,
  textbox,
} from "../app/screen";

// text が、at に当たる要素のどれかに出るまで待つ
export async function seeText(screen: Screen, text: string, ...at: Part[]): Promise<void> {
  const shown = async () => (await screen.read(...at)).some((found) => found.includes(squeeze(text)));
  await expect.poll(shown, { message: `${describe(at)} に「${text}」が出る` }).toBe(true);
}

// 初回の設定から、ワークスペース work にリポ app のタスク greet を作って開くまで。app の worktree のパスを返す。
// OS のフォルダ選びは操作できないので、リポの置き場所は候補(偽の ghq が答える)から、ワークスペースの置き場所は欄に入れて決める
export async function createTask(screen: Screen, home: string): Promise<string> {
  const workspaces = path.join(home, "workspaces");
  await screen.see(heading("はじめに"));
  await screen.press(button(`候補: ${path.join(home, "repos")}`));
  await seeText(screen, "1 個", list("リポジトリの置き場所"));
  await screen.fill(workspaces, textbox("ワークスペースの置き場所"));
  await screen.press(button("開始"));

  await screen.press(button("ワークスペースを作成"));
  const newWorkspace = dialog("新しいワークスペース");
  await screen.fill("work", newWorkspace, textbox("名前"));
  await screen.press(newWorkspace, button("作成"));

  await screen.press(button("新しいタスク"));
  const newTask = dialog("新しいタスク");
  await screen.fill("greet", newTask, textbox("タスク名"));
  await screen.fill("app", newTask, textbox("リポジトリ"));
  await screen.press(newTask, list("検索結果"), button());
  await seeText(screen, "app", newTask, list("選択したリポジトリ"));
  await screen.press(newTask, button("作成"));
  await screen.see(heading("greet"));
  return path.join(workspaces, "work", "tasks", "greet", "app");
}

// 偽の claude に、アプリの道具を呼ばせる文
export const call = (tool: string, args: Record<string, string> = {}) => `道具 ${tool} ?${new URLSearchParams(args)}`;

const composer = textbox("あなたとして リード に送信");

// 会話の入力欄からリードに送り、受け付けられる(欄が空に戻る)まで待つ
export async function send(screen: Screen, text: string): Promise<void> {
  await screen.fill(text, composer);
  await screen.press(button("送信"));
  await expect.poll(() => screen.read(composer), { message: "送ると、欄が空に戻る" }).toEqual([""]);
}

// リードの発言
export const replies = (screen: Screen) => screen.read(article("リード"));

export const seeReply = (screen: Screen, text: string) => seeText(screen, text, article("リード"));
