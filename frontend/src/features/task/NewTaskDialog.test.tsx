import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ApiError, type CreateTaskInput, type TaskView } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleOrchestratedTask, sampleTask, sampleTree } from "../../testing/samples";
import { NewTaskDialog } from "./NewTaskDialog";

const zitadel = "github.com/kukv/zitadel-tf";
const cluster = "github.com/kukv/br-cluster";

type CreateTask = (input: CreateTaskInput) => Promise<TaskView>;

// ワークスペースの一覧を読み終えてからタスク名を入れ、ダイアログを返す
async function openDialog(createTask: CreateTask) {
  const user = userEvent.setup();
  const onCreated = vi.fn();
  const tree = vi.fn(async () => sampleTree);
  renderWithApi(<NewTaskDialog open onOpenChange={() => {}} onCreated={onCreated} />, {
    api: fakeApi({ createTask, tree }),
  });
  const name = await screen.findByRole("textbox", { name: "タスク名" });
  await user.type(name, "fix-zitadel-login");
  const dialog = screen.getByRole("dialog", { name: "新しいタスク" });
  return { user, dialog, tree, onCreated };
}

// 選んだリポの一覧の、そのリポの行
function selectedRow(dialog: HTMLElement, repo: string) {
  return within(within(dialog).getByRole("list", { name: "選んだリポ" })).getByRole("group", { name: repo });
}

// 欄の説明(aria-describedby の先)の文
function description(el: HTMLElement) {
  const id = el.getAttribute("aria-describedby");
  return id ? (document.getElementById(id)?.textContent ?? "") : "";
}

function needBase(repo: string, candidates: string[] = []) {
  return new ApiError("need_base", `${repo} のデフォルトブランチを選んでください`, { repo, candidates });
}

test("need_base のエラーでデフォルトブランチを選び直して作れる", async () => {
  const createTask = vi
    .fn<CreateTask>()
    .mockRejectedValueOnce(needBase(zitadel, ["main", "develop"]))
    .mockResolvedValueOnce(sampleTask);
  const { user, dialog, tree, onCreated } = await openDialog(createTask);

  await user.click(within(dialog).getByRole("checkbox", { name: zitadel }));
  // 1 つならソロ。オーケストレーターの案内は出さない
  const message = within(dialog).getByRole("textbox", { name: "最初の指示" });
  expect(description(message)).not.toContain("オーケストレーター");
  await user.type(message, "redirect_uris を直して");
  await user.click(within(dialog).getByRole("button", { name: "作る" }));

  expect(createTask).toHaveBeenLastCalledWith({
    workspace: "home-lab",
    name: "fix-zitadel-login",
    repos: [{ repo: zitadel, base: "" }],
    firstMessage: "redirect_uris を直して",
  });
  const row = selectedRow(dialog, zitadel);
  const bases = await within(row).findByRole("radiogroup", { name: "元にするブランチ" });
  // 失敗しても、作られたかもしれないのでツリーを取り直す
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(2));
  expect(within(row).getByRole("alert").textContent).toBe(`${zitadel} のデフォルトブランチを選んでください`);
  // 選ぶまでは作れない
  expect(within(dialog).getByRole("button", { name: "作る" })).toHaveProperty("disabled", true);

  await user.click(within(bases).getByRole("radio", { name: "develop" }));
  await user.click(within(dialog).getByRole("button", { name: "作る" }));

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(sampleTask));
  expect(createTask).toHaveBeenLastCalledWith({
    workspace: "home-lab",
    name: "fix-zitadel-login",
    repos: [{ repo: zitadel, base: "develop" }],
    firstMessage: "redirect_uris を直して",
  });
});

