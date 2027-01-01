import { type ComponentType, useState } from "react";
import type { ToolView } from "../../api/client";
import { cx } from "../../ui/cx";
import { Disclosure } from "../../ui/Disclosure";
import { Markdown } from "./Markdown";
import { toolHead, workSummary } from "./summary";

type Body = ComponentType<{ source: string; className?: string }>;

// 結果の頭の 1 行
function firstLine(output: string): string {
  return output.split("\n", 1)[0];
}

// バックエンドがまとめた作業(道具の呼び出しの並び)。「▶ 作業 N 件 <要約>」でたたむ。
// リードの会話では、エージェントとのやり取りも行になる。失敗したやり取り(作れなかった、送れなかった)は、たたんでいても件数を出す
export function WorkGroup({
  tools,
  Body = Markdown,
}: {
  tools: ToolView[];
  // やり取りの本文を出す部品
  Body?: Body;
}) {
  const failedRelays = tools.filter((t) => t.peer !== "" && t.isError).length;
  return (
    <Disclosure
      quiet
      summary={
        <>
          <span className="shrink-0">作業 {tools.length} 件</span>
          <span className="min-w-0 truncate text-idle">{workSummary(tools)}</span>
          {failedRelays > 0 && <span className="ml-auto shrink-0 text-danger">失敗 {failedRelays} 件</span>}
        </>
      }
    >
      <ul className="m-0 flex list-none flex-col gap-1 p-0 font-mono text-xs leading-relaxed">
        {tools.map((tool) => (
          // 名前の幅は名前に合わせる(「エージェントを作る」も切らない)。結果は入力の下に揃える
          <li key={tool.id} className="flex min-w-0 gap-2.5">
            <span className="max-w-40 min-w-20 shrink-0 truncate text-agent">{tool.label}</span>
            <div className="flex min-w-0 flex-1 flex-col">
              {tool.text === "" ? (
                <div className="flex min-w-0 gap-2.5">
                  <span className="min-w-0 break-all text-ink">{toolHead(tool)}</span>
                  {!tool.done && <span className="ml-auto shrink-0 text-working">実行中</span>}
                </div>
              ) : (
                <RelayText tool={tool} Body={Body} />
              )}
              {tool.output !== "" && (
                <div className={cx("min-w-0 truncate", tool.isError ? "text-danger" : "text-ink-sub")}>
                  {firstLine(tool.output)}
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

// エージェントとのやり取りの行。頭の 1 行を押すと、本文の全体を Markdown で出す(開いている間、頭は相手の名前だけ)
function RelayText({ tool, Body }: { tool: ToolView; Body: Body }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex min-w-0 gap-2.5 rounded-sm text-left text-ink hover:bg-ink/5 focus-visible:outline-2 focus-visible:outline-accent"
      >
        <span className="min-w-0 truncate">{open && tool.peer !== "" ? tool.peer : toolHead(tool)}</span>
        {!tool.done && <span className="ml-auto shrink-0 text-working">実行中</span>}
      </button>
      {open && (
        <Body
          source={tool.text}
          className="my-1 border-l-2 border-line pl-2.5 font-sans text-ui leading-relaxed text-ink"
        />
      )}
    </>
  );
}
