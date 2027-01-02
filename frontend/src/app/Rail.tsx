import { type LucideIcon, MonitorSmartphone, Settings } from "lucide-react";
import { cx } from "../ui/cx";
import { drag, noDrag } from "../ui/drag";

// 一覧の中身の切り替え
export type RailView = "tasks" | "waiting";
export type RailItem = { view: RailView; label: string; icon: LucideIcon; badge?: number };

type Props = {
  items: RailItem[];
  current: RailView;
  // 信号ボタンが重なる分、上端を空ける
  lowered: boolean;
  // 隣の一覧との間に縦の線を引くか
  divided: boolean;
  onSelect: (view: RailView) => void;
  onSettings: () => void;
  // リモート接続の設定がオンのときだけ渡す
  remote?: { connected: number; onOpen: () => void };
};

// 左端の機能の列。項目を足せば、一覧に出すものが増える
export function Rail({ items, current, lowered, divided, onSelect, onSettings, remote }: Props) {
  const connected = remote?.connected ?? 0;
  const note = connected === 0 ? "" : connected === 1 ? " 接続中" : ` ${connected} 台接続中`;
  return (
    <div
      role="group"
      aria-label="機能"
      style={drag}
      // 枠の余白の分だけ上下に伸ばす。右の縦の線は、会話の見出しの下の横線の高さ(余白 6px + 見出し 44px の下端の 1px)から窓の下端まで引く
      className={cx(
        "relative -my-1.5 flex w-[84px] shrink-0 flex-col items-center gap-1 pb-2.5",
        divided &&
          "after:pointer-events-none after:absolute after:top-[49px] after:right-0 after:bottom-0 after:w-px after:bg-line",
        lowered ? "pt-[58px]" : "pt-[18px]",
      )}
    >
      {items.map((item) => (
        <RailButton
          key={item.view}
          icon={item.icon}
          label={item.label}
          name={item.badge ? `${item.label} ${item.badge} 件` : item.label}
          badge={item.badge}
          pressed={current === item.view}
          onClick={() => onSelect(item.view)}
        />
      ))}
      <div className="flex-1" />
      {remote && (
        <RailButton
          icon={MonitorSmartphone}
          label="リモート"
          name={`リモート接続${note}`}
          badge={connected}
          tone="done"
          onClick={remote.onOpen}
        />
      )}
      <RailButton icon={Settings} label="設定" name="設定" onClick={onSettings} />
    </div>
  );
}

function RailButton({
  icon: Icon,
  label,
  name,
  badge = 0,
  tone = "waiting",
  pressed,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  name: string;
  badge?: number;
  tone?: "waiting" | "done";
  pressed?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={name}
      aria-pressed={pressed}
      title={name}
      style={noDrag}
      onClick={(e) => {
        // macOS の WebKit は、ボタンをマウスで押してもフォーカスを当てない。ダイアログを閉じたときに戻れるよう、自分で当てる
        e.currentTarget.focus();
        onClick();
      }}
      className={cx(
        "relative flex w-13 shrink-0 flex-col items-center gap-0.5 rounded-control py-1.5 text-[10px] leading-tight outline-none hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent-ink",
        pressed ? "bg-selected font-semibold text-ink" : "text-ink-sub",
      )}
    >
      <Icon aria-hidden="true" className="size-[18px]" strokeWidth={1.7} />
      {label}
      {badge > 0 && (
        <span
          className={cx(
            "absolute top-0 right-1.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-1 text-[10px] leading-none font-bold text-ground",
            tone === "waiting" ? "bg-waiting" : "bg-done",
          )}
        >
          {badge}
        </span>
      )}
    </button>
  );
}
