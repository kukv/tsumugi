import { Archive, FilePen, FileText, Pencil, Plus, Shield, ShieldCheck, ShieldOff } from "lucide-react";
import { type ReactElement, type ReactNode, useId, useState } from "react";
import type { MachineView, WorkspaceView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { isLocal, isOnline, machineName, machineStateLabel, versionGap } from "../../app/machines";
import { keyLabel } from "../../app/platform";
import { Popover, PopoverItem, PopoverSeparator } from "../../ui/Popover";
import { TextField } from "../../ui/TextField";
import { WorkspaceBadge } from "../../ui/WorkspaceBadge";
import type { MachineTree, MachineWorkspaces } from "./useTree";
import { workspaceColors, workspaceWaiting } from "./workspaceOrder";

// ⌘1〜⌘5 で移れる数。Shell のショートカットと揃える
export const shortcutCount = 5;

type RowsProps = {
  // PC ごとのワークスペース。バックエンドが返す順のまま並べる(切り替えても ⌘1〜⌘5 の行き先を変えない)。
  // tree は、読み込めなかった PC を見出しに出すのに使う
  machines: (MachineWorkspaces & { tree?: Pick<MachineTree["tree"], "data" | "isError"> })[];
  // 触っている PC(useApp の machine)で選んでいるワークスペース
  current: WorkspaceView | null;
  onPick: (machine: string, name: string) => void;
};

type Props = RowsProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactElement;
  onNew: () => void;
  onClose: (name: string) => void;
  onEditPolicy: (name: string) => void;
  onOpenPolicy: (name: string) => void;
  onToggleSpecReview: (name: string, on: boolean) => void;
  onToggleSandbox: (name: string, on: boolean) => void;
  onRename: (name: string) => void;
};

// ワークスペースの切り替え(⌘O)。PC が 2 台以上なら、PC ごとの見出しを付ける。作成と、選んでいるワークスペースの名前の変更・方針・spec の承認とサンドボックスの切り替え・閉じる操作も入れる
export function WorkspaceMenu({
  machines,
  current,
  open,
  onOpenChange,
  trigger,
  onPick,
  onNew,
  onClose,
  onEditPolicy,
  onOpenPolicy,
  onToggleSpecReview,
  onToggleSandbox,
  onRename,
}: Props) {
  const { platform, machine, online } = useApp();
  const local = isLocal(machine);
  // Windows の claude はサンドボックスに対応していないので、切り替えさせない
  const noSandbox = local && platform === "windows";
  // ほかの PC のサンドボックスは、その PC の画面でしか変えられない(遠くから外させない)。手元の Windows の中の WSL は、この PC のうち
  const ownWsl = platform === "windows" && machine.kind === "wsl" && machine.via === "";
  return (
    <Popover label="ワークスペース" width={280} trigger={trigger} open={open} onOpenChange={onOpenChange}>
      <Rows machines={machines} current={current} onPick={onPick} />
      <PopoverSeparator />
      <PopoverItem icon={Plus} onSelect={onNew}>
        新しいワークスペース
      </PopoverItem>
      {current && (
        <>
          <PopoverItem icon={Pencil} disabled={!online} onSelect={() => onRename(current.name)}>
            名前を変更
          </PopoverItem>
          <PopoverItem icon={FilePen} disabled={!online} onSelect={() => onEditPolicy(current.name)}>
            方針を編集
          </PopoverItem>
          {/* 既定のアプリはその PC の画面に開くので、手元以外では出さない */}
          {local && (
            <PopoverItem icon={FileText} onSelect={() => onOpenPolicy(current.name)}>
              方針を開く
            </PopoverItem>
          )}
          <PopoverItem
            icon={ShieldCheck}
            disabled={!online}
            pressed={current.specReview}
            onSelect={() => onToggleSpecReview(current.name, !current.specReview)}
          >
            {current.specReview ? "spec の承認: オン" : "spec の承認: オフ"}
          </PopoverItem>
          {(local || ownWsl) && (
            <PopoverItem
              icon={noSandbox ? ShieldOff : Shield}
              disabled={noSandbox || !online}
              pressed={noSandbox ? undefined : current.sandbox}
              onSelect={() => onToggleSandbox(current.name, !current.sandbox)}
            >
              {noSandbox ? "サンドボックスなし" : current.sandbox ? "サンドボックス: オン" : "サンドボックス: オフ"}
            </PopoverItem>
          )}
          <PopoverItem icon={Archive} disabled={!online} onSelect={() => onClose(current.name)}>
            {current.title} を削除
          </PopoverItem>
        </>
      )}
    </Popover>
  );
}