test("リポを 2 つ選ぶと、オーケストレーター向けの指示として作る", async () => {
  const createTask = vi.fn<CreateTask>(async () => sampleOrchestratedTask);
  const { user, dialog, onCreated } = await openDialog(createTask);

  await user.click(within(dialog).getByRole("checkbox", { name: zitadel }));
  await user.click(within(dialog).getByRole("checkbox", { name: cluster }));
  expect(within(dialog).queryByRole("textbox", { name: "最初の指示" })).toBeNull();
  const message = within(dialog).getByRole("textbox", { name: "オーケストレーターへの最初の指示" });
  // 案内は指示の欄の説明として読ませる
  expect(description(message)).toContain("オーケストレーターが起動し、リポごとのエージェントに作業を分けます");
  await user.type(message, "ログインを直して");
  await user.click(within(dialog).getByRole("button", { name: "作る" }));

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(sampleOrchestratedTask));
  // 選んだ順に送る
  expect(createTask).toHaveBeenCalledWith({
    workspace: "home-lab",
    name: "fix-zitadel-login",
    repos: [
      { repo: zitadel, base: "" },
      { repo: cluster, base: "" },
    ],
    firstMessage: "ログインを直して",
  });
});

test("取得できなかったリポを外して作り直す", async () => {
  const createTask = vi
    .fn<CreateTask>()
    .mockRejectedValueOnce(
      new ApiError("fetch_failed", `次のリポを取得できませんでした: ${cluster}（exit status 128）`, {
        repos: [cluster],
        reasons: ["exit status 128"],
      }),
    )
    .mockResolvedValueOnce(sampleTask);
  const { user, dialog, onCreated } = await openDialog(createTask);

  await user.click(within(dialog).getByRole("checkbox", { name: zitadel }));
  await user.click(within(dialog).getByRole("checkbox", { name: cluster }));
  await user.click(within(dialog).getByRole("button", { name: "作る" }));

  const alert = await within(dialog).findByRole("alert");
  expect(within(alert).getAllByRole("listitem").map((li) => li.textContent)).toEqual([`${cluster}（exit status 128）`]);
  await user.click(within(alert).getByRole("button", { name: "外して作る" }));

  // 押したボタンは消えるので、作り直しを待つ間は指示の欄にフォーカスを置く(「作る」は作っている間は押せず、フォーカスを持てない)
  expect(document.activeElement).toBe(within(dialog).getByRole("textbox", { name: "最初の指示" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(sampleTask));
  expect(createTask).toHaveBeenCalledTimes(2);
  expect(createTask).toHaveBeenLastCalledWith({
    workspace: "home-lab",
    name: "fix-zitadel-login",
    repos: [{ repo: zitadel, base: "" }],
    firstMessage: "",
  });
  expect(within(dialog).getByRole("checkbox", { name: cluster })).toHaveProperty("checked", false);
});

test("全部のリポを取得できなかったときは、外して作るを出さない", async () => {
  const createTask = vi
    .fn<CreateTask>()
    .mockRejectedValue(
      new ApiError("fetch_failed", "次のリポを取得できませんでした", {
        repos: [zitadel, cluster],
        reasons: ["exit status 128", "fatal: a, b"],
      }),
    );
  const { user, dialog } = await openDialog(createTask);

  await user.click(within(dialog).getByRole("checkbox", { name: zitadel }));
  await user.click(within(dialog).getByRole("checkbox", { name: cluster }));
  await user.click(within(dialog).getByRole("button", { name: "作る" }));

  const alert = await within(dialog).findByRole("alert");
  expect(alert.textContent).toContain("取得できなかったリポがあります");
  // リポごとに 1 行。理由は reasons から(文を読み解かない)
  expect(within(alert).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    `${zitadel}（exit status 128）`,
    `${cluster}（fatal: a, b）`,
  ]);
  expect(within(alert).queryByRole("button")).toBeNull();
});

test("デフォルトブランチが分からないリポだけにブランチの選択を出す", async () => {
  const createTask = vi
    .fn<CreateTask>()
    .mockRejectedValueOnce(needBase(cluster, ["main", "develop"]))
    // 次の呼び出しで、もう 1 つのリポも分からなかった。候補が無いので書いてもらう
    .mockRejectedValueOnce(needBase(zitadel))
    .mockResolvedValueOnce(sampleOrchestratedTask);
  const { user, dialog, onCreated } = await openDialog(createTask);

  await user.click(within(dialog).getByRole("checkbox", { name: zitadel }));
  await user.click(within(dialog).getByRole("checkbox", { name: cluster }));
  await user.click(within(dialog).getByRole("button", { name: "作る" }));

  const clusterRow = selectedRow(dialog, cluster);
  const bases = await within(clusterRow).findByRole("radiogroup", { name: "元にするブランチ" });
  expect(within(selectedRow(dialog, zitadel)).queryByRole("radiogroup")).toBeNull();
  await user.click(within(bases).getByRole("radio", { name: "develop" }));
  await user.click(within(dialog).getByRole("button", { name: "作る" }));

  expect(createTask).toHaveBeenLastCalledWith(
    expect.objectContaining({
      repos: [
        { repo: zitadel, base: "" },
        { repo: cluster, base: "develop" },
      ],
    }),
  );
  // 前に選んだブランチは残し、次に聞かれたリポには書く欄を出す
  const zitadelBase = await within(selectedRow(dialog, zitadel)).findByRole("textbox", { name: "元にするブランチ" });
  expect(within(clusterRow).getByRole("radio", { name: "develop" }).getAttribute("aria-checked")).toBe("true");
  await user.type(zitadelBase, "trunk");
  await user.click(within(dialog).getByRole("button", { name: "作る" }));

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(sampleOrchestratedTask));
  expect(createTask).toHaveBeenLastCalledWith(
    expect.objectContaining({
      repos: [
        { repo: zitadel, base: "trunk" },
        { repo: cluster, base: "develop" },
      ],
    }),
  );
});

