import { useQuery } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useState } from "react";
import type { ApiError } from "../../api/client";
import { errorMessage } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { CheckboxGroup } from "../../ui/CheckboxGroup";
import { RadioGroup } from "../../ui/RadioGroup";
import { RemovableList } from "../../ui/RemovableList";
import { Spinner } from "../../ui/Spinner";
import { TextField } from "../../ui/TextField";
import type { useRepoSelection } from "./useRepoSelection";

// 探したリポを並べる上限
const searchLimit = 20;

// need_base で聞かれたリポの、元にするブランチの候補(無ければ書いてもらう)と選んだもの
export type BaseChoice = { candidates: string[]; base: string };

type Props = {
  label: string;
  // チェックで選ぶリポの候補
  candidates: string[];
  // 候補にも ghq の検索にも出さないリポ
  exclude: string[];
  selection: ReturnType<typeof useRepoSelection>;
  // need_base で聞かれているとき。そのリポの行に理由を出す
  needBase: ApiError | null;
  disabled: boolean;
  // 探す欄。最後のリポを外すときにフォーカスを移すので、ref オブジェクトで受ける
  searchRef: RefObject<HTMLInputElement | null>;
  // 候補が無いときの案内
  emptyHint: string;
};

// リポを選ぶ。候補のチェック、ghq の検索、選んだ一覧(need_base のブランチつき)
export function RepoPicker({
  label,
  candidates,
  exclude,
  selection,
  needBase,
  disabled,
  searchRef,
  emptyHint,
}: Props) {
  const { selected, bases, selectWithin, remove, chooseBase } = selection;
  const [query, setQuery] = useState("");
  const shown = candidates.filter((r) => !exclude.includes(r));
  const removeRepo = (repo: string) => {
    // 一覧が消えるので、ボタンが消える前に探す欄へ移す。ほかの行が残るときは一覧が次の行へ移す
    if (selected.length === 1) searchRef.current?.focus();
    remove(repo);
  };
  return (
    <>
      <div className="flex flex-col gap-2">
        {shown.length > 0 ? (
          <CheckboxGroup
            label={label}
            options={shown.map((r) => ({ value: r, label: r }))}
            value={selected.filter((r) => shown.includes(r))}
            onValueChange={(next) => selectWithin(shown, next)}
            disabled={disabled}
          />
        ) : (
          <p className="m-0 text-xs text-ink-sub">{emptyHint}</p>
        )}
        <GhqSearch
          query={query}
          onQueryChange={setQuery}
          exclude={[...shown, ...exclude]}
          selected={selected}
          onSelectWithin={selectWithin}
          disabled={disabled}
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
                disabled={disabled}
              />
            ),
          }))}
          onRemove={removeRepo}
          disabled={disabled}
        />
      )}
    </>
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
        <p className="m-0">取得できなかったリポがあります</p>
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
  inputRef: RefObject<HTMLInputElement | null>;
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
        // 探す文字を入れて Enter を押しても、フォームを送らない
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
