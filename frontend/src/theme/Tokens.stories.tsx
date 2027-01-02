import type { Meta, StoryObj } from "@storybook/react-vite";

// 色の名前とクラス。値は index.css が正(ここには書かない)
const colors = [
  ["ground", "背景", "bg-ground"],
  ["glass", "半透明の地", "bg-glass"],
  ["surface", "面", "bg-surface"],
  ["surface-2", "面 2", "bg-surface-2"],
  ["surface-3", "面 3(浮くもの)", "bg-surface-3"],
  ["bubble", "自分の発言の地", "bg-bubble"],
  ["hover", "触れた行", "bg-hover"],
  ["line", "枠線", "bg-line"],
  ["edge", "浮くものの縁", "bg-edge"],
  ["ink", "文字", "bg-ink"],
  ["ink-sub", "弱い文字", "bg-ink-sub"],
  ["accent", "主", "bg-accent"],
  ["on-accent", "主の上の文字", "bg-on-accent"],
  ["accent-ink", "地の上の主の文字", "bg-accent-ink"],
  ["ws-0", "WS 0", "bg-ws-0"],
  ["ws-1", "WS 1", "bg-ws-1"],
  ["ws-2", "WS 2", "bg-ws-2"],
  ["ws-3", "WS 3", "bg-ws-3"],
  ["ws-4", "WS 4", "bg-ws-4"],
  ["ws-5", "WS 5", "bg-ws-5"],
  ["working", "作業中", "bg-working"],
  ["waiting", "対応待ち", "bg-waiting"],
  ["done", "完了", "bg-done"],
  ["idle", "待機と停止", "bg-idle"],
  ["connected", "接続中", "bg-connected"],
  ["disconnected", "切断中", "bg-disconnected"],
  ["waiting-soft", "許可確認の地", "bg-waiting-soft"],
  ["agent", "会話の相手", "bg-agent"],
  ["lead", "リード", "bg-lead"],
  ["claude", "Claude の印", "bg-claude"],
  ["selected", "選んでいる行", "bg-selected"],
  ["danger", "危険", "bg-danger"],
  ["danger-soft", "危険の地", "bg-danger-soft"],
  ["scrim", "ダイアログの幕", "bg-scrim"],
] as const;

const texts = [
  ["text-base font-semibold", "16 / 600", "タスク名 fix-warden-login"],
  ["text-sm", "14 / 400", "会話の本文。redirect_uris に末尾スラッシュ付きの URL を足して"],
  ["text-ui", "13 / 400", "本文の基準。ツリー・ボタン・入力欄"],
  ["text-xs text-ink-sub", "12 / 400", "補助の情報・欄の説明"],
  ["text-2xs font-semibold text-ink-sub", "11 / 600", "区分のラベル"],
  ["font-mono text-xs", "mono 12", "git push origin fix-warden-login"],
] as const;

const radii = [
  ["rounded-chip", "4 チップ"],
  ["rounded-control", "7 部品"],
  ["rounded-card", "12 カード"],
  ["rounded-pane", "12 ペイン"],
] as const;

const meta: Meta = { title: "theme/Tokens" };
export default meta;

export const All: StoryObj = {
  render: () => (
    <div className="flex flex-col gap-5 p-6">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2.5">
        {colors.map(([name, label, cls]) => (
          <div key={name} className="flex flex-col gap-1 text-2xs">
            <span className={`h-11 rounded-control border border-line ${cls}`} />
            <b>{label}</b>
            <code className="text-ink-sub">{name}</code>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3 rounded-control border border-line bg-surface px-2.5 py-2">
        <span className="font-medium">fix-warden-login</span>
        <span className="text-ink-sub">あなた ⇄ warden-tf</span>
        <span className="text-working">作業中</span>
        <span className="text-waiting">対応待ち</span>
        <span className="text-done">完了</span>
        <span className="text-idle">停止中</span>
        <span className="rounded-chip bg-danger-soft px-1.5 text-danger">エラーの文</span>
        <span className="ml-auto rounded-control bg-accent px-2.5 py-1 text-xs font-semibold text-on-accent">送信</span>
      </div>
      <div className="flex flex-col gap-1.5 rounded-control border border-line bg-surface-2 p-3">
        {texts.map(([cls, size, sample]) => (
          <div key={size} className="flex items-baseline gap-3">
            <span className="w-16 shrink-0 text-2xs font-semibold text-ink-sub tabular-nums">{size}</span>
            <span className={cls}>{sample}</span>
          </div>
        ))}
      </div>
      <div className="flex items-end gap-3">
        {radii.map(([cls, label]) => (
          <div key={cls} className="flex flex-col gap-1 text-2xs">
            <span className={`h-10 w-14 border border-line bg-surface ${cls}`} />
            {label}
          </div>
        ))}
        <div className="flex flex-col gap-1 text-2xs">
          <span className="h-10 w-16 rounded-control border border-line bg-surface shadow-overlay" />
          浮くものの影
        </div>
        <div className="flex flex-col gap-1 text-2xs">
          <span className="h-10 w-16 rounded-pane bg-surface shadow-pane" />
          カードの影
        </div>
      </div>
    </div>
  ),
};
