import { PanelLeft } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "../ui/cx";
import { IconButton } from "../ui/IconButton";

type Props = {
  treeShown: boolean;
  onToggleTree: () => void;
  // 右側に並べる見出しと操作。選んだ会話が無いときは無し
  children?: ReactNode;
};

// 窓の上端を通る帯。左に macOS の信号ボタン(閉じる・しまう・広げる)の場所を取り、その右にツリーの開閉、
// 残りに会話の見出しを置く。帯のどこをつかんでも窓が動く(main.go の InvisibleTitleBarHeight を高さと揃える)
export function TitleBar({ treeShown, onToggleTree, children }: Props) {
  return (
    <header className="flex h-[52px] shrink-0 items-center border-b border-line bg-surface">
      {/* 信号ボタンの右に開閉ボタン。ツリーを開いているときは、見出しを下の会話の左端に揃える(メニュー列 56px + ツリー 270px) */}
      <div className={cx("flex shrink-0 items-center pl-[84px]", treeShown && "w-[326px]")}>
        <IconButton
          size="sm"
          label="ワークスペース"
          aria-pressed={treeShown}
          onClick={onToggleTree}
          icon={<PanelLeft aria-hidden="true" className="size-[18px]" strokeWidth={1.8} />}
        />
      </div>
      <div className="flex min-w-0 flex-1 items-center px-5">{children}</div>
    </header>
  );
}
