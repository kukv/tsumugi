import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useRef, useState } from "react";
import { ApiError, type CreateTaskInput, errorMessage, type TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { ErrorState } from "../../ui/ErrorState";
import { RadioGroup } from "../../ui/RadioGroup";
import { Spinner } from "../../ui/Spinner";
import { TextArea } from "../../ui/TextArea";
import { TextField } from "../../ui/TextField";
import { useTree } from "../workspace/useTree";
import { FetchFailedBanner, RepoPicker } from "./RepoPicker";
import { useRepoSelection } from "./useRepoSelection";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // 作れた後(ツリーを取り直してから)。シェルはそのタスクを選ぶ
  onCreated: (task: TaskView) => void;
  // 初めに選んでおくワークスペース。無ければ最初のもの。開いたときの値を使い、開いている間に変わっても追わない
  workspace?: string;
};

// タスクを作る。タスク名、ワークスペース、リポ(1 つならソロ、2 つ以上ならオーケストレーターのいるタスク)、最初の指示
export function NewTaskDialog(props: Props) {
  // 閉じている間は描かず、開くたびに入力を空にする
  return props.open ? <NewTaskContent {...props} /> : null;
}

function NewTaskContent({ onOpenChange, onCreated, workspace: initialWorkspace }: Props) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const tree = useTree();
  const formId = useId();
  const [name, setName] = useState("");
  // 開いている間に通知から別の会話へ移っても、作る先が変わらないよう、開いたときの値を持つ
  const [preferred] = useState(initialWorkspace);
  // 選び直すまでは null で、渡されたワークスペース(無ければ最初のもの)を使う
  const [chosenWorkspace, setChosenWorkspace] = useState<string | null>(null);
  const [firstMessage, setFirstMessage] = useState("");
  // 「外して作る」で押したボタンが消えるときのフォーカスの行き先は指示の欄。探す欄は RepoPicker が最後のリポを外すときに使う
  const searchRef = useRef<HTMLInputElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const create = useMutation({
    mutationFn: (input: CreateTaskInput) => api.createTask(input),
    // 最初の指示を送れずに失敗しても、タスクは作られていることがあるので、成否によらず取り直す
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["tree"] }),
  });
  // 選び直したら前の失敗は使えない
  const selection = useRepoSelection(() => create.reset());
  const { selected } = selection;
  const workspaces = tree.data ?? [];
  const workspace =
    chosenWorkspace ?? workspaces.find((w) => w.name === preferred)?.name ?? workspaces[0]?.name ?? "";
  const candidates = workspaces.find((w) => w.name === workspace)?.repos ?? [];
  const error = create.error instanceof ApiError ? create.error : null;
  const needBase = error?.code === "need_base" ? error : null;
  const fetchFailed = error?.code === "fetch_failed" ? error : null;
  const orchestrated = selected.length >= 2;
  // 作っている間は選び直させない(選び直すと create.reset() で作っている最中の結果を見失う)
  const locked = create.isPending;

  const chooseWorkspace = (next: string) => {
    setChosenWorkspace(next);
    selection.select([]);
  };
  const canCreate = (repos: string[]) =>
    workspace !== "" &&
    name.trim() !== "" &&
    repos.length > 0 &&
    selection.basesReady(repos) &&
    !create.isPending;
  const submit = (repos: string[]) => {
    if (!canCreate(repos)) return;
    create.mutate(
      {
        workspace,
        name: name.trim(),
        repos: repos.map((repo) => ({ repo, base: selection.bases[repo]?.base.trim() ?? "" })),
        firstMessage: firstMessage.trim(),
      },
      {
        onSuccess: (task) => {
          onOpenChange(false);
          onCreated(task);
        },
        // ブランチを聞かれたリポの欄を出す。すでに選んだブランチは残す
        onError: (e) => {
          if (e instanceof ApiError && e.code === "need_base") selection.askBase(e.repo, e.candidates);
        },
      },
    );
  };
  // 取得できたリポだけで作り直す。1 つも残らないなら出さない
  const fetched = fetchFailed ? selected.filter((r) => !fetchFailed.repos.includes(r)) : [];
  const createWithoutFailed = () => {
    // 押したボタンは Banner ごと消える。「作る」は作っている間は押せずフォーカスを持てないので、指示の欄へ移す
    messageRef.current?.focus();
    selection.select(fetched);
    submit(fetched);
  };

  let body: ReactNode;
  if (tree.isPending) {
    body = (
      <div className="flex justify-center p-6 text-ink-sub">
        <Spinner />
      </div>
    );
  } else if (tree.isError) {
    body = (
      <ErrorState message={errorMessage(tree.error)} onRetry={() => void tree.refetch()} retrying={tree.isFetching} />
    );
  } else if (workspaces.length === 0) {
    body = <p className="m-0">先にワークスペースを作ってください。</p>;
  } else {
    body = (
      <form
        id={formId}
        className="flex flex-col gap-4"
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
          hint="ブランチ名になります"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <RadioGroup
          label="ワークスペース"
          options={workspaces.map((w) => ({ value: w.name, label: w.name }))}
          value={workspace}
          onValueChange={chooseWorkspace}
          disabled={locked}
        />
        <RepoPicker
          label="リポ"
          candidates={candidates}
          exclude={[]}
          selection={selection}
          needBase={needBase}
          disabled={locked}
          searchRef={searchRef}
          emptyHint="このワークスペースにはまだリポの候補がありません。下で探して足してください。"
        />
        <TextArea
          ref={messageRef}
          label={orchestrated ? "オーケストレーターへの最初の指示" : "最初の指示"}
          hint={
            orchestrated
              ? "オーケストレーターが起動し、リポごとのエージェントに作業を分けます。空なら、作った後に会話の入力欄から送れます"
              : "空なら、作った後に会話の入力欄から送れます"
          }
          value={firstMessage}
          onChange={(e) => setFirstMessage(e.target.value)}
        />
        {fetchFailed && (
          <FetchFailedBanner
            error={fetchFailed}
            retryLabel="外して作る"
            canRetry={canCreate(fetched)}
            onRetry={fetched.length > 0 ? createWithoutFailed : undefined}
          />
        )}
        {create.isError && !needBase && !fetchFailed && (
          <p role="alert" className="m-0 text-xs text-danger">
            {errorMessage(create.error)}
          </p>
        )}
      </form>
    );
  }

  // 読み込み中も読み込み後も同じ Dialog のまま中身だけを替える(付け直すとフォーカスが飛ぶ)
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
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={!canCreate(selected)}
            loading={create.isPending}
          >
            作る
          </Button>
        </>
      }
    >
      {body}
    </Dialog>
  );
}
