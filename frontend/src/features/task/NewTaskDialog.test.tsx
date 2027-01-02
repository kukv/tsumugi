import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { type Api, ApiError, type CreateTaskInput, type RepoOptionView, type TaskView } from "../../api/client";
import { failing, fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleLeadTask, sampleRepos, sampleTask, sampleTree } from "../../testing/samples";
import { useTree } from "../workspace/useTree";
import { NewTaskDialog } from "./NewTaskDialog";

// 選ぶときは見出し(label)で探し、作るときは本体の絶対パス(path)を渡す
const [cluster, harbor, tsumugi, warden] = sampleRepos;

type CreateTask = (input: CreateTaskInput) => Promise<TaskView>;

// シェルと同じくツリーを読んでいる状態にする(作った後の取り直しを確かめるため)
function TreeReader() {
  useTree();
  return null;
}

// タスク名を入れ、ダイアログを返す
async function openDialog(createTask: CreateTask, overrides: Partial<Api> = {}, groupId = "") {
  const user = userEvent.setup();
  const onCreated = vi.fn();
  const tree = vi.fn(async () => sampleTree);
  renderWithApi(
    <>
      <TreeReader />
      <NewTaskDialog
        open
        onOpenChange={() => {}}
        workspaces={sampleTree}
        workspace="home-lab"
        groupId={groupId}
        onCreated={onCreated}
      />
    </>,
    { api: fakeApi({ createTask, tree, ...overrides }) },
  );
  const dialog = screen.getByRole("dialog", { name: "新しいタスク" });
  await user.type(within(dialog).getByRole("textbox", { name: "タスク名" }), "fix-warden-login");
  return { user, dialog, tree, onCreated };
}

// 探して選ぶ(選んでいれば外す)
async function pick(user: UserEvent, dialog: HTMLElement, repo: RepoOptionView) {
  await user.type(search(dialog), repo.name);
  await user.click(await within(dialog).findByRole("button", { name: repo.label }));
}

const search = (dialog: HTMLElement) => within(dialog).getByRole("textbox", { name: "リポジトリ" }) as HTMLInputElement;

// 選んだリポジトリの一覧の、そのリポの行
function selectedRow(dialog: HTMLElement, repo: RepoOptionView) {
  return within(within(dialog).getByRole("list", { name: "選択したリポジトリ" })).getByRole("group", {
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

test("need_base のエラーでデフォルトブランチを選び直して作れる", async () => {
  const createTask = vi
    .fn<CreateTask>()
    .mockRejectedValueOnce(needBase(warden, ["main", "develop"]))
    .mockResolvedValueOnce(sampleTask);
  const { user, dialog, tree, onCreated } = await openDialog(createTask);

  await pick(user, dialog, warden);
  await user.click(within(dialog).getByRole("button", { name: "作成" }));

  expect(createTask).toHaveBeenLastCalledWith({
    workspace: "home-lab",
    name: "fix-warden-login",
    repos: [{ repo: warden.path, base: "" }],
    groupId: "",
    firstMessage: "",
  });
  const row = selectedRow(dialog, warden);
  const bases = await within(row).findByRole("radiogroup", { name: "ベースブランチ" });
  // 失敗しても、作られたかもしれないのでツリーを取り直す
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(2));
  expect(within(row).getByRole("alert").textContent).toBe(`${warden.label} のデフォルトブランチを選んでください`);
  // 選ぶまでは作れない
  expect(within(dialog).getByRole("button", { name: "作成" })).toHaveProperty("disabled", true);

  await user.click(within(bases).getByRole("radio", { name: "develop" }));
  await user.click(within(dialog).getByRole("button", { name: "作成" }));

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(sampleTask));
  expect(createTask).toHaveBeenLastCalledWith({
    workspace: "home-lab",
    name: "fix-warden-login",
    repos: [{ repo: warden.path, base: "develop" }],
    groupId: "",
    firstMessage: "",
  });
});

test("題名は「新しいタスク」で、欄はタスク名、ワークスペース、グループ、リポジトリ", async () => {
  const createTask = vi.fn<CreateTask>(async () => sampleTask);
  const { user, dialog, onCreated } = await openDialog(createTask);

  expect(within(dialog).getAllByRole("textbox")).toHaveLength(2);
  expect(within(dialog).queryByRole("radiogroup")).toBeNull();
  await pick(user, dialog, warden);
  await user.click(within(dialog).getByRole("button", { name: "作成" }));

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(sampleTask));
  expect(createTask).toHaveBeenCalledWith({
    workspace: "home-lab",
    name: "fix-warden-login",
    repos: [{ repo: warden.path, base: "" }],
    groupId: "",
    firstMessage: "",
  });
});

