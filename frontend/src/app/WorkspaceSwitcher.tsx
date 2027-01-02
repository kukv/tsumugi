import { ChevronsUpDown } from "lucide-react";
import type { RefObject } from "react";
import type { WorkspaceView } from "../api/client";
import { useWorkspaceActions } from "../features/workspace/useWorkspaceActions";
import { WorkspaceMenu } from "../features/workspace/WorkspaceMenu";
import { workspaceColors } from "../features/workspace/workspaceOrder";
import { cx } from "../ui/cx";
import { noDrag } from "../ui/drag";
import { WorkspaceBadge } from "../ui/WorkspaceBadge";
import { useApp } from "./AppProviders";
import { keyLabel } from "./platform";
import type { DialogTarget } from "./useShellDialog";

type Props = {
  workspaces: WorkspaceView[];
  current: WorkspaceView;
  // 上端のボタンの列に置くときは、アイコンだけにする
  compact: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (name: string) => void;
  onOpenDialog: (target: DialogTarget) => void;
  onOpenSettings: (name: string) => void;
  buttonRef: RefObject<HTMLButtonElement>;
};

const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-accent-ink";

// ワークスペース名のボタンと、押して出るメニュー
export function WorkspaceSwitcher({
  workspaces,
  current,
  compact,
  open,
  onOpenChange,
  onPick,
  onOpenDialog,
  onOpenSettings,
  buttonRef,
}: Props) {
  const { platform } = useApp();
  const { openPolicy, setSpecReview, setSandbox } = useWorkspaceActions();
  const color = workspaceColors(workspaces.map((w) => w.name))[workspaces.indexOf(current)];
  const badge = <WorkspaceBadge name={current.title} colorIndex={color} />;
  const props = { ref: buttonRef, type: "button", title: `${current.title} ${keyLabel(platform, "O")}` } as const;
  return (
    <WorkspaceMenu
      workspaces={workspaces}
      current={current}
      open={open}
      onOpenChange={onOpenChange}
      onPick={onPick}
      onNew={() => onOpenDialog({ kind: "newWorkspace" })}
      onClose={(name) => onOpenDialog({ kind: "closeWorkspace", name })}
      onEditPolicy={(name) => onOpenDialog({ kind: "editPolicy", name })}
      onOpenPolicy={(name) => openPolicy.mutate(name)}
      onToggleSpecReview={(name, on) => setSpecReview.mutate({ name, on })}
      onToggleSandbox={(name, on) => setSandbox.mutate({ name, on })}
      onOpenSettings={onOpenSettings}
      onRename={(name) => onOpenDialog({ kind: "renameWorkspace", name })}
      trigger={
        compact ? (
          <button {...props} style={noDrag} className={cx("ml-1 rounded-md", focusRing)}>
            {badge}
            <span className="sr-only">ワークスペース {current.title}</span>
          </button>
        ) : (
          <button
            {...props}
            className={cx(
              "flex h-10 w-full items-center gap-2.5 rounded-control px-2 text-left hover:bg-hover",
              focusRing,
            )}
          >
            {badge}
            <span className="sr-only">ワークスペース</span>{" "}
            <span className="min-w-0 flex-1 truncate text-sm font-semibold">{current.title}</span>
            <ChevronsUpDown aria-hidden="true" className="size-3.5 text-ink-sub" strokeWidth={2} />
          </button>
        )
      }
    />
  );
}
