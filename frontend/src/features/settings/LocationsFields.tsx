import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
import { FolderOpen } from "lucide-react";
import { useId, useState } from "react";
import { errorMessage, type LocationView } from "../../api/client";
import { type AppContext, useApp } from "../../app/AppProviders";
import { isLocal } from "../../app/machines";
import { Button } from "../../ui/Button";
import { ErrorText } from "../../ui/ErrorText";
import { isComposing } from "../../ui/keys";
import { RemovableList } from "../../ui/RemovableList";
import { Spinner } from "../../ui/Spinner";
import { TextField } from "../../ui/TextField";

// リポジトリの置き場所(1 つ以上)とワークスペースの置き場所(1 つ)。どれも絶対パス
export type Locations = { repoRoots: string[]; workspaceRoot: string };

// フォルダを調べた結果。同じフォルダは同じキーで覚え、初回の設定画面と設定のダイアログで共有する
function locationQuery({ api, keys }: Pick<AppContext, "api" | "keys">, path: string) {
  return { queryKey: keys.location(path), queryFn: () => api.checkLocation(path) };
}

function useRepoRootChecks(roots: string[]) {
  const app = useApp();
  return useQueries({ queries: roots.map((path) => locationQuery(app, path)) });
}

function useWorkspaceRootCheck(workspaceRoot: string) {
  const app = useApp();
  const path = workspaceRoot.trim();
  return useQuery({ ...locationQuery(app, path), enabled: path !== "" });
}

// 置き場所が決まって始められるか(「始める」「保存」を押せるか)。調べ終えた値で決める。
// パスの形はバックエンドでも検証するが、リポジトリの数はこの画面だけで確かめる(バックエンドは見ない)。
// 全部の置き場所を合わせて 1 つもリポジトリが無いか、ワークスペースの置き場所の中にリポジトリがあれば始められない
export function useLocationsReady(value: Locations): boolean {
  const roots = useRepoRootChecks(value.repoRoots);
  const workspace = useWorkspaceRootCheck(value.workspaceRoot);
  const repos = roots.reduce((n, check) => n + (check.data?.repos ?? 0), 0);
  return workspace.isSuccess && workspace.data.repos === 0 && roots.every((check) => check.isSuccess) && repos > 0;
}

// 置き場所の行の右に出す、見つかったリポジトリの数
function RepoCount({ check }: { check: { data?: LocationView; error: unknown; isError: boolean } }) {
  if (check.isError) return <span className="shrink-0 text-2xs text-danger">{errorMessage(check.error)}</span>;
  if (!check.data) return <Spinner decorative className="text-ink-sub" />;
  if (!check.data.exists) return <span className="shrink-0 text-2xs text-danger">フォルダがありません</span>;
  if (check.data.repos === 0) return <span className="shrink-0 text-2xs text-danger">リポジトリがありません</span>;
  return <span className="shrink-0 text-2xs text-ink-sub tabular-nums">{`${check.data.repos} 個`}</span>;
}

type Props = {
  value: Locations;
  onChange: (next: Locations) => void;
  // リポジトリの置き場所の候補(ghq root)。あれば 1 押しで足せる。無ければ ""
  suggestion?: string;
  // ワークスペースの置き場所が無いときに「フォルダがありません。」に続ける、いつ作るかの文
  createNote: string;
  disabled?: boolean;
};