test("リポジトリを選ばなくても、タスク名だけで作れる", async () => {
  const createTask = vi.fn<CreateTask>(async () => sampleTask);
  const { user, dialog, onCreated } = await openDialog(createTask);

  await user.click(within(dialog).getByRole("button", { name: "作成" }));

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(sampleTask));
  expect(createTask).toHaveBeenCalledWith({
    workspace: "home-lab",
    name: "fix-warden-login",
    repos: [],
    groupId: "",
    firstMessage: "",
  });
});

test("リポジトリを選んだかで下の添え書きが変わり、選んだ数では変わらない", async () => {
  const { user, dialog } = await openDialog(vi.fn<CreateTask>());
  const none = "選択せずに作成すると、リードが必要なリポジトリを追加しながら進めます";
  const some = "リードが、リポジトリごとのエージェントに作業を分けます";

  expect(within(dialog).getByText(none)).toBeTruthy();
  await pick(user, dialog, warden);
  expect(within(dialog).getByText(some)).toBeTruthy();
  await pick(user, dialog, cluster);
  expect(within(dialog).getByText(some)).toBeTruthy();
});

test("日本語と空白を含むタスク名を、そのまま渡す", async () => {
  const createTask = vi.fn<CreateTask>(async () => sampleTask);
  const { user, dialog, onCreated } = await openDialog(createTask);

  const name = within(dialog).getByRole("textbox", { name: "タスク名" });
  expect(name.getAttribute("placeholder")).toBe("ログインの callback URL を揃える");
  expect(dialog.textContent).toContain("ブランチ名は、コードを変更するときに AI が付けます");
  await user.clear(name);
  await user.type(name, "Warden の login 画面を直す");
  await pick(user, dialog, warden);
  await user.click(within(dialog).getByRole("button", { name: "作成" }));

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(sampleTask));
  expect(createTask).toHaveBeenCalledWith(expect.objectContaining({ name: "Warden の login 画面を直す" }));
});

test("Enter でまだ選んでいない先頭を選び、欄を空にする。タスクは作らない", async () => {
  const createTask = vi.fn<CreateTask>();
  const { user, dialog } = await openDialog(createTask);

  await user.type(search(dialog), "aurora");
  await within(dialog).findByRole("button", { name: cluster.label });
  await user.keyboard("{Enter}");
  expect(selectedRow(dialog, cluster)).toBeTruthy();
  expect(search(dialog).value).toBe("");
  expect(document.activeElement).toBe(search(dialog));

  // 「kukv」の先頭はもう選んであるので、次を選ぶ
  await user.type(search(dialog), "kukv{Enter}");
  expect(selectedRow(dialog, harbor)).toBeTruthy();
  expect(selectedRow(dialog, cluster)).toBeTruthy();
  expect(dialog.textContent).toContain("リードが、リポジトリごとのエージェントに作業を分けます");
  expect(createTask).not.toHaveBeenCalled();
});

test("探す欄の Enter は、変換中や結果が無いときも含めてフォームを送らない。変換中は選ばない", async () => {
  const { user, dialog } = await openDialog(vi.fn<CreateTask>());

  // jsdom はフォームの外の「作る」(form 属性)を既定のボタンとして扱わず、Enter で送らない。
  // ブラウザでは送るので、Enter の既定の動作を止めていることを確かめる
  expect(fireEvent.keyDown(search(dialog), { key: "Enter" })).toBe(false);
  await user.type(search(dialog), "aurora");
  await within(dialog).findByRole("button", { name: cluster.label });
  expect(fireEvent.keyDown(search(dialog), { key: "Enter", isComposing: true })).toBe(false);
  expect(fireEvent.keyDown(search(dialog), { key: "Enter", keyCode: 229 })).toBe(false);
  expect(within(dialog).queryByRole("list", { name: "選択したリポジトリ" })).toBeNull();
  expect(fireEvent.keyDown(within(dialog).getByRole("textbox", { name: "タスク名" }), { key: "Enter" })).toBe(true);
});

test("打つまで結果を出さず、見つからなければそう出す", async () => {
  const { user, dialog } = await openDialog(vi.fn<CreateTask>());

  expect(within(dialog).queryByRole("list", { name: "検索結果" })).toBeNull();
  await user.type(search(dialog), "kukv");
  expect(await within(dialog).findByRole("list", { name: "検索結果" })).toBeTruthy();
  expect(within(dialog).getByRole("status").textContent).toBe("4 件");
  await user.type(search(dialog), "-none");
  expect(within(dialog).getByRole("status").textContent).toBe("見つかりません");
  expect(within(dialog).queryByRole("list", { name: "検索結果" })).toBeNull();
});

