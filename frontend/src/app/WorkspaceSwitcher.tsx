import { type RefObject, useState } from "react";
import type { WorkspaceView } from "../api/client";
import { shortcutCount, workspaceColors, workspaceWaiting } from "../features/workspace/workspaceOrder";
import { noDrag } from "../ui/drag";
import { Popover, PopoverItem } from "../ui/Popover";
import { TextField } from "../ui/TextField";
import { WorkspaceBadge } from "../ui/WorkspaceBadge";
import { useApp } from "./AppProviders";
import { keyLabel } from "./platform";

type Props = {
  // バックエンドが返す順のまま並べる(切り替えても ⌘1〜⌘5 の行き先を変えない)
  workspaces: WorkspaceView[];
  current: WorkspaceView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (name: string) => void;
  buttonRef: RefObject<HTMLButtonElement>;
};

// 一覧を閉じている間の、今のワークスペースのアイコン。押すと切り替えのメニューが出る
export function WorkspaceSwitcher({ workspaces, current, open, onOpenChange, onPick, buttonRef }: Props) {
  const color = workspaceColors(workspaces.map((w) => w.name))[workspaces.indexOf(current)];
  return (
    <Popover
      label="ワークスペース"
      width={280}
      open={open}
      onOpenChange={onOpenChange}
      trigger={
        <button
          ref={buttonRef}
          type="button"
          title={current.title}
          style={noDrag}
          className="ml-1 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent-ink"
        >
          <WorkspaceBadge name={current.title} colorIndex={color} />
          <span className="sr-only">ワークスペース {current.title}</span>
        </button>
      }
    >
      <Rows workspaces={workspaces} current={current} onPick={onPick} />
    </Popover>
  );
}

// 開いているあいだだけ描くので、絞り込みの文字は開き直すと空に戻る
function Rows({ workspaces, current, onPick }: Pick<Props, "workspaces" | "current" | "onPick">) {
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
            current={workspace.name === current.name}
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