// 置き場所の欄。初回の設定画面と設定のダイアログ、置き場所の無い PC に作るワークスペースのダイアログで使う。
// フォルダは OS のダイアログで選ぶ。手元以外の PC のフォルダは選べないので、パスを入れる
export function LocationsFields({ value, onChange, suggestion = "", createNote, disabled = false }: Props) {
  const { api, machine } = useApp();
  const canPick = isLocal(machine);
  const id = useId();
  const addId = `${id}-add`;
  const roots = useRepoRootChecks(value.repoRoots);
  // ワークスペースの置き場所の打ちかけ。打つたびには調べず、欄を離れたとき(か Enter)に value へ決める
  const [draft, setDraft] = useState<string | null>(null);
  const commitDraft = () => {
    if (draft === null) return;
    setDraft(null);
    if (draft.trim() !== value.workspaceRoot) onChange({ ...value, workspaceRoot: draft.trim() });
  };
  const workspace = useWorkspaceRootCheck(value.workspaceRoot);
  // 同じフォルダを 2 回足さない(バックエンドと同じく大文字と小文字を区別しない)
  const [typed, setTyped] = useState("");
  const addTyped = () => {
    addRoot(typed.trim());
    setTyped("");
  };
  const has = (path: string) => value.repoRoots.some((r) => r.toLowerCase() === path.toLowerCase());
  const addRoot = (path: string) => {
    if (path !== "" && !has(path)) onChange({ ...value, repoRoots: [...value.repoRoots, path] });
  };
  const removeRoot = (path: string) => {
    // 一覧が消えるので、外すボタンが消える前に「置き場所を追加」へ移す。ほかの行が残るときは一覧が次の行へ移す
    if (value.repoRoots.length === 1) document.getElementById(addId)?.focus();
    onChange({ ...value, repoRoots: value.repoRoots.filter((r) => r !== path) });
  };
  // 取り消したら "" が返るので何もしない
  const pick = useMutation({
    mutationFn: async (target: "repo" | "workspace") => ({ target, path: await api.pickFolder() }),
    onSuccess: ({ target, path }) => {
      if (target === "repo") addRoot(path);
      else if (path !== "") {
        setDraft(null);
        onChange({ ...value, workspaceRoot: path });
      }
    },
  });

  // 打っている途中は、前に決めた値の結果を出さない(まだ調べていない)
  let workspaceNote: { error?: string; hint?: string } = {};
  if (draft !== null) workspaceNote = {};
  else if (workspace.isError) workspaceNote = { error: errorMessage(workspace.error) };
  else if (workspace.data && !workspace.data.exists) workspaceNote = { hint: `フォルダがありません。${createNote}` };
  // リポジトリの中をワークスペースの置き場所にすると、リポジトリがワークスペースとして取り込まれてしまう
  else if (workspace.data && workspace.data.repos > 0)
    workspaceNote = { error: "この中にリポジトリがあります。ワークスペースは別のフォルダにしてください" };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <span id={`${id}-repos`} className="text-xs font-medium text-ink">
          リポジトリの置き場所
        </span>
        {value.repoRoots.length > 0 && (
          <RemovableList
            label="リポジトリの置き場所"
            items={value.repoRoots.map((path, i) => ({
              value: path,
              label: path,
              content: (
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <span aria-hidden="true" title={path} className="min-w-0 flex-1 truncate text-ui text-ink">
                    {path}
                  </span>
                  <RepoCount check={roots[i]} />
                </span>
              ),
            }))}
            onRemove={removeRoot}
            disabled={disabled}
          />
        )}
        <div className="flex flex-wrap items-center gap-2">
          {canPick ? (
            <Button
              id={addId}
              variant="secondary"
              size="sm"
              disabled={disabled}
              aria-describedby={`${id}-repos`}
              onClick={() => pick.mutate("repo")}
            >
              置き場所を追加
            </Button>
          ) : (
            <div className="flex w-full items-end gap-2">
              <div className="min-w-0 flex-1">
                <TextField
                  id={addId}
                  label="追加するフォルダのパス"
                  autoComplete="off"
                  spellCheck={false}
                  value={typed}
                  disabled={disabled}
                  onChange={(e) => setTyped(e.target.value)}
                  onKeyDown={(e) => {
                    // Enter は足すだけにし、フォームを送らない
                    if (e.key !== "Enter" || isComposing(e.nativeEvent)) return;
                    e.preventDefault();
                    addTyped();
                  }}
                />
              </div>
              <Button variant="secondary" disabled={disabled || typed.trim() === ""} onClick={addTyped}>
                追加
              </Button>
            </div>
          )}
          {suggestion !== "" && !has(suggestion) && (
            <Button variant="ghost" size="sm" disabled={disabled} onClick={() => addRoot(suggestion)}>
              {`候補: ${suggestion}`}
            </Button>
          )}
        </div>
        {pick.isError && <ErrorText>{errorMessage(pick.error)}</ErrorText>}
      </div>
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <TextField
            label="ワークスペースの置き場所"
            autoComplete="off"
            spellCheck={false}
            value={draft ?? value.workspaceRoot}
            disabled={disabled}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitDraft}
            onKeyDown={(e) => {
              // Enter は決めるだけにし、まだ調べていない値でフォームを送らない
              if (e.key !== "Enter" || isComposing(e.nativeEvent)) return;
              e.preventDefault();
              commitDraft();
            }}
            {...workspaceNote}
          />
        </div>
        {/* 説明の文が欄の下に出ても、ボタンは欄の高さにそろえる */}
        {canPick && (
          <div className={workspaceNote.error || workspaceNote.hint ? "mb-5" : undefined}>
            <Button
              variant="secondary"
              aria-label="ワークスペースの置き場所を選択"
              disabled={disabled}
              onClick={() => pick.mutate("workspace")}
            >
              <FolderOpen aria-hidden="true" className="size-4" strokeWidth={1.8} />
              選択
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
