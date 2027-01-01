import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { type ButtonHTMLAttributes, forwardRef } from "react";
import type { AgentView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";
import { Popover, PopoverItem } from "../../ui/Popover";
import { useSetModel } from "../task/useTaskActions";

const defaultLabel = "既定";

const effortLabels: Record<string, string> = {
  "": defaultLabel,
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "特高",
  max: "最大",
};

// 「既定」に、実際に使われるものを添える。分からなければ「既定」だけ
const defaultWith = (actual: string) => (actual === "" ? defaultLabel : `${defaultLabel}（${actual}）`);

const effortLabel = (effort: string) => effortLabels[effort] ?? effort;

// 会話のモデルとエフォートを選ぶ 2 つのボタン。その会話だけに効く(リードでは、これから作るエージェントにも)
export function ModelPicker({ agent, taskId }: { agent: AgentView; taskId: string }) {
  const { api } = useApp();
  const { choice } = agent;
  const models = useQuery({ queryKey: queryKeys.models(choice.ai), queryFn: () => api.models(choice.ai) });
  const applied = useQuery({
    queryKey: queryKeys.appliedModel(agent.id, choice),
    queryFn: () => api.appliedModel(agent.id),
  });
  const choose = useSetModel(agent, taskId);
  // 一覧はエージェントが動くと新しくなるので、開くたびに取り直す
  const refresh = (open: boolean) => {
    if (open) void models.refetch();
  };

  const list = models.data ?? [];
  const current = list.find((m) => m.id === choice.model);
  // 実際の値を添えるのは、いま「既定」を選んでいるほうだけ
  const actualModel = choice.model === "" ? (applied.data?.model ?? "") : "";
  const actualEffort = choice.effort === "" ? (applied.data?.effort ?? "") : "";
  const defaultModel = defaultWith(actualModel);
  const defaultEffort = defaultWith(actualEffort === "" ? "" : effortLabel(actualEffort));
  const modelLabel = choice.model === "" ? defaultModel : (current?.name ?? choice.model);
  // 一覧から消えたモデルは対応が分からないので、「既定」と同じく全部の段階を出す
  const efforts = (current ?? list.find((m) => m.id === ""))?.efforts ?? [];
  return (
    <>
      <Popover
        label="モデル"
        align="end"
        width={220}
        onOpenChange={refresh}
        trigger={<Trigger kind="モデル" value={modelLabel} plain={choice.model !== "" || actualModel !== ""} />}
      >
        {list.map((m) => (
          <PopoverItem
            key={m.id}
            current={m.id === choice.model}
            disabled={choose.isPending}
            onSelect={() => choose.mutate({ ...choice, model: m.id })}
          >
            {m.id === "" ? defaultModel : m.name}
          </PopoverItem>
        ))}
      </Popover>
      {efforts.length > 0 && (
        <Popover
          label="エフォート"
          align="end"
          width={160}
          trigger={
            <Trigger
              kind="エフォート"
              value={choice.effort === "" ? defaultEffort : effortLabel(choice.effort)}
              plain={choice.effort !== "" || actualEffort !== ""}
            />
          }
        >
          {["", ...efforts].map((effort) => (
            <PopoverItem
              key={effort}
              current={effort === choice.effort}
              disabled={choose.isPending}
              onSelect={() => choose.mutate({ ...choice, effort })}
            >
              {effort === "" ? defaultEffort : effortLabel(effort)}
            </PopoverItem>
          ))}
        </Popover>
      )}
    </>
  );
}

type TriggerProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  kind: string;
  value: string;
  // 値だけで何の選択か分かるか。「既定」が 2 つ並ぶと見分けられないので、そのときは種類も書く
  plain: boolean;
};

const Trigger = forwardRef<HTMLButtonElement, TriggerProps>(function Trigger({ kind, value, plain, ...rest }, ref) {
  return (
    <button
      {...rest}
      ref={ref}
      type="button"
      aria-label={`${kind}: ${value}`}
      title={kind}
      className="flex h-[26px] max-w-[180px] min-w-0 items-center gap-1 rounded-control px-2 text-xs text-ink-sub outline-none hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent-ink"
    >
      <span className="truncate">{plain ? value : `${kind}: ${value}`}</span>
      <ChevronDown aria-hidden="true" className="size-3 shrink-0" strokeWidth={2} />
    </button>
  );
});
