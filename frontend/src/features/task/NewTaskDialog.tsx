import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, type Ref, useId, useRef, useState } from "react";
import { ApiError, type CreateTaskInput, errorMessage, type TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { CheckboxGroup } from "../../ui/CheckboxGroup";
import { Dialog } from "../../ui/Dialog";
import { ErrorState } from "../../ui/ErrorState";
import { RadioGroup } from "../../ui/RadioGroup";
import { RemovableList } from "../../ui/RemovableList";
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

// need_base で聞かれたリポの、元にするブランチの候補(無ければ書いてもらう)と選んだもの
type BaseChoice = { candidates: string[]; base: string };

// タスクを作る。タスク名、ワークスペース、リポ(1 つならソロ、2 つ以上ならオーケストレーターのいるタスク)、最初の指示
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
  // 選んだリポ。選んだ順に並べ、この順で送る
  const [selected, setSelected] = useState<string[]>([]);
  // need_base で聞かれたリポごとのブランチ。次の失敗やほかのリポを選び直しても、選んだままのリポの分は残す
  const [bases, setBases] = useState<Record<string, BaseChoice>>({});
  const [query, setQuery] = useState("");
  const [firstMessage, setFirstMessage] = useState("");
  // 選んだ一覧の最後のリポを外したときと、「外して作る」で押したボタンが消えるときのフォーカスの行き先
  const searchRef = useRef<HTMLInputElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const create = useMutation({
    mutationFn: (input: CreateTaskInput) => api.createTask(input),
    onError: (e) => {
      if (!(e instanceof ApiError) || e.code !== "need_base") return;
      setBases((prev) => ({ ...prev, [e.repo]: { candidates: e.candidates, base: prev[e.repo]?.base ?? "" } }));
    },
    // 最初の指示を送れずに失敗しても、タスクは作られていることがあるので、成否によらず取り直す
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["tree"] }),
  });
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

  // 選んだリポが変わったら、前の失敗は使えない。外したリポのブランチも消す
  const select = (next: string[]) => {
    setSelected(next);
    setBases((prev) => Object.fromEntries(Object.entries(prev).filter(([repo]) => next.includes(repo))));
    create.reset();
  };
  // options の中で選び直した結果を、ほかのリポを残したまま選んだ一覧に写す。新しく選んだものは後ろに足す
  const selectWithin = (options: string[], next: string[]) => {
    const kept = selected.filter((r) => !options.includes(r) || next.includes(r));
    select([...kept, ...next.filter((r) => !selected.includes(r))]);
  };
  const chooseWorkspace = (next: string) => {
    setChosenWorkspace(next);
    select([]);
  };
  const remove = (repo: string) => {
    // 一覧が消えるので、ボタンが消える前に探す欄へ移す。ほかの行が残るときは一覧が次の行へ移す
    if (selected.length === 1) searchRef.current?.focus();
    select(selected.filter((r) => r !== repo));
  };
  const chooseBase = (repo: string, base: string) =>
    setBases((prev) => ({ ...prev, [repo]: { ...prev[repo], base } }));

  const canCreate = (repos: string[]) =>
    workspace !== "" &&
    name.trim() !== "" &&
    repos.length > 0 &&
    repos.every((r) => bases[r] === undefined || bases[r].base.trim() !== "") &&
    !create.isPending;
  const submit = (repos: string[]) => {
    if (!canCreate(repos)) return;
    create.mutate(
      {
        workspace,
        name: name.trim(),
        repos: repos.map((repo) => ({ repo, base: bases[repo]?.base.trim() ?? "" })),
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
  // 取得できたリポだけで作り直す。1 つも残らないなら出さない
  const fetched = fetchFailed ? selected.filter((r) => !fetchFailed.repos.includes(r)) : [];
  const createWithoutFailed = () => {
    // 押したボタンは Banner ごと消える。「作る」は作っている間は押せずフォーカスを持てないので、指示の欄へ移す
    messageRef.current?.focus();
    select(fetched);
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
        <div className="flex flex-col gap-2">
          {candidates.length > 0 ? (
            <CheckboxGroup
              label="リポ"
              options={candidates.map((r) => ({ value: r, label: r }))}
              value={selected.filter((r) => candidates.includes(r))}
              onValueChange={(next) => selectWithin(candidates, next)}
              disabled={locked}
            />
          ) : (
            <p className="m-0 text-xs text-ink-sub">このワークスペースにはまだリポの候補がありません。下で探して足してください。</p>
          )}
          <GhqSearch
            query={query}
            onQueryChange={setQuery}
            exclude={candidates}
            selected={selected}
            onSelectWithin={selectWithin}
            disabled={locked}
            inputRef={searchRef}
          />
        </div>
        {selected.length > 0 && (
          <RemovableList
            label="選んだリポ"
            items={selected.map((repo) => ({
              value: repo,
              label: repo,
              detail: bases[repo] && (
                <BaseChoiceField
                  choice={bases[repo]}
                  error={needBase?.repo === repo ? needBase.message : undefined}
                  onChange={(base) => chooseBase(repo, base)}
                  disabled={locked}
                />
              ),
            }))}
            onRemove={remove}
            disabled={locked}
          />
        )}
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
          <div role="alert">
            <Banner
              tone="danger"
              action={
                fetched.length > 0 && (
                  <Button variant="secondary" size="sm" disabled={!canCreate(fetched)} onClick={createWithoutFailed}>
                    外して作る
                  </Button>
                )
              }
            >
              <p className="m-0">次のリポを取得できませんでした</p>
              <ul role="list" className="m-0 list-none p-0">
                {fetchFailures(fetchFailed).map(({ repo, reason }) => (
                  <li key={repo} className="break-words">
                    {reason ? `${repo}（${reason}）` : repo}
                  </li>
                ))}
              </ul>
            </Banner>
          </div>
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

// need_base で聞かれたリポの、元にするブランチの欄。候補があれば選び、無ければ書く。いま聞かれているリポには理由を出す
function BaseChoiceField({
  choice,
  error,
  onChange,
  disabled,
}: {
  choice: BaseChoice;
  error?: string;
  onChange: (base: string) => void;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      {error && (
        <p role="alert" className="m-0 text-xs text-danger">
          {error}
        </p>
      )}
      {choice.candidates.length > 0 ? (
        <RadioGroup
          label="元にするブランチ"
          options={choice.candidates.map((c) => ({ value: c, label: c }))}
          value={choice.base}
          onValueChange={onChange}
          disabled={disabled}
        />
      ) : (
        <TextField
          label="元にするブランチ"
          autoComplete="off"
          spellCheck={false}
          value={choice.base}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
        />
      )}
    </div>
  );
}

// fetch_failed の文(「…: <リポ>（<理由>）, <リポ>（<理由>）」。Go の FetchFailedError)から、repos の順にリポごとの理由を取り出す。
// 理由に読点が入っても切らないよう、次のリポの「<リポ>（」の手前までを 1 つの理由にする
function fetchFailures(e: ApiError): { repo: string; reason: string }[] {
  const starts = e.repos.map((r) => e.message.indexOf(`${r}（`));
  return e.repos.map((repo, i) => {
    const start = starts[i];
    if (start < 0) return { repo, reason: "" };
    const next = starts.slice(i + 1).find((s) => s > start) ?? e.message.length;
    const part = e.message.slice(start + repo.length + 1, next).replace(/, $/, "");
    return { repo, reason: part.replace(/）$/, "") };
  });
}

// ghq が持つリポ全体から探して選んだ一覧に足す。探す文字を入れたときだけ結果を出す
function GhqSearch({
  query,
  onQueryChange,
  exclude,
  selected,
  onSelectWithin,
  disabled,
  inputRef,
}: {
  query: string;
  onQueryChange: (query: string) => void;
  exclude: string[];
  selected: string[];
  onSelectWithin: (options: string[], next: string[]) => void;
  disabled: boolean;
  inputRef: Ref<HTMLInputElement>;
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
          <CheckboxGroup
            label="見つかったリポ"
            options={found.map((r) => ({ value: r, label: r }))}
            value={selected.filter((r) => found.includes(r))}
            onValueChange={(next) => onSelectWithin(found, next)}
            disabled={disabled}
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
        // 探す文字を入れて Enter を押しても、タスクを作らない
        onKeyDown={(e) => {
          if (e.key === "Enter") e.preventDefault();
        }}
        disabled={disabled}
        ref={inputRef}
      />
      {result}
    </>
  );
}
