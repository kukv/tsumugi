import { Archive, FilePen, FileText, Pencil, Plus, Settings, Shield, ShieldCheck, ShieldOff } from "lucide-react";
import { type ReactElement, useState } from "react";
import type { WorkspaceView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { keyLabel } from "../../app/platform";
import { Popover, PopoverItem, PopoverSeparator } from "../../ui/Popover";
import { TextField } from "../../ui/TextField";
import { WorkspaceBadge } from "../../ui/WorkspaceBadge";
import { workspaceColors, workspaceWaiting } from "./workspaceOrder";

// ⌘1〜⌘5 で移れる数。Shell のショートカットと揃える
export const shortcutCount = 5;

type RowsProps = {
  // バックエンドが返す順のまま並べる(切り替えても ⌘1〜⌘5 の行き先を変えない)
  workspaces: WorkspaceView[];
  current: WorkspaceView | null;
  onPick: (name: string) => void;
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
  onOpenSettings: (name: string) => void;
};

// ワークスペースの切り替え(⌘O)。作成と、選んでいるワークスペースの名前の変更・方針・spec の承認とサンドボックスの切り替え・閉じる操作も入れる
export function WorkspaceMenu({
  workspaces,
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
  onOpenSettings,
}: Props) {
  const { platform } = useApp();
  // Windows の claude はサンドボックスに対応していないので、切り替えさせない
  const noSandbox = platform === "windows";
  return (
    <Popover label="ワークスペース" width={280} trigger={trigger} open={open} onOpenChange={onOpenChange}>
      <Rows workspaces={workspaces} current={current} onPick={onPick} />
      <PopoverSeparator />
      <PopoverItem icon={Plus} onSelect={onNew}>
        新しいワークスペース
      </PopoverItem>
      {current && (
        <>
          <PopoverItem icon={Pencil} onSelect={() => onRename(current.name)}>
            名前を変更
          </PopoverItem>
          <PopoverItem icon={FilePen} onSelect={() => onEditPolicy(current.name)}>
            方針を編集
          </PopoverItem>
          <PopoverItem icon={FileText} onSelect={() => onOpenPolicy(current.name)}>
            方針を開く
          </PopoverItem>
          <PopoverItem
            icon={ShieldCheck}
            pressed={current.specReview}
            onSelect={() => onToggleSpecReview(current.name, !current.specReview)}
          >
            {current.specReview ? "spec の承認: オン" : "spec の承認: オフ"}
          </PopoverItem>
          <PopoverItem
            icon={noSandbox ? ShieldOff : Shield}
            disabled={noSandbox}
            pressed={noSandbox ? undefined : current.sandbox}
            onSelect={() => onToggleSandbox(current.name, !current.sandbox)}
          >
            {noSandbox ? "サンドボックスなし" : current.sandbox ? "サンドボックス: オン" : "サンドボックス: オフ"}
          </PopoverItem>
          <PopoverItem icon={Settings} onSelect={() => onOpenSettings(current.name)}>
            ワークスペースの設定
          </PopoverItem>
          <PopoverItem icon={Archive} onSelect={() => onClose(current.name)}>
            {current.title} を削除
          </PopoverItem>
        </>
      )}
    </Popover>
  );
}

// 開いているあいだだけ描くので、絞り込みの文字は開き直すと空に戻る
function Rows({ workspaces, current, onPick }: RowsProps) {
  const { platform } = useApp();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  // 名前を変えても色が変わらないよう、作ったときの名前で決める
  const colors = workspaceColors(workspaces.map((w) => w.name));
  // 絞り込んでも、色と ⌘ の番号は元の並びのまま
  const rows = workspaces
    .map((workspace, index) => ({ workspace, index }))
    .filter(({ workspace }) => workspace.title.toLowerCase().includes(needle));
  return (
    <>
      {workspaces.length > shortcutCount && (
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
      {rows.map(({ workspace, index }) => {
        const waiting = workspaceWaiting(workspace);
        return (
          <PopoverItem
            key={workspace.name}
            current={workspace.name === current?.name}
            onSelect={() => onPick(workspace.name)}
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
      })}
      {rows.length === 0 && needle !== "" && <p className="m-0 px-2 py-2 text-ink-sub">見つかりません</p>}
    </>
  );
}
