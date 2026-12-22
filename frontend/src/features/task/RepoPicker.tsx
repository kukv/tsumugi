import { useQuery } from "@tanstack/react-query";
import type { RefObject } from "react";
import type { ApiError } from "../../api/client";
import { errorMessage } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { RadioGroup } from "../../ui/RadioGroup";
import { RemovableList } from "../../ui/RemovableList";
import { RepoName, SearchList } from "../../ui/SearchList";
import { TextField } from "../../ui/TextField";
import type { useRepoSelection } from "./useRepoSelection";

// need_base で聞かれたリポの、元にするブランチの候補(無ければ書いてもらう)と選んだもの
export type BaseChoice = { candidates: string[]; base: string };

type Props = {
  // 探す欄の名前
  label: string;
  // 探しても出さないリポジトリ
  exclude: string[];
  selection: ReturnType<typeof useRepoSelection>;
  // need_base で聞かれているとき。そのリポジトリの行に理由を出す
  needBase: ApiError | null;
  disabled: boolean;
  // 探す欄。最後のリポジトリを外すときにフォーカスを移すので、ref オブジェクトで受ける
  searchRef: RefObject<HTMLInputElement>;
};

// リポジトリを選ぶ。ghq が持つものから探し、選んだ一覧(need_base のブランチつき)を探す欄の上に置く
export function RepoPicker({ label, exclude, selection, needBase, disabled, searchRef }: Props) {
  const { api } = useApp();
  const repos = useQuery({ queryKey: ["ghq-repos"], queryFn: () => api.ghqRepos() });
  const { selected, bases, toggle, chooseBase } = selection;
  const removeRepo = (repo: string) => {
    // 一覧が消えるので、ボタンが消える前に探す欄へ移す。ほかの行が残るときは一覧が次の行へ移す
    if (selected.length === 1) searchRef.current?.focus();
    toggle(repo);
  };
  return (
    <SearchList
      label={label}
      placeholder={selected.length === 0 ? "名前で探す" : "ほかのリポジトリも足す"}
      options={(repos.data ?? []).filter((r) => !exclude.includes(r))}
      selected={selected}
      onToggle={toggle}
      loading={repos.isPending}
      error={repos.isError ? errorMessage(repos.error) : undefined}
      disabled={disabled}
      inputRef={searchRef}
    >
      {selected.length > 0 && (
        <RemovableList
          label="選んだリポジトリ"
          items={selected.map((repo) => ({
            value: repo,
            label: repo,
            content: <RepoName repo={repo} />,
            detail: bases[repo] && (
              <BaseChoiceField
                choice={bases[repo]}
                error={needBase?.repo === repo ? needBase.message : undefined}
                onChange={(base) => chooseBase(repo, base)}
                disabled={disabled}
              />
            ),
          }))}
          onRemove={removeRepo}
          disabled={disabled}
        />
      )}
    </SearchList>
  );
}

// fetch_failed で取得できなかったリポを、理由つきで並べる。取得できたリポが残るなら、外して作り直すボタンを出す
export function FetchFailedBanner({
  error,
  retryLabel,
  canRetry,
  onRetry,
}: {
  error: ApiError;
  retryLabel: string;
  canRetry: boolean;
  onRetry?: () => void;
}) {
  return (
    <div role="alert">
      <Banner
        tone="danger"
        action={
          onRetry && (
            <Button variant="secondary" size="sm" disabled={!canRetry} onClick={onRetry}>
              {retryLabel}
            </Button>
          )
        }
      >
        <p className="m-0">取得できなかったリポジトリがあります</p>
        <ul role="list" className="m-0 list-none p-0">
          {error.repos.map((repo, i) => (
            <li key={repo} className="break-words">
              {error.reasons[i] ? `${repo}（${error.reasons[i]}）` : repo}
            </li>
          ))}
        </ul>
      </Banner>
    </div>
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