// 開いているあいだだけ描くので、絞り込みの文字は開き直すと空に戻る
function Rows({ machines, current, onPick }: RowsProps) {
  const { platform, machine: currentMachine } = useApp();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  // 色と ⌘ の番号は PC をまたいだ通しで、絞り込んでも元の並びのまま
  const all = machines.flatMap(({ machine, workspaces }) => workspaces.map((workspace) => ({ machine, workspace })));
  // 名前を変えても色が変わらないよう、作ったときの名前で決める
  const colors = workspaceColors(all.map(({ workspace }) => workspace.name));
  const rows = all
    .map((row, index) => ({ ...row, index }))
    .filter(({ workspace }) => workspace.title.toLowerCase().includes(needle));
  const rowsOf = (id: string) =>
    rows
      .filter(({ machine }) => machine.id === id)
      .map(({ machine, workspace, index }) => {
        // 切れている PC の件数は古いので出さない(対応待ちの一覧と同じ)
        const waiting = isOnline(machine) ? workspaceWaiting(workspace) : 0;
        return (
          <PopoverItem
            key={workspace.name}
            current={machine.id === currentMachine.id && workspace.name === current?.name}
            onSelect={() => onPick(machine.id, workspace.name)}
          >
            {/* 読み上げの名前が続かないよう間を空ける(flex なので見た目は変わらない) */}
            <span className="flex h-10 items-center gap-2.5">
              <WorkspaceBadge name={workspace.title} colorIndex={colors[index]} />
              <span title={workspace.dir} className="min-w-0 flex-1 truncate">
                {workspace.title}
              </span>{" "}
              {waiting > 0 && <span className="text-2xs font-medium text-waiting">対応待ち {waiting}</span>}{" "}
              {index < shortcutCount && (
                <kbd className="font-sans text-2xs text-ink-sub">{keyLabel(platform, String(index + 1))}</kbd>
              )}
            </span>
          </PopoverItem>
        );
      });
  return (
    <>
      {all.length > shortcutCount && (
        <div className="shrink-0 px-2 pt-1 pb-2">
          <TextField
            label="絞り込み"
            data-autofocus
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}
      {machines.length === 1
        ? rowsOf(machines[0].machine.id)
        : machines.map(({ machine, tree }) => {
            const own = rowsOf(machine.id);
            if (own.length === 0 && needle !== "") return null;
            return (
              <MachineSection
                key={machine.id}
                machine={machine}
                local={machines[0].machine}
                failed={tree !== undefined && tree.isError && tree.data === undefined}
              >
                {own}
              </MachineSection>
            );
          })}
      {rows.length === 0 && needle !== "" && <p className="m-0 px-2 py-2 text-ink-sub">見つかりません</p>}
    </>
  );
}

// 1 台の PC の見出しと行。つながっていないか、読み込めなければ見出しの右に出す
function MachineSection({
  machine,
  local,
  failed,
  children,
}: {
  machine: MachineView;
  local: MachineView;
  failed: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const state = isOnline(machine) ? (failed ? "読み込めません" : "") : machineStateLabel(machine.state);
  const gap = versionGap(local, machine);
  return (
    <div role="group" aria-labelledby={id} className="flex shrink-0 flex-col">
      <p className="m-0 flex items-baseline gap-2 px-2 pt-2 pb-1 text-2xs text-ink-sub">
        <span id={id} title={machineName(machine)} className="min-w-0 flex-1 truncate font-semibold">
          {machineName(machine)}
        </span>{" "}
        {state && <span className="shrink-0">{state}</span>}
      </p>
      {gap && <p className="m-0 px-2 pb-1 text-2xs text-ink-sub">{gap}</p>}
      {children}
    </div>
  );
}