test("リポジトリの一覧を読めなければ理由を出す", async () => {
  const { user, dialog } = await openDialog(vi.fn<CreateTask>(), { repos: failing });

  await user.type(search(dialog), "kukv");
  expect(await within(dialog).findByText("予期しないエラーが起きました")).toBeTruthy();
});

test("取得できなかったリポを外して作り直す", async () => {
  const createTask = vi
    .fn<CreateTask>()
    .mockRejectedValueOnce(
      new ApiError("fetch_failed", `次のリポジトリを取得できませんでした: ${cluster.path}（exit status 128）`, {
        repos: [cluster.path],
        reasons: ["exit status 128"],
      }),
    )
    .mockResolvedValueOnce(sampleTask);
  const { user, dialog, onCreated } = await openDialog(createTask);

  await pick(user, dialog, warden);
  await pick(user, dialog, cluster);
  await user.click(within(dialog).getByRole("button", { name: "作成" }));

  const alert = await within(dialog).findByRole("alert");
  expect(
    within(alert)
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual([`${cluster.label}（exit status 128）`]);
  await user.click(within(alert).getByRole("button", { name: "外して作成" }));

  // 押したボタンは消えるので、作り直しを待つ間は探す欄にフォーカスを置く(「作る」は作っている間は押せず、フォーカスを持てない)
  expect(document.activeElement).toBe(search(dialog));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(sampleTask));
  expect(createTask).toHaveBeenCalledTimes(2);
  expect(createTask).toHaveBeenLastCalledWith({
    workspace: "home-lab",
    name: "fix-warden-login",
    repos: [{ repo: warden.path, base: "" }],
    groupId: "",
    firstMessage: "",
  });
  expect(within(dialog).queryByRole("button", { name: `${cluster.label} を外す` })).toBeNull();
});

test("全部のリポを取得できなかったときは、外して作るを出さない", async () => {
  const createTask = vi.fn<CreateTask>().mockRejectedValue(
    new ApiError("fetch_failed", "次のリポジトリを取得できませんでした", {
      repos: [warden.path, cluster.path],
      reasons: ["exit status 128", "fatal: a, b"],
    }),
  );
  const { user, dialog } = await openDialog(createTask);

  await pick(user, dialog, warden);
  await pick(user, dialog, cluster);
  await user.click(within(dialog).getByRole("button", { name: "作成" }));

  const alert = await within(dialog).findByRole("alert");
  expect(alert.textContent).toContain("取得できなかったリポジトリがあります");
  // リポごとに 1 行。理由は reasons から(文を読み解かない)
  expect(
    within(alert)
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual([`${warden.label}（exit status 128）`, `${cluster.label}（fatal: a, b）`]);
  expect(within(alert).queryByRole("button")).toBeNull();
});

test("デフォルトブランチが分からないリポだけにブランチの選択を出す", async () => {
  const createTask = vi
    .fn<CreateTask>()
    .mockRejectedValueOnce(needBase(cluster, ["main", "develop"]))
    // 次の呼び出しで、もう 1 つのリポも分からなかった。候補が無いので書いてもらう
    .mockRejectedValueOnce(needBase(warden))
    .mockResolvedValueOnce(sampleLeadTask);
  const { user, dialog, onCreated } = await openDialog(createTask);

  await pick(user, dialog, warden);
  await pick(user, dialog, cluster);
  await user.click(within(dialog).getByRole("button", { name: "作成" }));

  const clusterRow = selectedRow(dialog, cluster);
  const bases = await within(clusterRow).findByRole("radiogroup", { name: "ベースブランチ" });
  expect(within(selectedRow(dialog, warden)).queryByRole("radiogroup")).toBeNull();
  await user.click(within(bases).getByRole("radio", { name: "develop" }));
  await user.click(within(dialog).getByRole("button", { name: "作成" }));

  expect(createTask).toHaveBeenLastCalledWith(
    expect.objectContaining({
      repos: [
        { repo: warden.path, base: "" },
        { repo: cluster.path, base: "develop" },
      ],
    }),
  );
  // 前に選んだブランチは残し、次に聞かれたリポには書く欄を出す
  const wardenBase = await within(selectedRow(dialog, warden)).findByRole("textbox", { name: "ベースブランチ" });
  expect(within(clusterRow).getByRole("radio", { name: "develop" }).getAttribute("aria-checked")).toBe("true");
  await user.type(wardenBase, "trunk");
  await user.click(within(dialog).getByRole("button", { name: "作成" }));

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(sampleLeadTask));
  expect(createTask).toHaveBeenLastCalledWith(
    expect.objectContaining({
      repos: [
        { repo: warden.path, base: "trunk" },
        { repo: cluster.path, base: "develop" },
      ],
    }),
  );
});

