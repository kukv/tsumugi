import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import type { ItemView } from "../../api/client";
import { cx } from "../../ui/cx";

// 時系列を収める中央の列。表やコードを広く見せるため、入力欄の列より広くする
const column = "mx-auto w-full max-w-[1200px] px-6";

export type FocusRequest = {
  // 通知から開いたときに、そこまで送ってフォーカスを置く確認の requestId
  focusRequestId?: string | null;
  // 送ったあとに呼ぶ。呼ばれた側は focusRequestId を null に戻す
  onFocused?: () => void;
  // ダイアログやメニューを開いているか。開いていれば送るだけで、フォーカスは置かない
  dialogOpen?: boolean;
};

type ScrollerProps = {
  items: ItemView[];
  // 時系列を取り直している途中か
  fetching: boolean;
  // 発言の編集の欄を開いているか。開いているあいだは、項目が増えても動かさない(欄が画面の外へ出る)
  editorOpen: boolean;
  // 下へ送るかを見る件数。items の長さで分からないとき(相手の会話は 200 項目で頭打ちになる)に渡す
  count?: number;
  // Tab で欄に移って、キーボードで送れるようにする。中に押せる部品が無いことがあるときに渡す
  focusable?: boolean;
  // focusRequestId の確認の枠。時系列に無ければ空
  focusTarget: RefObject<HTMLDivElement>;
  children: ReactNode;
} & FocusRequest;

// 時系列をスクロールする欄。項目が増えたらいちばん下を見せる。
// 入力欄が伸びて欄が縮んだときは、いちばん下を見ていたときだけ下端に付いて行く
export function Scroller({
  items,
  fetching,
  editorOpen,
  count = items.length,
  focusable = false,
  focusTarget,
  focusRequestId,
  onFocused,
  dialogOpen,
  children,
}: ScrollerProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const scrolledCount = useRef(0);

  // 通知の確認へ送るあいだは動かさない。focusRequestId が null に戻っただけでも動かさないよう、件数が変わったときだけにする
  useEffect(() => {
    if (scrolledCount.current === count) return;
    scrolledCount.current = count;
    const el = scroller.current;
    if (el && !focusRequestId && !editorOpen) el.scrollTop = el.scrollHeight;
  }, [count, focusRequestId, editorOpen]);

  // 通知の確認が時系列に出たら、そこまで送る。まだ無ければ、取り直して出るまで待つ。
  // 取り直しの途中(キャッシュを出しているあいだ)は送らない。先に指定を捨てると、取り直しで増えた分を見ていちばん下へ飛ぶ
  useEffect(() => {
    const el = focusTarget.current;
    if (!focusRequestId || !el || fetching) return;
    el.scrollIntoView({ block: "center" });
    // ダイアログの裏へフォーカスを移すと、ダイアログが引き戻すときに入力欄の文をまるごと選び、続きを打つと消えてしまう
    if (!dialogOpen) el.focus({ preventScroll: true });
    onFocused?.();
  }, [focusRequestId, onFocused, dialogOpen, items, fetching, focusTarget]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let height = el.clientHeight;
    const observer = new ResizeObserver(() => {
      // 縮んでも scrollTop は変わらないので、縮む前の高さで、下端にいたかを見る(2px は端数の丸め)
      if (el.scrollHeight - el.scrollTop - height <= 2) el.scrollTop = el.scrollHeight;
      height = el.clientHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={scroller}
      tabIndex={focusable ? 0 : undefined}
      className={cx(
        "min-h-0 flex-1 overflow-y-auto",
        focusable && "focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent",
      )}
    >
      <div className={cx(column, "flex flex-col gap-4 pt-6 pb-8")}>{children}</div>
    </div>
  );
}
