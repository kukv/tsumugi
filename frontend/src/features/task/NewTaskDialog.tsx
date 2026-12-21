import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useState } from "react";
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

// 探したリポを並べる上限
const searchLimit = 20;

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // 作れた後(ツリーを取り直してから)。シェルはそのタスクを選ぶ
  onCreated: (task: TaskView) => void;
  // 初めに選んでおくワークスペース。無ければ最初のもの
  workspace?: string;
};

// ソロのタスクを作る。タスク名、ワークスペース、リポ 1 つ、最初の指示
export function NewTaskDialog(props: Props) {
  // 閉じている間は描かず、開くたびに入力を空にする
  return props.open ? <NewTaskContent {...props} /> : null;
}

function NewTaskContent({ onOpenChange, onCreated, workspace: preferred }: Props) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const tree = useTree();
  const formId = useId();
  const [name, setName] = useState("");
  // 選び直すまでは null で、渡されたワークスペース(無ければ最初のもの)を使う
  const [chosenWorkspace, setChosenWorkspace] = useState<string | null>(null);
  const [repo, setRepo] = useState("");
  const [query, setQuery] = useState("");
  const [firstMessage, setFirstMessage] = useState("");
  const [base, setBase] = useState("");
  const create = useMutation({
    mutationFn: (input: CreateTaskInput) => api.createTask(input),
    // 最初の指示を送れずに失敗しても、タスクは作られていることがあるので、成否によらず取り直す
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["tree"] }),
  });
  const workspaces = tree.data ?? [];
  const workspace =
    chosenWorkspace ?? workspaces.find((w) => w.name === preferred)?.name ?? workspaces[0]?.name ?? "";
  // デフォルトブランチが分からなかった。候補から選ぶ(候補が無ければ書く)欄を出して作り直す
  const needBase = create.error instanceof ApiError && create.error.code === "need_base" ? create.error : null;
  const candidates = workspaces.find((w) => w.name === workspace)?.repos ?? [];

  // リポかワークスペースが変わったら、前の失敗と選んだブランチは使えない
  const chooseRepo = (next: string) => {
    setRepo(next);
    setBase("");
    create.reset();
  };
  const chooseWorkspace = (next: string) => {
    setChosenWorkspace(next);
    chooseRepo("");
  };

  const ready =
    workspace !== "" &&
    name.trim() !== "" &&
    repo !== "" &&
    (needBase === null || base.trim() !== "") &&
    !create.isPending;
  const submit = () => {
    if (!ready) return;
    create.mutate(
      {
        workspace,
        name: name.trim(),
        repos: [{ repo, base: needBase ? base.trim() : "" }],
        firstMessage: firstMessage.trim(),
      },
      {
        onSuccess: (task) => {
          onOpenChange(false);
          onCreated(task);
        },
      },
    );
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
          submit();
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
        />
        <div className="flex flex-col gap-2">
          {candidates.length > 0 ? (
            <RadioGroup
              label="リポ"
              options={candidates.map((r) => ({ value: r, label: r }))}
              value={repo}
              onValueChange={chooseRepo}
            />
          ) : (
            <p className="m-0 text-xs text-ink-sub">このワークスペースにはまだリポの候補がありません。下で探して選んでください。</p>
          )}
          <GhqSearch
            query={query}
            onQueryChange={setQuery}
            exclude={candidates}
            repo={repo}
            onRepoChange={chooseRepo}
          />
        </div>
        <TextArea
          label="最初の指示"
          hint="空なら、作った後に会話の入力欄から送れます"
          value={firstMessage}
          onChange={(e) => setFirstMessage(e.target.value)}
        />
        {needBase && (
          <div className="flex flex-col gap-2">
            <p role="alert" className="m-0 text-xs text-danger">
              {needBase.message}
            </p>
            {needBase.candidates.length > 0 ? (
              <RadioGroup
                label="元にするブランチ"
                options={needBase.candidates.map((c) => ({ value: c, label: c }))}
                value={base}
                onValueChange={setBase}
              />
            ) : (
              <TextField
                label="元にするブランチ"
                autoComplete="off"
                spellCheck={false}
                value={base}
                onChange={(e) => setBase(e.target.value)}
              />
            )}
          </div>
        )}
        {create.isError && !needBase && (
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
          <Button variant="primary" type="submit" form={formId} disabled={!ready} loading={create.isPending}>
            作る
          </Button>
        </>
      }
    >
      {body}
    </Dialog>
  );
}

// ghq が持つリポ全体から探して選ぶ。探す文字を入れたときだけ結果を出す
function GhqSearch({
  query,
  onQueryChange,
  exclude,
  repo,
  onRepoChange,
}: {
  query: string;
  onQueryChange: (query: string) => void;
  exclude: string[];
  repo: string;
  onRepoChange: (repo: string) => void;
}) {
  const { api } = useApp();
  const repos = useQuery({ queryKey: ["ghq-repos"], queryFn: () => api.ghqRepos() });
  const q = query.trim().toLowerCase();
  let result: ReactNode = null;
  if (q !== "") {
    if (repos.isPending) {
      result = <Spinner />;
    } else if (repos.isError) {
      result = <p className="m-0 text-xs text-danger">{errorMessage(repos.error)}</p>;
    } else {
      const found = repos.data.filter((r) => !exclude.includes(r) && r.toLowerCase().includes(q)).slice(0, searchLimit);
      result =
        found.length === 0 ? (
          <p className="m-0 text-xs text-ink-sub">見つかりません</p>
        ) : (
          <RadioGroup
            label="見つかったリポ"
            options={found.map((r) => ({ value: r, label: r }))}
            value={repo}
            onValueChange={onRepoChange}
          />
        );
    }
  }
  return (
    <>
      <TextField
        label="ほかのリポを探す"
        placeholder="github.com/..."
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
      />
      {result}
    </>
  );
}