test("探したリポを選んだ一覧に足し、一覧から外せる", async () => {
  const createTask = vi.fn<CreateTask>(async () => sampleTask);
  const { user, dialog } = await openDialog(createTask);

  await user.click(within(dialog).getByRole("checkbox", { name: zitadel }));
  const search = within(dialog).getByRole("textbox", { name: "ほかのリポを探す" });
  await user.type(search, "tsumugi");
  const found = await within(dialog).findByRole("group", { name: "見つかったリポ" });
  await user.click(within(found).getByRole("checkbox", { name: "github.com/kukv/tsumugi" }));
  // 探す文字を消しても、選んだ一覧には残る
  await user.clear(search);
  expect(selectedRow(dialog, "github.com/kukv/tsumugi")).toBeTruthy();

  await user.click(within(dialog).getByRole("button", { name: `${zitadel} を外す` }));
  expect(within(dialog).getByRole("checkbox", { name: zitadel })).toHaveProperty("checked", false);
  await user.click(within(dialog).getByRole("button", { name: "作る" }));

  expect(createTask).toHaveBeenCalledWith(
    expect.objectContaining({ repos: [{ repo: "github.com/kukv/tsumugi", base: "" }] }),
  );
});

test("リポを選び直すと、前の失敗と外したリポのブランチを消す", async () => {
  const createTask = vi.fn<CreateTask>().mockRejectedValueOnce(needBase(cluster, ["main"]));
  const { user, dialog } = await openDialog(createTask);

  await user.click(within(dialog).getByRole("checkbox", { name: zitadel }));
  await user.click(within(dialog).getByRole("checkbox", { name: cluster }));
  await user.click(within(dialog).getByRole("button", { name: "作る" }));
  await within(selectedRow(dialog, cluster)).findByRole("radiogroup", { name: "元にするブランチ" });

  await user.click(within(dialog).getByRole("checkbox", { name: cluster }));
  expect(within(dialog).queryByRole("alert")).toBeNull();
  await user.click(within(dialog).getByRole("checkbox", { name: cluster }));
  // 外して足し直したリポは、ブランチを聞かれる前に戻る
  expect(within(selectedRow(dialog, cluster)).queryByRole("radiogroup")).toBeNull();
  expect(within(dialog).getByRole("button", { name: "作る" })).toHaveProperty("disabled", false);
});

test("作っている間はリポとワークスペースを選び直せない", async () => {
  const createTask = vi.fn<CreateTask>(() => new Promise<never>(() => {}));
  const { user, dialog } = await openDialog(createTask);

  await user.click(within(dialog).getByRole("checkbox", { name: zitadel }));
  await user.click(within(dialog).getByRole("button", { name: "作る" }));

  await waitFor(() => expect(within(dialog).getByRole("button", { name: "作る" })).toHaveProperty("disabled", true));
  expect(within(dialog).getByRole("checkbox", { name: cluster })).toHaveProperty("disabled", true);
  expect(within(dialog).getByRole("button", { name: `${zitadel} を外す` })).toHaveProperty("disabled", true);
  expect(within(dialog).getByRole("radio", { name: "task-mgmt" })).toHaveProperty("disabled", true);
  expect(within(dialog).getByRole("textbox", { name: "ほかのリポを探す" })).toHaveProperty("disabled", true);
});

