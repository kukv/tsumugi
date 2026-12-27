import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { ApiError, type CreateTaskInput, errorMessage, type TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { TextField } from "../../ui/TextField";
import { FetchFailedBanner, RepoPicker } from "./RepoPicker";
import { useRepoSelection } from "./useRepoSelection";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // 作る先。選んでいるワークスペース。開いたときの値を使い、開いている間に変わっても追わない
  workspace: string;
  // 画面に見せるワークスペースの名前
  workspaceTitle: string;
  // 作れた後(ツリーを取り直してから)。シェルはそのタスクを選ぶ
  onCreated: (task: TaskView) => void;
};

// 選んでいるワークスペースにタスクを作る。聞くのはタスク名とリポジトリ(任意。いくつ選んでもリードのいるタスク)
export function NewTaskDialog(props: Props) {
  // 閉じている間は描かず、開くたびに入力を空にする
  return props.open ? <NewTaskContent {...props} /> : null;
}

function NewTaskContent({ onOpenChange, onCreated, workspace: initialWorkspace, workspaceTitle }: Props) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const formId = useId();
  const [name, setName] = useState("");
  // 開いている間に通知から別の会話へ移っても、作る先が変わらないよう、開いたときの値を持つ
  const [workspace] = useState(initialWorkspace);
  const [shownWorkspace] = useState(workspaceTitle);
  // 探す欄。「外して作る」で押したボタンが消えるときと、最後のリポジトリを外すときのフォーカスの行き先
  const searchRef = useRef<HTMLInputElement>(null);
  const create = useMutation({
    mutationFn: (input: CreateTaskInput) => api.createTask(input),
    // 最初の指示を送れずに失敗しても、タスクは作られていることがあるので、成否によらず取り直す
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["tree"] }),
  });
  // 選び直したら前の失敗は使えない
  const selection = useRepoSelection(() => create.reset());
  const { selected } = selection;
  const error = create.error instanceof ApiError ? create.error : null;
  const needBase = error?.code === "need_base" ? error : null;
  const fetchFailed = error?.code === "fetch_failed" ? error : null;
  // 作っている間は選び直させない(選び直すと create.reset() で作っている最中の結果を見失う)
  const locked = create.isPending;

  const canCreate = (repos: string[]) => name.trim() !== "" && selection.basesReady(repos) && !create.isPending;
  const submit = (repos: string[]) => {
    if (!canCreate(repos)) return;
    create.mutate(
      {
        workspace,
        name: name.trim(),
        repos: repos.map((repo) => ({ repo, base: selection.bases[repo]?.base.trim() ?? "" })),
        // 最初の指示は聞かない。作ると会話が開き、入力欄からすぐ書ける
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
    submit(fetched);
  };

  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={`${shownWorkspace} に新しいタスク`}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            キャンセル
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={!canCreate(selected)}
            loading={create.isPending}
          >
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
          submit(selected);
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
        <div className="flex flex-col gap-1.5">
          <RepoPicker
            label="リポジトリ"
            exclude={[]}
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
            retryLabel="外して作成"
            canRetry={fetched.length > 0 && canCreate(fetched)}
            onRetry={fetched.length > 0 ? createWithoutFailed : undefined}
          />
        )}
        {create.isError && !needBase && !fetchFailed && (
          <p role="alert" className="m-0 text-xs text-danger">
            {errorMessage(create.error)}
          </p>
        )}
      </form>
    </Dialog>
  );
}
