import { type ReactNode, useCallback, useState } from "react";
import type { WorkspaceView } from "../../api/client";
import type { DialogTarget } from "../../app/useShellDialog";
import { cx } from "../../ui/cx";
import { WorkspaceBadge } from "../../ui/WorkspaceBadge";
import { workspaceColors } from "../workspace/workspaceOrder";
import { AIPage } from "./AIPage";
import { DiscardDialog } from "./DiscardDialog";
import { GeneralPage } from "./GeneralPage";
import { LocationsPage } from "./LocationsPage";
import { RemotePage } from "./RemotePage";
import { WorkspacePage } from "./WorkspacePage";

export type SettingsPage = { kind: "general" | "locations" | "ai" | "remote" } | { kind: "workspace"; name: string };

type Props = {
  page: SettingsPage;
  onPage: (p: SettingsPage) => void;
  workspaces: WorkspaceView[];
  onDirtyChange: (dirty: boolean) => void;
  onOpenDialog: (t: DialogTarget) => void;
  onOpenPolicy: (name: string) => void;
};

const categories = [
  { kind: "general", label: "全般" },
  { kind: "locations", label: "置き場所" },
  { kind: "ai", label: "AI とモデル" },
  { kind: "remote", label: "リモート接続" },
] as const;

const pageKey = (page: SettingsPage) => (page.kind === "workspace" ? `workspace:${page.name}` : page.kind);

export function SettingsView({ page, onPage, workspaces, onDirtyChange, onOpenDialog, onOpenPolicy }: Props) {
  const [dirty, setDirty] = useState(false);
  const [nextPage, setNextPage] = useState<SettingsPage | null>(null);
  const colors = workspaceColors(workspaces.map((w) => w.name));
  const workspace = page.kind === "workspace" ? workspaces.find((w) => w.name === page.name) : undefined;
  const reportDirty = useCallback(
    (changed: boolean) => {
      setDirty(changed);
      onDirtyChange(changed);
    },
    [onDirtyChange],
  );

  const categoryButton = (target: SettingsPage, children: ReactNode) => {
    const key = pageKey(target);
    const active = key === pageKey(page);
    return (
      <button
        key={key}
        type="button"
        aria-current={active ? "page" : undefined}
        className={cx(
          "flex w-full items-center gap-2 rounded-control px-2.5 py-2 text-left hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent",
          active ? "bg-hover font-semibold text-ink" : "text-ink-sub",
        )}
        onClick={(e) => {
          if (active) return;
          e.currentTarget.focus();
          if (dirty) setNextPage(target);
          else onPage(target);
        }}
      >
        {children}
      </button>
    );
  };

  let body: ReactNode;
  switch (page.kind) {
    case "general":
      body = <GeneralPage onDirtyChange={reportDirty} />;
      break;
    case "locations":
      body = <LocationsPage onDirtyChange={reportDirty} />;
      break;
    case "ai":
      body = <AIPage onDirtyChange={reportDirty} />;
      break;
    case "remote":
      body = <RemotePage onDirtyChange={reportDirty} onOpenDialog={onOpenDialog} />;
      break;
    case "workspace":
      body = workspace ? (
        <WorkspacePage
          workspace={workspace}
          onDirtyChange={reportDirty}
          onOpenDialog={onOpenDialog}
          onOpenPolicy={onOpenPolicy}
        />
      ) : (
        <p className="m-0 text-ink-sub">ワークスペースが見つかりません。</p>
      );
      break;
    default:
      page satisfies never;
  }

  return (
    <div className="flex min-h-0 flex-1 text-ui">
      <nav
        aria-label="設定の分類"
        className="w-[clamp(8.5rem,28%,13rem)] shrink-0 overflow-y-auto border-r border-line px-2 py-3"
      >
        <div className="flex flex-col gap-0.5">
          {categories.map(({ kind, label }) => categoryButton({ kind }, label))}
        </div>
        {workspaces.length > 0 && (
          <div className="mt-3 flex flex-col gap-0.5 border-t border-line pt-3">
            <h2 className="m-0 px-2.5 py-1 text-xs font-semibold text-ink-sub">ワークスペース</h2>
            {workspaces.map((w, index) =>
              categoryButton(
                { kind: "workspace", name: w.name },
                <>
                  <WorkspaceBadge name={w.title} colorIndex={colors[index]} />
                  <span className="min-w-0 wrap-break-word">{w.title}</span>
                </>,
              ),
            )}
          </div>
        )}
      </nav>
      <div key={pageKey(page)} className="min-w-0 flex-1 overflow-y-auto px-4 py-5 sm:px-7">
        <div className="mx-auto max-w-2xl">{body}</div>
      </div>
      {nextPage && (
        <DiscardDialog
          onCancel={() => setNextPage(null)}
          onDiscard={() => {
            setNextPage(null);
            onPage(nextPage);
          }}
        />
      )}
    </div>
  );
}
