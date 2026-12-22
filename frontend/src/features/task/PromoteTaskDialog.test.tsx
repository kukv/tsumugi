import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { ApiError, type PromoteResult, type PromoteTaskInput, type TaskView, type WorkspaceView } from "../../api/client";
import { NoticeHost } from "../../app/NoticeHost";
import { clearNotice } from "../../app/notice";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { samplePromotedTask, sampleTask, sampleTree } from "../../testing/samples";
import { PromoteTaskDialog } from "./PromoteTaskDialog";

const zitadel = "github.com/kukv/zitadel-tf";
const cluster = "github.com/kukv/br-cluster";
const tsumugi = "github.com/kukv/tsumugi";

type PromoteTask = (input: PromoteTaskInput) => Promise<PromoteResult>;

const promoted: PromoteResult = { task: samplePromotedTask, warning: "" };

// 通知はアプリ全体で 1 つのストアなので、テストごとに消す
afterEach(() => clearNotice());

// シェルと同じく、閉じたら task を null にする。通知はダイアログの外に出る
function Harness(props: { onOpenChange: (open: boolean) => void; onPromoted: (task: TaskView) => void }) {
  const [open, setOpen] = useState(true);
  return (
    <>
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

// sampleTask(ソロ、リポは zitadel-tf)のダイアログを開き、候補を読み終えてから返す
async function openDialog(promoteTask: PromoteTask, workspaces: WorkspaceView[] = sampleTree) {
  const user = userEvent.setup();
  const onPromoted = vi.fn();
  const onOpenChange = vi.fn();
  const tree = vi.fn(async () => workspaces);
  renderWithApi(<Harness onOpenChange={onOpenChange} onPromoted={onPromoted} />, {
    api: fakeApi({ promoteTask, tree }),
  });
  await screen.findByRole("textbox", { name: "ほかのリポを探す" });
  const dialog = screen.getByRole("dialog", { name: "エージェントを追加" });
  return { user, dialog, tree, onPromoted, onOpenChange };
}

// 選んだリポの一覧の、そのリポの行
function selectedRow(dialog: HTMLElement, repo: string) {
  return within(within(dialog).getByRole("list", { name: "選んだリポ" })).getByRole("group", { name: repo });
}

function needBase(repo: string, candidates: string[] = []) {
  return new ApiError("need_base", `${repo} のデフォルトブランチを選んでください`, { repo, candidates });
}

function fetchFailed(repos: string[]) {
  return new ApiError("fetch_failed", "次のリポを取得できませんでした", {
    repos,
    reasons: repos.map(() => "exit status 128"),
  });
}

test("リポを足さずに追加すると、昇格してオーケストレーターの会話を開く", async () => {
  const promoteTask = vi.fn<PromoteTask>(async () => promoted);
  // 候補が今のリポだけのワークスペース。候補のチェックは出さず、選ばなくてよいと案内する
  const { user, dialog, onPromoted, onOpenChange } = await openDialog(promoteTask, [
    { ...sampleTree[0], repos: [zitadel] },
  ]);

  expect(dialog.textContent).toContain(
    "オーケストレーターを付けます。zitadel-tf はそのまま、オーケストレーターの配下に入ります。オーケストレーターを付けたタスクは、ソロに戻せません。",
  );
  expect(within(dialog).queryByRole("checkbox")).toBeNull();
  expect(dialog.textContent).toContain("選ばなければ、今のリポだけでオーケストレーターを付けます。");
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  await waitFor(() => expect(onPromoted).toHaveBeenCalledWith(samplePromotedTask));
  expect(promoteTask).toHaveBeenCalledWith({ taskId: sampleTask.id, repos: [], firstMessage: "" });
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(screen.queryByRole("dialog")).toBeNull();
  // 引き継ぎが届いたなら通知は出さない
  expect(screen.getByRole("status").textContent).toBe("");
});

test("足すリポと最初の指示を送る。今のリポは候補に出ない", async () => {
  const promoteTask = vi.fn<PromoteTask>(async () => promoted);
  const { user, dialog, onPromoted } = await openDialog(promoteTask);

  // 今のリポはワークスペースの候補にあっても、チェックに出ない
  expect(within(dialog).queryByRole("checkbox", { name: zitadel })).toBeNull();

  await user.click(within(dialog).getByRole("checkbox", { name: cluster }));
  const message = within(dialog).getByRole("textbox", { name: "オーケストレーターへの最初の指示" });
  const noteId = message.getAttribute("aria-describedby");
  expect(noteId && document.getElementById(noteId)?.textContent).toBe(
    "空なら、オーケストレーターはこれまでの会話を読んで、指示を待ちます",
  );
  await user.type(message, "  br-cluster のコールバックも揃えて  ");
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  await waitFor(() => expect(onPromoted).toHaveBeenCalledWith(samplePromotedTask));
  expect(promoteTask).toHaveBeenCalledWith({
    taskId: sampleTask.id,
    repos: [{ repo: cluster, base: "" }],
    firstMessage: "br-cluster のコールバックも揃えて",
  });
});

test("今のリポは、ワークスペースの候補に無くても ghq の検索に出ない", async () => {
  // 候補に今のリポが無いワークスペース。候補として隠れるのではなく、今のリポだから検索から外れることを確かめる
  const { user, dialog } = await openDialog(vi.fn<PromoteTask>(), [{ ...sampleTree[0], repos: [cluster] }]);

  const search = within(dialog).getByRole("textbox", { name: "ほかのリポを探す" });
  await user.type(search, "zitadel");
  expect(await within(dialog).findByText("見つかりません")).toBeTruthy();
  // ほかのリポは探せる
  await user.clear(search);
  await user.type(search, "tsumugi");
  expect(await within(dialog).findByRole("checkbox", { name: tsumugi })).toBeTruthy();
});

test("ブランチを聞かれたら選んでから追加できる。選んだブランチは同じリポをまた聞かれても残る", async () => {
  const promoteTask = vi
    .fn<PromoteTask>()
    .mockRejectedValueOnce(needBase(cluster, ["main", "develop"]))
    .mockRejectedValueOnce(needBase(cluster, ["main", "develop"]))
    .mockResolvedValueOnce(promoted);
  const { user, dialog, onPromoted } = await openDialog(promoteTask);

  await user.click(within(dialog).getByRole("checkbox", { name: cluster }));
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  const row = selectedRow(dialog, cluster);
  const bases = await within(row).findByRole("radiogroup", { name: "元にするブランチ" });
  expect(within(row).getByRole("alert").textContent).toBe(`${cluster} のデフォルトブランチを選んでください`);
  // 選ぶまでは追加できない
  expect(within(dialog).getByRole("button", { name: "追加する" })).toHaveProperty("disabled", true);
  await user.click(within(bases).getByRole("radio", { name: "develop" }));
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  expect(promoteTask).toHaveBeenLastCalledWith(expect.objectContaining({ repos: [{ repo: cluster, base: "develop" }] }));
  // もう一度聞かれても、選んだブランチは残り、そのまま追加できる
  await waitFor(() => expect(promoteTask).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "追加する" })).toHaveProperty("disabled", false));
  expect(within(selectedRow(dialog, cluster)).getByRole("radio", { name: "develop" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  await waitFor(() => expect(onPromoted).toHaveBeenCalledWith(samplePromotedTask));
  expect(promoteTask).toHaveBeenLastCalledWith(expect.objectContaining({ repos: [{ repo: cluster, base: "develop" }] }));
});

test("取得できなかったリポを外して追加できる", async () => {
  // 追加し直している間のフォーカスを見るため、2 回目は後で終わらせる
  let finish: (result: PromoteResult) => void = () => {};
  const promoteTask = vi
    .fn<PromoteTask>()
    .mockRejectedValueOnce(fetchFailed([cluster]))
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  const { user, dialog, onPromoted } = await openDialog(promoteTask);

  await user.click(within(dialog).getByRole("checkbox", { name: cluster }));
  await user.type(within(dialog).getByRole("textbox", { name: "ほかのリポを探す" }), "tsumugi");
  await user.click(await within(dialog).findByRole("checkbox", { name: tsumugi }));
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  const alert = await within(dialog).findByRole("alert");
  expect(within(alert).getAllByRole("listitem").map((li) => li.textContent)).toEqual([`${cluster}（exit status 128）`]);
  await user.click(within(alert).getByRole("button", { name: "外して追加する" }));

  // 押したボタンは消えるので、指示の欄にフォーカスを置く
  expect(document.activeElement).toBe(within(dialog).getByRole("textbox", { name: "オーケストレーターへの最初の指示" }));
  expect(promoteTask).toHaveBeenLastCalledWith({
    taskId: sampleTask.id,
    repos: [{ repo: tsumugi, base: "" }],
    firstMessage: "",
  });
  finish(promoted);
  await waitFor(() => expect(onPromoted).toHaveBeenCalledWith(samplePromotedTask));
});

test("足すリポを全部取得できなくても、外して今のリポだけで追加できる", async () => {
  const promoteTask = vi.fn<PromoteTask>().mockRejectedValueOnce(fetchFailed([cluster])).mockResolvedValueOnce(promoted);
  const { user, dialog, onPromoted } = await openDialog(promoteTask);

  await user.click(within(dialog).getByRole("checkbox", { name: cluster }));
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
  const warning = "オーケストレーターは付きましたが、引き継ぎを渡せませんでした。オーケストレーターの会話で、続きを指示してください";
  const promoteTask = vi.fn<PromoteTask>(async () => ({ task: samplePromotedTask, warning }));
  const { user, dialog, onPromoted, onOpenChange } = await openDialog(promoteTask);

  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  await waitFor(() => expect(onPromoted).toHaveBeenCalledWith(samplePromotedTask));
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("status").textContent).toContain(warning);
});

test("追加している間はリポを選び直せない", async () => {
  const promoteTask = vi.fn<PromoteTask>(() => new Promise<never>(() => {}));
  const { user, dialog } = await openDialog(promoteTask);

  await user.click(within(dialog).getByRole("checkbox", { name: cluster }));
  await user.click(within(dialog).getByRole("button", { name: "追加する" }));

  await waitFor(() => expect(within(dialog).getByRole("button", { name: "追加する" })).toHaveProperty("disabled", true));
  expect(within(dialog).getByRole("checkbox", { name: cluster })).toHaveProperty("disabled", true);
  expect(within(dialog).getByRole("button", { name: `${cluster} を外す` })).toHaveProperty("disabled", true);
  expect(within(dialog).getByRole("textbox", { name: "ほかのリポを探す" })).toHaveProperty("disabled", true);
});
