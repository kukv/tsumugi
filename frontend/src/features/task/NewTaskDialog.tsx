import { useMutation } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { ApiError, errorMessage, type GroupView, type TaskView, type WorkspaceView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { ErrorText } from "../../ui/ErrorText";
import { Select } from "../../ui/Select";
import { TextField } from "../../ui/TextField";
import { useRefreshTree } from "../workspace/useTree";
import { FetchFailedBanner, RepoPicker } from "./RepoPicker";
import { useRepoSelection } from "./useRepoSelection";
import { useCreateTask } from "./useTaskActions";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaces: WorkspaceView[];
  // 初めに選ぶワークスペース(作ったときの名前)とグループ(未分類は "")。開いたときの値を使い、開いている間に変わっても追わない
  workspace: string;
  groupId: string;
  // 作れた後(ツリーを取り直してから)。シェルはそのタスクを選ぶ
  onCreated: (task: TaskView) => void;
};

// グループの欄の「新しいグループ」
const newGroup = "new";

// タスクを作る。聞くのはタスク名、作る先、リポジトリ(任意。いくつ選んでもリードのいるタスク)
export function NewTaskDialog(props: Props) {
  // 閉じている間は描かず、開くたびに入力を空にする
  return props.open ? <NewTaskContent {...props} /> : null;
}

function NewTaskContent({ onOpenChange, onCreated, workspaces, workspace: initialWorkspace, groupId }: Props) {
  const { api } = useApp();
  const refresh = useRefreshTree();
  const formId = useId();
  const [name, setName] = useState("");
  // 開いている間に通知から別の会話へ移っても、作る先が変わらないよう、開いたときの値を持つ
  const [workspace, setWorkspace] = useState(initialWorkspace);
  const [group, setGroup] = useState(groupId);
  const [groupTitle, setGroupTitle] = useState("");
  // このダイアログで作ったグループ。ツリーの取り直しを待たずに選んだままにする
  const [made, setMade] = useState<(GroupView & { workspace: string })[]>([]);
  // 探す欄。「外して作る」で押したボタンが消えるときと、最後のリポジトリを外すときのフォーカスの行き先
  const searchRef = useRef<HTMLInputElement>(null);
  const create = useCreateTask();
  // 選び直したら前の失敗は使えない
  const selection = useRepoSelection(() => create.reset());
  const { selected } = selection;
  const createGroup = useMutation({
    mutationFn: (input: { name: string; title: string }) => api.createGroup(input.name, input.title),
    onSuccess: () => void refresh(),
  });
  const listed = workspaces.find((w) => w.name === workspace)?.groups ?? [];
  const pendingGroups = made.filter((m) => m.workspace === workspace && !listed.some((g) => g.id === m.id));
  const groups = [...listed, ...pendingGroups];
  // 無くなったグループは未分類にする
  const chosen = group === newGroup || groups.some((g) => g.id === group) ? group : "";
  const error = create.error instanceof ApiError ? create.error : null;
  const needBase = error?.code === "need_base" ? error : null;
  const fetchFailed = error?.code === "fetch_failed" ? error : null;
  // 作っている間は選び直させない(選び直すと create.reset() で作っている最中の結果を見失う)
  const pending = create.isPending || createGroup.isPending;
  const locked = pending;

  const canCreate = (repos: string[]) =>
    name.trim() !== "" && (chosen !== newGroup || groupTitle.trim() !== "") && selection.basesReady(repos) && !pending;
  const submit = async (repos: string[]) => {
    if (!canCreate(repos)) return;
    let into = chosen;
    if (into === newGroup) {
      // 失敗の理由は createGroup.error に出る
      const added = await createGroup.mutateAsync({ name: workspace, title: groupTitle.trim() }).catch(() => undefined);
      if (!added) return;
      // タスクの作成に失敗しても、やり直しで同じグループを二重に作らない
      setMade((prev) => [...prev, { ...added, workspace }]);
      setGroup(added.id);
      into = added.id;
    }
    create.mutate(
      {
        workspace,
        name: name.trim(),
        repos: repos.map((repo) => ({ repo, base: selection.bases[repo]?.base.trim() ?? "" })),
        // 最初の指示は聞かない。作ると会話が開き、入力欄からすぐ書ける
        groupId: into,
        firstMessage: "",
      },
      {
        onSuccess: (task) => {
          onOpenChange(false);
          onCreated(task);
        },
        // ブランチを聞かれたリポの欄を出す。すでに選んだブランチは残す
        onError: (e) => {
          if (e instanceof ApiError && e.code === "need_base") selection.askBase(e.repoPath, e.candidates);
        },
      },
    );
  };
  // 取得できたリポだけで作り直す。1 つも残らないなら出さない
  const fetched = fetchFailed ? selected.filter((r) => !fetchFailed.repos.includes(r)) : [];
  const createWithoutFailed = () => {
    // 押したボタンは Banner ごと消える。「作る」は作っている間は押せずフォーカスを持てないので、探す欄へ移す
    searchRef.current?.focus();
    selection.select(fetched);
    void submit(fetched);
  };

  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="新しいタスク"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            キャンセル
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={!canCreate(selected)} loading={pending}>
            作成
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(selected);
        }}
      >
        <TextField
          label="タスク名"
          data-autofocus
          autoComplete="off"
          spellCheck={false}
          placeholder="ログインの callback URL を揃える"
          hint="ブランチ名は、コードを変更するときに AI が付けます"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Select
          label="ワークスペース"
          value={workspace}
          disabled={locked}
          options={workspaces.map((w) => ({ value: w.name, label: w.title }))}
          onChange={(next) => {
            setWorkspace(next);
            setGroup("");
            create.reset();
            createGroup.reset();
          }}
        />
        <Select
          label="グループ"
          value={chosen}
          disabled={locked}
          options={[
            ...groups.map((g) => ({ value: g.id, label: g.title })),
            { value: "", label: "未分類" },
            { value: newGroup, label: "新しいグループ" },
          ]}
          onChange={(next) => {
            setGroup(next);
            createGroup.reset();
          }}
        />
        {chosen === newGroup && (
          <TextField
            label="グループの名前"
            autoComplete="off"
            maxLength={100}
            readOnly={locked}
            value={groupTitle}
            onChange={(e) => {
              setGroupTitle(e.target.value);
              createGroup.reset();
            }}
          />
        )}
        <div className="flex flex-col gap-1.5">
          <RepoPicker
            label="リポジトリ"
            selection={selection}
            needBase={needBase}
            disabled={locked}
            searchRef={searchRef}
          />
          <p className="m-0 text-xs text-ink-sub">
            {selected.length === 0
              ? "選択せずに作成すると、リードが必要なリポジトリを追加しながら進めます"
              : "リードが、リポジトリごとのエージェントに作業を分けます"}
          </p>
        </div>
        {fetchFailed && (
          <FetchFailedBanner
            error={fetchFailed}
            canRetry={fetched.length > 0 && canCreate(fetched)}
            onRetry={fetched.length > 0 ? createWithoutFailed : undefined}
          />
        )}
        {createGroup.isError && <ErrorText>{errorMessage(createGroup.error)}</ErrorText>}
        {create.isError && !needBase && !fetchFailed && <ErrorText>{errorMessage(create.error)}</ErrorText>}
      </form>
    </Dialog>
  );
}