test("ワークスペースを変えると、選んだリポと前の失敗とブランチを消す", async () => {
  const createTask = vi.fn<CreateTask>().mockRejectedValueOnce(needBase(zitadel, ["main"]));
  const { user, dialog } = await openDialog(createTask);

  await user.click(within(dialog).getByRole("checkbox", { name: zitadel }));
  await user.click(within(dialog).getByRole("button", { name: "作る" }));
  await within(selectedRow(dialog, zitadel)).findByRole("radiogroup", { name: "元にするブランチ" });

  await user.click(within(dialog).getByRole("radio", { name: "task-mgmt" }));
  expect(within(dialog).queryByRole("alert")).toBeNull();
  expect(within(dialog).queryByRole("list", { name: "選んだリポ" })).toBeNull();
  // 戻って選び直しても、前に聞かれたブランチの欄は出ない
  await user.click(within(dialog).getByRole("radio", { name: "home-lab" }));
  await user.click(within(dialog).getByRole("checkbox", { name: zitadel }));
  expect(within(selectedRow(dialog, zitadel)).queryByRole("radiogroup")).toBeNull();
});

test("取得できなかったあとにタスク名を消したら、外して作るを押せない", async () => {
  const createTask = vi
    .fn<CreateTask>()
    .mockRejectedValueOnce(
      new ApiError("fetch_failed", "次のリポを取得できませんでした", { repos: [cluster], reasons: ["timeout"] }),
    );
  const { user, dialog } = await openDialog(createTask);

  await user.click(within(dialog).getByRole("checkbox", { name: zitadel }));
  await user.click(within(dialog).getByRole("checkbox", { name: cluster }));
  await user.click(within(dialog).getByRole("button", { name: "作る" }));
  const alert = await within(dialog).findByRole("alert");
  await user.clear(within(dialog).getByRole("textbox", { name: "タスク名" }));

  expect(within(alert).getByRole("button", { name: "外して作る" })).toHaveProperty("disabled", true);
});

test("リポを外すと、次(無ければ前)の外すボタンに、最後の 1 つなら探す欄にフォーカスを移す", async () => {
  const { user, dialog } = await openDialog(vi.fn<CreateTask>());

  await user.click(within(dialog).getByRole("checkbox", { name: zitadel }));
  await user.click(within(dialog).getByRole("checkbox", { name: cluster }));
  await user.type(within(dialog).getByRole("textbox", { name: "ほかのリポを探す" }), "tsumugi");
  await user.click(await within(dialog).findByRole("checkbox", { name: "github.com/kukv/tsumugi" }));

  await user.click(within(dialog).getByRole("button", { name: `${cluster} を外す` }));
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "github.com/kukv/tsumugi を外す" }));
  await user.click(within(dialog).getByRole("button", { name: "github.com/kukv/tsumugi を外す" }));
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: `${zitadel} を外す` }));
  await user.click(within(dialog).getByRole("button", { name: `${zitadel} を外す` }));
  expect(document.activeElement).toBe(within(dialog).getByRole("textbox", { name: "ほかのリポを探す" }));
});

test("探す欄で Enter を押しても作らない", async () => {
  const { user, dialog } = await openDialog(vi.fn<CreateTask>());

  await user.click(within(dialog).getByRole("checkbox", { name: zitadel }));
  const search = within(dialog).getByRole("textbox", { name: "ほかのリポを探す" });
  await user.type(search, "tsumugi");

  // jsdom はフォームの外の「作る」(form 属性)を既定のボタンとして扱わず、Enter で送らない。
  // ブラウザでは送るので、Enter の既定の動作を止めていることを確かめる
  expect(fireEvent.keyDown(search, { key: "Enter" })).toBe(false);
  expect(fireEvent.keyDown(within(dialog).getByRole("textbox", { name: "タスク名" }), { key: "Enter" })).toBe(true);
});
