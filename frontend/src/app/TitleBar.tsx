import type { ReactNode } from "react";
import { cx } from "../ui/cx";

type Props = {
  treeShown: boolean;
  // 右側に並べる見出しと操作。選んだ会話が無いときは無し
  children?: ReactNode;
};

// 窓の上端を通る帯。左に macOS の信号ボタン(閉じる・しまう・広げる)の場所を取り、残りに会話の見出しを置く。
// 全画面で上に寄せたときも、信号ボタンはこの帯の左に出る(main.go が macOS の帯を透明にする)。
// 帯のどこをつかんでも窓が動く(main.go の InvisibleTitleBarHeight を高さと揃える)
export function TitleBar({ treeShown, children }: Props) {
  return (
    <header className="flex h-10 shrink-0 items-center border-b border-line bg-surface">
      {/* ツリーを開いていれば、見出しを下の会話の左端に揃える(メニュー列 56px + ツリー 270px)。
          閉じていれば、信号ボタンの右(84px)から始める */}
      <div aria-hidden="true" className={cx("shrink-0", treeShown ? "w-[326px]" : "w-[84px]")} />
      <div className="flex min-w-0 flex-1 items-center px-5">{children}</div>
    </header>
  );
}
