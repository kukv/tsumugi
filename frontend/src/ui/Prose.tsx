import type { ReactNode } from "react";
import { cx } from "./cx";

// Markdown を描いた本文の文字組み。中身は react-markdown が作る素の要素なので、子孫の要素ごとにここで形を付ける。
// react-markdown はブロックの間に改行の文字を置くので、折り返しは普通に戻す(吹き出しの pre-wrap で空行にしない)
export function Prose({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cx(
        "flex min-w-0 flex-col gap-2 break-words whitespace-normal",
        "[&_h1]:m-0 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:m-0 [&_h2]:text-base [&_h2]:font-semibold",
        "[&_h3]:m-0 [&_h3]:font-semibold [&_h4]:m-0 [&_h4]:font-semibold [&_h5]:m-0 [&_h6]:m-0",
        "[&_blockquote]:m-0 [&_blockquote]:border-l-2 [&_blockquote]:border-line [&_blockquote]:pl-3 [&_blockquote]:text-ink-sub [&_p]:m-0",
        "[&_li>ol]:mt-0.5 [&_li>ul]:mt-0.5 [&_ol]:m-0 [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:m-0 [&_ul]:list-disc [&_ul]:pl-5",
        // チェックリストの項目は点を出さず、チェックボックスを点の位置に置く
        "[&_li:has(>input)]:-ml-5 [&_li:has(>input)]:list-none [&_li>input]:mr-1.5 [&_li>input]:accent-accent",
        "[&_a]:cursor-pointer [&_a]:text-agent [&_a]:underline",
        "[&_code]:rounded-chip [&_code]:bg-ink/8 [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.9em]",
        // 引用の副文字にコードの地が重なると、右の吹き出しで 4.5:1 を割る
        "[&_blockquote_code]:text-ink",
        "[&_pre]:m-0 [&_pre]:overflow-x-auto [&_pre]:rounded-control [&_pre]:bg-ground [&_pre]:px-3 [&_pre]:py-2 [&_pre]:text-xs [&_pre]:leading-relaxed",
        "[&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:text-[1em]",
        "[&_table]:block [&_table]:max-w-full [&_table]:border-collapse [&_table]:overflow-x-auto [&_table]:text-ui",
        "[&_th]:border [&_th]:border-line [&_th]:bg-ground [&_th]:px-2.5 [&_th]:py-1 [&_th]:text-left [&_th]:font-medium [&_th]:text-ink-sub",
        "[&_td]:border [&_td]:border-line [&_td]:px-2.5 [&_td]:py-1",
        "[&_hr]:m-0 [&_hr]:border-line",
        className,
      )}
    >
      {children}
    </div>
  );
}
