import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { type ButtonHTMLAttributes, forwardRef } from "react";
import { errorMessage, type TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { showNotice } from "../../app/notice";
import { Popover, PopoverItem } from "../../ui/Popover";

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

// タスクのモデルとエフォートを選ぶ 2 つのボタン。どの会話で変えても、タスクの全員に効く
export function ModelPicker({ task, agentId }: { task: TaskView; agentId: string }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const models = useQuery({ queryKey: ["models"], queryFn: () => api.models() });
  // 選択で中身が変わるので、選択もキーに入れる
  const applied = useQuery({
    queryKey: ["applied-model", agentId, task.model, task.effort],
    queryFn: () => api.appliedModel(agentId),
  });
  const choose = useMutation({
    mutationFn: (choice: { model: string; effort: string }) => api.setModel(task.id, choice),
    // 取り直すまで待つ。待たずに続けて選ぶと、古いもう片方の値で上書きする
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["tree"] }),
    onError: (e: unknown) => showNotice(errorMessage(e)),
  });
  // 一覧はエージェントが動くと新しくなるので、開くたびに取り直す
  const refresh = (open: boolean) => {
    if (open) void models.refetch();
  };

  const list = models.data ?? [];
  const current = list.find((m) => m.id === task.model);
  // 実際の値を添えるのは、いま「既定」を選んでいるほうだけ
  const actualModel = task.model === "" ? (applied.data?.model ?? "") : "";
  const actualEffort = task.effort === "" ? (applied.data?.effort ?? "") : "";
  const defaultModel = defaultWith(actualModel);
  const defaultEffort = defaultWith(actualEffort === "" ? "" : effortLabel(actualEffort));
  const modelLabel = task.model === "" ? defaultModel : (current?.name ?? task.model);
  // 一覧から消えたモデルは対応が分からないので、「既定」と同じく全部の段階を出す
  const efforts = (current ?? list.find((m) => m.id === ""))?.efforts ?? [];
  return (
    <>
      <Popover
        label="モデル"
        align="end"
        width={220}
        onOpenChange={refresh}
        trigger={<Trigger kind="モデル" value={modelLabel} plain={task.model !== "" || actualModel !== ""} />}
      >
        {list.map((m) => (
          <PopoverItem
            key={m.id}
            current={m.id === task.model}
            disabled={choose.isPending}
            onSelect={() => choose.mutate({ model: m.id, effort: task.effort })}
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
              value={task.effort === "" ? defaultEffort : effortLabel(task.effort)}
              plain={task.effort !== "" || actualEffort !== ""}
            />
          }
        >
          {["", ...efforts].map((effort) => (
            <PopoverItem
              key={effort}
              current={effort === task.effort}
              disabled={choose.isPending}
              onSelect={() => choose.mutate({ model: task.model, effort })}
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
