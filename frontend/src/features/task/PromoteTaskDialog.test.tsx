import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import {
  type Api,
  ApiError,
  type PromoteResult,
  type PromoteTaskInput,
  type RepoOptionView,
  type TaskView,
} from "../../api/client";
import { clearNotice } from "../../app/notice";
import { NoticeHost } from "../../app/NoticeHost";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { samplePromotedTask, sampleRepos, sampleTask, sampleTree } from "../../testing/samples";
import { useTree } from "../workspace/useTree";
import { PromoteTaskDialog } from "./PromoteTaskDialog";

// 選ぶときは見出し(label)で探し、送るときは本体の絶対パス(path)を渡す
const [cluster, , tsumugi] = sampleRepos;

type PromoteTask = (input: PromoteTaskInput) => Promise<PromoteResult>;

const promoted: PromoteResult = { task: samplePromotedTask, warning: "" };

// 通知はアプリ全体で 1 つのストアなので、テストごとに消す
afterEach(() => clearNotice());

// シェルと同じくツリーを読んでいる状態にする(追加した後の取り直しを確かめるため)
function TreeReader() {
  useTree();
  return null;
}

// シェルと同じく、閉じたら task を null にする。通知はダイアログの外に出る
function Harness(props: { onOpenChange: (open: boolean) => void; onPromoted: (task: TaskView) => void }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <TreeReader />
      <PromoteTaskDialog
        task={open ? sampleTask : null}
        onOpenChange={(next) => {
          props.onOpenChange(next);
          if (!next) setOpen(false);
        }}
        onPromoted={props.onPromoted}
      />
      <NoticeHost />
    </>
  );
}

// sampleTask(ソロ、リポジトリは warden-tf)のダイアログを開く
async function openDialog(promoteTask: PromoteTask, overrides: Partial<Api> = {}) {
  const user = userEvent.setup();
  const onPromoted = vi.fn();
  const onOpenChange = vi.fn();
  const tree = vi.fn(async () => sampleTree);
  renderWithApi(<Harness onOpenChange={onOpenChange} onPromoted={onPromoted} />, {
    api: fakeApi({ promoteTask, tree, ...overrides }),
  });
  const dialog = screen.getByRole("dialog", { name: "エージェントを追加" });
  return { user, dialog, tree, onPromoted, onOpenChange };
}

// 探して選ぶ(選んでいれば外す)
async function pick(user: UserEvent, dialog: HTMLElement, repo: RepoOptionView) {
  await user.type(search(dialog), repo.name);
  await user.click(await within(dialog).findByRole("button", { name: repo.label }));
}

const search = (dialog: HTMLElement) =>
  within(dialog).getByRole("textbox", { name: "足すリポジトリ（任意）" }) as HTMLInputElement;

// 選んだリポジトリの一覧の、そのリポの行
function selectedRow(dialog: HTMLElement, repo: RepoOptionView) {
  return within(within(dialog).getByRole("list", { name: "選んだリポジトリ" })).getByRole("group", {
    name: repo.label,
  });
}

function needBase(repo: RepoOptionView, candidates: string[] = []) {
  return new ApiError("need_base", `${repo.label} のデフォルトブランチを選んでください`, {
    repo: repo.label,
    repoPath: repo.path,
    candidates,
  });
}

function fetchFailed(repos: RepoOptionView[]) {
  return new ApiError("fetch_failed", "次のリポジトリを取得できませんでした", {
    repos: repos.map((r) => r.path),
    reasons: repos.map(() => "exit status 128"),
  });
}

test("リポジトリを足さずに追加でき、オーケストレーターの会話を開く", async () => {
  const promoteTask = vi.fn<PromoteTask>(async () => promoted);
  const { user, dialog, onPromoted, onOpenChange } = await openDialog(promoteTask);

  expect(dialog.textContent).toContain(
    "オーケストレーターを付けます。warden-tf はそのまま、オーケストレーターの配下に入ります。オーケストレーターを付けたタスクは、ソロに戻せません。",
  );
  expect(dialog.textContent).toContain("選ばなければ、今のリポジトリだけでオーケストレーターを付けます。");
  // 欄は探す欄だけ。最初の指示は聞かない
  expect(within(dialog).getAllByRole("textbox")).toHaveLength(1);
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  await waitFor(() => expect(onPromoted).toHaveBeenCalledWith(samplePromotedTask));
  expect(promoteTask).toHaveBeenCalledWith({ taskId: sampleTask.id, repos: [], firstMessage: "" });
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(screen.queryByRole("dialog")).toBeNull();
  // 引き継ぎが届いたなら通知は出さない
  expect(screen.getByRole("status").textContent).toBe("");
});

test("足すリポジトリを送る。今のリポジトリは検索に出ない", async () => {
  const promoteTask = vi.fn<PromoteTask>(async () => promoted);
  const { user, dialog, onPromoted } = await openDialog(promoteTask);

  await user.type(search(dialog), "warden");
  await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("見つかりません"));
  await user.clear(search(dialog));
  await pick(user, dialog, cluster);
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  await waitFor(() => expect(onPromoted).toHaveBeenCalledWith(samplePromotedTask));
  expect(promoteTask).toHaveBeenCalledWith({
    taskId: sampleTask.id,
    repos: [{ repo: cluster.path, base: "" }],
    firstMessage: "",
  });
});

test("今のリポジトリは、大文字と小文字だけが違うパスで見つかっても検索に出ない", async () => {
  const promoteTask = vi.fn<PromoteTask>(async () => promoted);
  const repos = async () => sampleRepos.map((r) => (r.name === "warden-tf" ? { ...r, path: r.path.toUpperCase() } : r));
  const { user, dialog } = await openDialog(promoteTask, { repos });

  await user.type(search(dialog), "warden");
  await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("見つかりません"));
});

