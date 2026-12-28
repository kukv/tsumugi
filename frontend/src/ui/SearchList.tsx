import { Check, FolderGit2, Search } from "lucide-react";
import { type ReactNode, type Ref, useId, useState } from "react";
import { cx } from "./cx";
import { isComposing } from "./keys";
import { Spinner } from "./Spinner";

// 打った文字に合うものを並べる上限
const limit = 20;

// 見出し(ghq/github.com/kukv/tsumugi、Windows では src\api)を、最後の「tsumugi」と残りの「ghq/github.com/kukv」に分けて見せる。
// 区切りは / と \ のどちらでもよい。見た目だけなので、名前は置く側が全体で付ける
export function RepoName({ label }: { label: string }) {
  const name = label.split(/[\\/]/).pop() ?? label;
  const rest = label.slice(0, Math.max(0, label.length - name.length - 1));
  return (
    <span aria-hidden="true" title={label} className="flex min-w-0 flex-1 items-center gap-2">
      <FolderGit2 className="size-4 shrink-0 text-ink-sub" strokeWidth={1.8} />
      <span className="min-w-0 truncate text-ui text-ink">{name}</span>
      <span className="min-w-0 flex-1 truncate text-2xs text-ink-sub">{rest}</span>
    </span>
  );
}

// 探す対象の 1 つ。value を選んだ値として渡し、label で探して見せる。problem があれば選べず、理由として出す
export type SearchOption = { value: string; label: string; problem?: string };

type Props = {
  // 探す欄の名前
  label: string;
  placeholder: string;
  // 探す対象のリポジトリ。打つまで出さない
  options: SearchOption[];
  selected: string[];
  onToggle: (value: string) => void;
  loading: boolean;
  error?: string;
  // 選び直せない間。欄はフォーカスを持てるように、disabled でなく readOnly にする
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  // 名前と探す欄の間に置くもの(選んだ一覧)
  children?: ReactNode;
};

// 検索だけでリポジトリを選ぶ欄。Enter で、まだ選んでいない先頭を選ぶ。選んだら欄を空にする
export function SearchList({
  label,
  placeholder,
  options,
  selected,
  onToggle,
  loading,
  error,
  disabled = false,
  inputRef,
  children,
}: Props) {
  const id = useId();
  const [query, setQuery] = useState("");
  // 直前に選んだ(外した)ことの読み上げ。欄を空にすると結果が消えるので、ここで伝える
  const [picked, setPicked] = useState("");
  const q = query.trim().toLowerCase();
  const matched = q === "" ? [] : options.filter((o) => o.label.toLowerCase().includes(q));
  const found = matched.slice(0, limit);
  const more = matched.length > limit;
  const pick = (option: SearchOption) => {
    if (option.problem) return;
    setPicked(
      selected.includes(option.value) ? `${option.label} の選択を解除しました` : `${option.label} を選択しました`,
    );
    setQuery("");
    onToggle(option.value);
  };
  let status = picked;
  if (q !== "") {
    if (loading) status = "読み込み中";
    else if (error) status = "";
    else if (more) status = "ほかにもあります。続けて入力すると絞り込めます";
    else status = found.length === 0 ? "見つかりません" : `${found.length} 件`;
  }
  // 見つからないときと切れているときは画面にも出す。ほかは見れば分かるので読み上げだけ
  const visible = q !== "" && !loading && !error && (found.length === 0 || more);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-ink">
        {label}
      </label>
      {children}
      <div className="overflow-hidden rounded-control border border-line bg-surface-2 focus-within:border-accent focus-within:ring-3 focus-within:ring-accent/20">
        <div className="flex h-9 items-center gap-2 px-2.5">
          <Search aria-hidden="true" className="size-4 shrink-0 text-ink-sub" strokeWidth={1.8} />
          <input
            id={id}
            ref={inputRef}
            autoComplete="off"
            spellCheck={false}
            placeholder={placeholder}
            value={query}
            readOnly={disabled}
            aria-disabled={disabled || undefined}
            onChange={(e) => {
              setQuery(e.target.value);
              setPicked("");
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              // 結果の有無や変換中かによらず、Enter でフォームを送らない
              e.preventDefault();
              if (disabled || isComposing(e.nativeEvent)) return;
              const first = found.find((o) => !o.problem && !selected.includes(o.value));
              if (first) pick(first);
            }}
            className="min-w-0 flex-1 bg-transparent text-ui text-ink outline-none placeholder:text-ink-sub read-only:text-ink-sub"
          />
          {loading && <Spinner decorative className="text-ink-sub" />}
        </div>
        {found.length > 0 && (
          <ul
            role="list"
            aria-label="検索結果"
            className="m-0 max-h-52 list-none overflow-y-auto border-t border-line p-1"
          >
            {found.map((option) => (
              <li key={option.value}>
                <button
                  type="button"
                  aria-label={option.problem ? `${option.label}（${option.problem}）` : option.label}
                  aria-pressed={option.problem ? undefined : selected.includes(option.value)}
                  // 選べないものも理由を読めるよう、フォーカスは持てるままにする
                  aria-disabled={option.problem ? true : undefined}
                  disabled={disabled}
                  onClick={() => {
                    if (option.problem) return;
                    // 結果は消えるので、探す欄へ戻す
                    document.getElementById(id)?.focus();
                    pick(option);
                  }}
                  className={cx(
                    "flex min-h-8 w-full items-center gap-2 rounded-control px-2 py-1 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-ink disabled:cursor-not-allowed disabled:opacity-50",
                    option.problem ? "cursor-not-allowed" : "hover:bg-hover",
                  )}
                >
                  <span className={cx("flex min-w-0 flex-1 flex-col", option.problem && "opacity-60")}>
                    <RepoName label={option.label} />
                    {option.problem && (
                      <span aria-hidden="true" className="pl-6 text-2xs text-ink-sub">
                        {option.problem}
                      </span>
                    )}
                  </span>
                  {!option.problem && selected.includes(option.value) && (
                    <Check aria-hidden="true" className="size-4 shrink-0 text-accent-ink" strokeWidth={2} />
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
        {q !== "" && error && (
          <p role="alert" className="m-0 border-t border-line px-3 py-2 text-xs text-danger">
            {error}
          </p>
        )}
        <p role="status" className={visible ? "m-0 border-t border-line px-3 py-2 text-xs text-ink-sub" : "sr-only"}>
          {status}
        </p>
      </div>
    </div>
  );
}
