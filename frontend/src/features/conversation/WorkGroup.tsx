import type { ToolView } from "../../api/client";
import { cx } from "../../ui/cx";
import { Disclosure } from "../../ui/Disclosure";
import { inputHead, workSummary } from "./summary";

// 結果の頭の 1 行
function firstLine(output: string): string {
  return output.split("\n", 1)[0];
}

// Go がまとめた作業(道具の呼び出しの並び)。「▶ 作業 N 件 <要約>」でたたむ
export function WorkGroup({ tools }: { tools: ToolView[] }) {
  return (
    <Disclosure
      summary={
        <>
          <span className="shrink-0">作業 {tools.length} 件</span>
          <span className="min-w-0 truncate text-idle">{workSummary(tools)}</span>
        </>
      }
    >
      <ul className="m-0 flex list-none flex-col gap-1 p-0 font-mono text-xs leading-relaxed">
        {tools.map((tool) => (
          // 名前の幅は名前に合わせる(「エージェントを作る」も切らない)。結果は入力の下に揃える
          <li key={tool.id} className="flex min-w-0 gap-2.5">
            <span className="max-w-40 min-w-20 shrink-0 truncate text-agent">{tool.label}</span>
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex min-w-0 gap-2.5">
                <span className="min-w-0 break-all text-ink">{inputHead(tool.input)}</span>
                {!tool.done && <span className="ml-auto shrink-0 text-working">実行中</span>}
              </div>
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