test("選んだものは検索結果で印が付き、もう一度押すと外れる", async () => {
  const { user, dialog } = await openDialog(vi.fn<CreateTask>());

  await pick(user, dialog, warden);
  await user.type(search(dialog), "warden");
  const result = within(dialog).getByRole("button", { name: warden.label });
  expect(result.getAttribute("aria-pressed")).toBe("true");
  await user.click(result);
  expect(within(dialog).queryByRole("list", { name: "選択したリポジトリ" })).toBeNull();
  expect(document.activeElement).toBe(search(dialog));
});

test("リポを選び直すと、前の失敗と外したリポのブランチを消す", async () => {
  const createTask = vi.fn<CreateTask>().mockRejectedValueOnce(needBase(cluster, ["main"]));
  const { user, dialog } = await openDialog(createTask);

  await pick(user, dialog, warden);
  await pick(user, dialog, cluster);
  await user.click(within(dialog).getByRole("button", { name: "作成" }));
  await within(selectedRow(dialog, cluster)).findByRole("radiogroup", { name: "ベースブランチ" });

  await pick(user, dialog, cluster);
  expect(within(dialog).queryByRole("alert")).toBeNull();
  await pick(user, dialog, cluster);
  // 外して足し直したリポは、ブランチを聞かれる前に戻る
  expect(within(selectedRow(dialog, cluster)).queryByRole("radiogroup")).toBeNull();
  expect(within(dialog).getByRole("button", { name: "作成" })).toHaveProperty("disabled", false);
});

test("作っている間はリポジトリを選び直せない", async () => {
  const createTask = vi.fn<CreateTask>(() => new Promise<never>(() => {}));
  const { user, dialog } = await openDialog(createTask);

  await pick(user, dialog, warden);
  await user.type(search(dialog), "aurora");
  await user.click(within(dialog).getByRole("button", { name: "作成" }));

  await waitFor(() => expect(within(dialog).getByRole("button", { name: "作成" })).toHaveProperty("disabled", true));
  expect(within(dialog).getByRole("button", { name: cluster.label })).toHaveProperty("disabled", true);
  expect(within(dialog).getByRole("button", { name: `${warden.label} を外す` })).toHaveProperty("disabled", true);
  // フォーカスを持てるように、欄は disabled でなく readOnly にする
  expect(search(dialog).readOnly).toBe(true);
  fireEvent.keyDown(search(dialog), { key: "Enter" });
  expect(within(dialog).queryByRole("button", { name: `${cluster.label} を外す` })).toBeNull();
});

test("取得できなかったあとにタスク名を消したら、外して作るを押せない", async () => {
  const createTask = vi.fn<CreateTask>().mockRejectedValueOnce(
    new ApiError("fetch_failed", "次のリポジトリを取得できませんでした", {
      repos: [cluster.path],
      reasons: ["timeout"],
    }),
  );
  const { user, dialog } = await openDialog(createTask);

  await pick(user, dialog, warden);
  await pick(user, dialog, cluster);
  await user.click(within(dialog).getByRole("button", { name: "作成" }));
  const alert = await within(dialog).findByRole("alert");
  await user.clear(within(dialog).getByRole("textbox", { name: "タスク名" }));

  expect(within(alert).getByRole("button", { name: "外して作成" })).toHaveProperty("disabled", true);
});

test("リポを外すと、次(無ければ前)の外すボタンに、最後の 1 つなら探す欄にフォーカスを移す", async () => {
  const { user, dialog } = await openDialog(vi.fn<CreateTask>());

  await pick(user, dialog, warden);
  await pick(user, dialog, cluster);
  await pick(user, dialog, tsumugi);

  await user.click(within(dialog).getByRole("button", { name: `${cluster.label} を外す` }));
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: `${tsumugi.label} を外す` }));
  await user.click(within(dialog).getByRole("button", { name: `${tsumugi.label} を外す` }));
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: `${warden.label} を外す` }));
  await user.click(within(dialog).getByRole("button", { name: `${warden.label} を外す` }));
  expect(document.activeElement).toBe(search(dialog));
});

