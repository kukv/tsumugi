import { useQueries } from "@tanstack/react-query";
import { Archive, Folder, ListTodo, MonitorSmartphone, Search } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { WorkspaceView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { cx } from "../../ui/cx";
import { Dialog } from "../../ui/Dialog";
import { isComposing } from "../../ui/keys";
import { WorkspaceBadge } from "../../ui/WorkspaceBadge";
import { useRemoteStatus } from "../remote/useRemote";
import { remoteTasksQuery } from "../remote/useRemoteTasks";
import { type SearchResult, search } from "./search";
import { workspaceColors } from "./workspaceOrder";

type Props = {
  workspaces: WorkspaceView[];
  // リモート接続の設定がオンか。オフでは相手のタスクを問い合わせない
  remote: boolean;
  onClose: () => void;
  // 選んだら呼ぶ。閉じるのはこのあと
  onPick: (result: SearchResult) => void;
  // 閉じたあとのフォーカス。preventDefault したら、開く前の場所へ戻さない
  onCloseAutoFocus?: (event: Event) => void;
};

const icons = { group: Folder, task: ListTodo, archived: Archive, remote: MonitorSmartphone };

// ワークスペース、グループ、タスク、相手の PC のタスクを名前で探して開く。開いているあいだだけ描く
export function SearchDialog({ workspaces, remote, onClose, onPick, onCloseAutoFocus }: Props) {
  const { api } = useApp();
  const status = useRemoteStatus({ enabled: remote });
  const peers = remote ? (status.data?.peers.filter((p) => p.connected && p.canListTasks) ?? []) : [];
  const lists = useQueries({ queries: peers.map((peer) => remoteTasksQuery(api, peer)) });
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const results = search(
    workspaces,
    peers.map((p, i) => ({ peerId: p.id, peerName: p.name, workspaces: lists[i]?.data ?? [] })),
    query,
  );
  // 取り直しで減っても、はみ出さない
  const current = Math.min(active, results.length - 1);
  const colors = workspaceColors(workspaces.map((w) => w.name));
  const id = useId();
  const optionId = (i: number) => `${id}-${i}`;
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current?.children[current]?.scrollIntoView?.({ block: "nearest" });
  }, [current]);

  const pick = (result: SearchResult) => {
    onPick(result);
    onClose();
  };
  const move = (step: number) => {
    if (results.length > 0) setActive((current + step + results.length) % results.length);
  };

  return (
    <Dialog palette open onOpenChange={onClose} title="検索" onCloseAutoFocus={onCloseAutoFocus}>
      <div className="flex h-11 shrink-0 items-center gap-2 px-3.5">
        <Search aria-hidden="true" className="size-4 shrink-0 text-ink-sub" strokeWidth={1.8} />
        <input
          data-autofocus
          role="combobox"
          aria-label="検索"
          aria-expanded={results.length > 0}
          aria-controls={id}
          aria-activedescendant={current >= 0 ? optionId(current) : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder="ワークスペース、グループ、タスクの名前"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (isComposing(e.nativeEvent)) return;
            if (e.key === "ArrowDown") move(1);
            else if (e.key === "ArrowUp") move(-1);
            else if (e.key === "Enter") {
              const result = results[current];
              if (result) pick(result);
            } else return;
            e.preventDefault();
          }}
          className="min-w-0 flex-1 bg-transparent text-ui text-ink outline-none placeholder:text-ink-sub"
        />
      </div>
      <ul
        ref={list}
        id={id}
        role="listbox"
        aria-label="検索結果"
        className={cx(
          "m-0 min-h-0 list-none overflow-y-auto p-1",
          results.length > 0 ? "border-t border-line" : "hidden",
        )}
      >
        {results.map((result, i) => {
          const Icon = result.kind === "workspace" ? null : icons[result.kind];
          const index =
            result.kind === "workspace" ? workspaces.findIndex((w) => w.name === result.workspace) : undefined;
          return (
            <li
              key={result.key}
              id={optionId(i)}
              role="option"
              aria-selected={i === current}
              onMouseMove={() => setActive(i)}
              // 探す欄のフォーカスを残す
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(result)}
              className={cx(
                "flex h-8 cursor-default items-center gap-2 rounded-control px-2",
                i === current && "bg-selected [--color-ink-sub:var(--color-ink)]",
              )}
            >
              {Icon ? (
                <span className="flex w-[22px] shrink-0 justify-center text-ink-sub">
                  <Icon aria-hidden="true" className="size-4" strokeWidth={1.8} />
                </span>
              ) : (
                <WorkspaceBadge name={result.title} colorIndex={colors[index ?? 0]} />
              )}
              <span className="min-w-0 flex-1 truncate">{result.title}</span>{" "}
              <span title={result.place} className="max-w-[45%] shrink-0 truncate text-2xs text-ink-sub">
                {result.place}
              </span>
            </li>
          );
        })}
      </ul>
      {query.trim() !== "" && results.length === 0 && !lists.some((l) => l.isFetching) && (
        <p role="status" className="m-0 border-t border-line px-3.5 py-2 text-ink-sub">
          見つかりません
        </p>
      )}
    </Dialog>
  );
}
