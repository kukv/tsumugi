import { cx } from "./cx";

type Props = {
  name: string;
  colorIndex: number;
  selected: boolean;
  waiting: boolean;
  onClick: () => void;
};

// Tailwind は動的なクラス名を拾えないので、6 色を完全な名前で並べる
const colors = ["bg-ws-0", "bg-ws-1", "bg-ws-2", "bg-ws-3", "bg-ws-4", "bg-ws-5"];

// ワークスペースの頭文字の角丸四角。選択中は輪、返事待ちは右上の点で示す
export function WorkspaceIcon({ name, colorIndex, selected, waiting, onClick }: Props) {
  return (
    <button
      type="button"
      aria-label={waiting ? `${name}(返事待ちあり)` : name}
      aria-pressed={selected}
      onClick={onClick}
      className={cx(
        "relative flex size-[30px] shrink-0 cursor-pointer items-center justify-center rounded-control border-0 text-ui font-bold text-on-accent outline-none focus-visible:ring-2 focus-visible:ring-accent-ink focus-visible:ring-offset-0",
        colors[((colorIndex % colors.length) + colors.length) % colors.length],
        selected ? "ring-2 ring-ink ring-offset-2 ring-offset-ground" : "hover:ring-2 hover:ring-line",
      )}
    >
      <span aria-hidden="true">{[...name][0]?.toUpperCase()}</span>
      {waiting && (
        <span aria-hidden="true" className="absolute -top-1 -right-1 size-2.5 rounded-full border-2 border-ground bg-waiting" />
      )}
    </button>
  );
}