test("選べないリポジトリは理由つきで並べるが、押しても Enter でも選ばない", async () => {
  const { user, dialog } = await openDialog(vi.fn<CreateTask>());
  const scratch = sampleRepos[4];

  await user.type(search(dialog), "scratch");
  const result = await within(dialog).findByRole("button", { name: `${scratch.label}（${scratch.problem}）` });
  expect(result.getAttribute("aria-disabled")).toBe("true");
  expect(result.textContent).toContain("origin がありません");
  await user.click(result);
  await user.keyboard("{Enter}");

  expect(within(dialog).queryByRole("list", { name: "選択したリポジトリ" })).toBeNull();
});

const select = (dialog: HTMLElement, name: string) =>
  within(dialog).getByRole("combobox", { name }) as HTMLSelectElement;
const optionsOf = (field: HTMLSelectElement) => [...field.options].map((o) => o.textContent);

test("渡されたグループを初めから選び、ワークスペースを変えると未分類に戻り、そのワークスペースに作る", async () => {
  const createTask = vi.fn(async () => sampleTask);
  const { user, dialog } = await openDialog(createTask, {}, "auth-group");
  expect(select(dialog, "グループ").value).toBe("auth-group");
  expect(optionsOf(select(dialog, "グループ"))).toEqual(["認証まわり", "未分類", "新しいグループ"]);
  await user.selectOptions(select(dialog, "ワークスペース"), "task-mgmt");
  expect(select(dialog, "グループ").value).toBe("");
  expect(optionsOf(select(dialog, "グループ"))).toEqual(["未分類", "新しいグループ"]);
  await user.click(within(dialog).getByRole("button", { name: "作成" }));
  await waitFor(() =>
    expect(createTask).toHaveBeenCalledWith(expect.objectContaining({ workspace: "task-mgmt", groupId: "" })),
  );
});

test("新しいグループの作成に成功してタスクの作成に失敗したら、やり直しで同じグループを二重に作らない", async () => {
  const createGroup = vi.fn(async (_: string, title: string) => ({ id: "made", title }));
  const createTask = vi.fn(async () => sampleTask).mockRejectedValueOnce(new ApiError("conflict", "作れません"));
  const { user, dialog } = await openDialog(createTask, { createGroup });
  await user.selectOptions(select(dialog, "グループ"), "新しいグループ");
  const create = within(dialog).getByRole("button", { name: "作成" });
  expect(create).toHaveProperty("disabled", true);
  await user.type(within(dialog).getByRole("textbox", { name: "グループの名前" }), " 通知 ");
  await user.click(create);
  expect(await within(dialog).findByText("作れません")).toBeTruthy();
  expect(select(dialog, "グループ").selectedOptions[0].textContent).toBe("通知");
  await user.click(create);
  await waitFor(() => expect(createTask).toHaveBeenCalledTimes(2));
  expect(createGroup).toHaveBeenCalledTimes(1);
  expect(createGroup).toHaveBeenCalledWith("home-lab", "通知");
  expect(createTask).toHaveBeenLastCalledWith(expect.objectContaining({ groupId: "made" }));
});

test("グループを作れなければ理由を出し、タスクは作らない", async () => {
  const createTask = vi.fn(async () => sampleTask);
  const createGroup = vi.fn(async () => {
    throw new ApiError("conflict", "同じ名前のグループがあります: 通知");
  });
  const { user, dialog } = await openDialog(createTask, { createGroup });
  await user.selectOptions(select(dialog, "グループ"), "新しいグループ");
  await user.type(within(dialog).getByRole("textbox", { name: "グループの名前" }), "通知");
  await user.click(within(dialog).getByRole("button", { name: "作成" }));
  expect(await within(dialog).findByText("同じ名前のグループがあります: 通知")).toBeTruthy();
  expect(createTask).not.toHaveBeenCalled();
});

test("作ったグループは、ワークスペースを変えると選択肢に出さない", async () => {
  const createGroup = vi.fn(async (_: string, title: string) => ({ id: "made", title }));
  const createTask = vi.fn(async () => sampleTask).mockRejectedValueOnce(new ApiError("conflict", "作れません"));
  const { user, dialog } = await openDialog(createTask, { createGroup });
  await user.selectOptions(select(dialog, "グループ"), "新しいグループ");
  await user.type(within(dialog).getByRole("textbox", { name: "グループの名前" }), "通知");
  await user.click(within(dialog).getByRole("button", { name: "作成" }));
  expect(await within(dialog).findByText("作れません")).toBeTruthy();
  await user.selectOptions(select(dialog, "ワークスペース"), "task-mgmt");
  expect(optionsOf(select(dialog, "グループ"))).toEqual(["未分類", "新しいグループ"]);
});