test("ブランチを聞かれたら選んでから追加できる。選んだブランチは同じリポをまた聞かれても残る", async () => {
  const promoteTask = vi
    .fn<PromoteTask>()
    .mockRejectedValueOnce(needBase(cluster, ["main", "develop"]))
    .mockRejectedValueOnce(needBase(cluster, ["main", "develop"]))
    .mockResolvedValueOnce(promoted);
  const { user, dialog, onPromoted } = await openDialog(promoteTask);

  await pick(user, dialog, cluster);
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  const row = selectedRow(dialog, cluster);
  const bases = await within(row).findByRole("radiogroup", { name: "元にするブランチ" });
  expect(within(row).getByRole("alert").textContent).toBe(`${cluster.label} のデフォルトブランチを選んでください`);
  // 選ぶまでは追加できない
  expect(within(dialog).getByRole("button", { name: "追加する" })).toHaveProperty("disabled", true);
  await user.click(within(bases).getByRole("radio", { name: "develop" }));
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  expect(promoteTask).toHaveBeenLastCalledWith(
    expect.objectContaining({ repos: [{ repo: cluster.path, base: "develop" }] }),
  );
  // もう一度聞かれても、選んだブランチは残り、そのまま追加できる
  await waitFor(() => expect(promoteTask).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(within(dialog).getByRole("button", { name: "追加する" })).toHaveProperty("disabled", false),
  );
  expect(
    within(selectedRow(dialog, cluster)).getByRole("radio", { name: "develop" }).getAttribute("aria-checked"),
  ).toBe("true");
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  await waitFor(() => expect(onPromoted).toHaveBeenCalledWith(samplePromotedTask));
  expect(promoteTask).toHaveBeenLastCalledWith(
    expect.objectContaining({ repos: [{ repo: cluster.path, base: "develop" }] }),
  );
});

test("取得できなかったリポを外して追加できる", async () => {
  // 追加し直している間のフォーカスを見るため、2 回目は後で終わらせる
  let finish: (result: PromoteResult) => void = () => {};
  const promoteTask = vi
    .fn<PromoteTask>()
    .mockRejectedValueOnce(fetchFailed([cluster]))
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  const { user, dialog, onPromoted } = await openDialog(promoteTask);

  await pick(user, dialog, cluster);
  await pick(user, dialog, tsumugi);
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  const alert = await within(dialog).findByRole("alert");
  expect(
    within(alert)
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual([`${cluster.label}（exit status 128）`]);
  await user.click(within(alert).getByRole("button", { name: "外して追加する" }));

  // 押したボタンは消えるので、探す欄にフォーカスを置く
  expect(document.activeElement).toBe(search(dialog));
  expect(promoteTask).toHaveBeenLastCalledWith({
    taskId: sampleTask.id,
    repos: [{ repo: tsumugi.path, base: "" }],
    firstMessage: "",
  });
  finish(promoted);
  await waitFor(() => expect(onPromoted).toHaveBeenCalledWith(samplePromotedTask));
});

test("足すリポを全部取得できなくても、外して今のリポだけで追加できる", async () => {
  const promoteTask = vi
    .fn<PromoteTask>()
    .mockRejectedValueOnce(fetchFailed([cluster]))
    .mockResolvedValueOnce(promoted);
  const { user, dialog, onPromoted } = await openDialog(promoteTask);

  await pick(user, dialog, cluster);
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));
  const alert = await within(dialog).findByRole("alert");
  await user.click(within(alert).getByRole("button", { name: "外して追加する" }));

  await waitFor(() => expect(onPromoted).toHaveBeenCalledWith(samplePromotedTask));
  expect(promoteTask).toHaveBeenLastCalledWith({ taskId: sampleTask.id, repos: [], firstMessage: "" });
});

test("失敗してもツリーを取り直し、理由を出す", async () => {
  const promoteTask = vi
    .fn<PromoteTask>()
    .mockRejectedValue(new ApiError("conflict", "このタスクにはもうオーケストレーターがいます"));
  const { user, dialog, tree, onPromoted, onOpenChange } = await openDialog(promoteTask);

  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  expect((await within(dialog).findByRole("alert")).textContent).toBe("このタスクにはもうオーケストレーターがいます");
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(2));
  // 閉じない
  expect(screen.getByRole("dialog", { name: "エージェントを追加" })).toBeTruthy();
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(onPromoted).not.toHaveBeenCalled();
});

test("引き継ぎを渡せなかったら通知を出す", async () => {
  const warning =
    "オーケストレーターは付きましたが、引き継ぎを渡せませんでした。オーケストレーターの会話で、続きを指示してください";
  const promoteTask = vi.fn<PromoteTask>(async () => ({ task: samplePromotedTask, warning }));
  const { user, dialog, onPromoted, onOpenChange } = await openDialog(promoteTask);

  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  await waitFor(() => expect(onPromoted).toHaveBeenCalledWith(samplePromotedTask));
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("status").textContent).toContain(warning);
});

test("追加している間はリポジトリを選び直せない", async () => {
  const promoteTask = vi.fn<PromoteTask>(() => new Promise<never>(() => {}));
  const { user, dialog } = await openDialog(promoteTask);

  await pick(user, dialog, cluster);
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  await waitFor(() =>
    expect(within(dialog).getByRole("button", { name: "追加する" })).toHaveProperty("disabled", true),
  );
  expect(within(dialog).getByRole("button", { name: `${cluster.label} を外す` })).toHaveProperty("disabled", true);
  expect(search(dialog).readOnly).toBe(true);
});
