import { ChevronsUpDown } from "lucide-react";
import type { RefObject } from "react";
import type { WorkspaceView } from "../api/client";
import type { MachineTree } from "../features/workspace/useTree";
import { useWorkspaceActions } from "../features/workspace/useWorkspaceActions";
import { WorkspaceMenu } from "../features/workspace/WorkspaceMenu";
import { workspaceColors } from "../features/workspace/workspaceOrder";
import { cx } from "../ui/cx";
import { noDrag } from "../ui/drag";
import { WorkspaceBadge } from "../ui/WorkspaceBadge";
import { useApp } from "./AppProviders";
import { isLocal, machineName } from "./machines";
import { keyLabel } from "./platform";
import type { DialogTarget } from "./useShellDialog";

type Props = {
  machines: MachineTree[];
  // 触っている PC で選んでいるワークスペース。その PC に無いか、まだ読めていなければ null
  current: WorkspaceView | null;
  // 上端のボタンの列に置くときは、アイコンだけにする
  compact: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (machine: string, name: string) => void;
  onOpenDialog: (target: DialogTarget) => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
};

const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-accent-ink";

// ワークスペース名のボタンと、押して出るメニュー。手元以外の PC では、名前の下に PC の名前も出す
export function WorkspaceSwitcher({
  machines,
  current,
  compact,
  open,
  onOpenChange,
  onPick,
  onOpenDialog,
  buttonRef,
}: Props) {
  const { platform, machine } = useApp();
  const { openPolicy, setSpecReview, setSandbox } = useWorkspaceActions();
  const workspaces = machines.flatMap((m) => m.workspaces);
  const name = machineName(machine);
  const title = current?.title ?? name;
  const color = current && workspaceColors(workspaces.map((w) => w.name))[workspaces.indexOf(current)];
  const badge = <WorkspaceBadge name={title} colorIndex={color ?? 0} />;
  const owner = current && !isLocal(machine) ? name : "";
  const props = {
    ref: buttonRef,
    type: "button",
    title: `${owner === "" ? title : `${title}（${owner}）`} ${keyLabel(platform, "O")}`,
  } as const;
  return (
    <WorkspaceMenu
      machines={machines}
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
      onRename={(name) => onOpenDialog({ kind: "renameWorkspace", name })}
      trigger={
        compact ? (
          <button {...props} style={noDrag} className={cx("ml-1 rounded-md", focusRing)}>
            {badge}
            <span className="sr-only">
              ワークスペース {title}
              {owner && ` ${owner}`}
            </span>
          </button>
        ) : (
          <button
            {...props}
            className={cx(
              owner ? "h-12" : "h-10",
              "flex w-full items-center gap-2.5 rounded-control px-2 text-left hover:bg-hover",
              focusRing,
            )}
          >
            {badge}
            <span className="sr-only">ワークスペース</span>{" "}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm font-semibold">{title}</span>
              {owner && (
                <>
                  {" "}
                  <span className="truncate text-2xs text-ink-sub">{owner}</span>
                </>
              )}
            </span>
            <ChevronsUpDown aria-hidden="true" className="size-3.5 text-ink-sub" strokeWidth={2} />
          </button>
        )
      }
    />
  );
}
