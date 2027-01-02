import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { type ButtonHTMLAttributes, forwardRef } from "react";
import {
  type AI,
  type AppliedModelView,
  type ChoiceView,
  errorMessage,
  type ModelView,
  type SpawnChoiceView,
} from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";
import { CascadeItem, CascadeMenu, CascadeSub } from "../../ui/CascadeMenu";
import { AIIcon } from "./AIIcon";
import { aiNames, autoLabel, choiceLabel, defaultWith, effortLabel, isFixed } from "./labels";

const unknown: AppliedModelView = { model: "", effort: "" };

type Props = {
  // 何の選択か。caption なら、ボタンの中にも書く
  label: string;
  caption?: boolean;
  choice: SpawnChoiceView;
  // 選べる AI。1 つだけ渡して skipAI にすると、AI の段を出さずにモデルから選ぶ
  ais: AI[];
  skipAI?: boolean;
  // 始まった会話か。今の AI のほかは選べない
  started?: boolean;
  // choice で実際に使われるもの。「既定」に添える
  applied?: AppliedModelView;
  disabled?: boolean;
  onChoose: (choice: ChoiceView) => void;
  // 渡すと、先頭に「自動」を出す
  onChooseAuto?: () => void;
};

// AI、モデル、エフォートを 1 つのボタンで選ぶ。横に 1 段ずつ開き、最後の段を選ぶと 3 つまとめて決まる
export function ChoiceMenu({
  label,
  caption = false,
  choice,
  ais,
  skipAI = false,
  started = false,
  applied = unknown,
  disabled,
  onChoose,
  onChooseAuto,
}: Props) {
  const fixed = isFixed(choice) ? choice : undefined;
  const value = useChoiceLabel(fixed, applied);
  const list = (ai: AI) => <Models ai={ai} choice={choice} applied={applied} onChoose={onChoose} />;
  return (
    <CascadeMenu
      trigger={
        <Trigger
          label={label}
          caption={caption}
          ai={fixed?.ai}
          value={value}
          disabled={disabled || (started && fixed !== undefined && !ais.includes(fixed.ai))}
        />
      }
    >
      {onChooseAuto && (
        <CascadeItem
          current={fixed === undefined}
          // AI が 1 つなら、自動で決まるのはモデルだけ
          note={ais.length === 1 ? "作業の種類でモデルを選択" : undefined}
          onSelect={onChooseAuto}
        >
          {autoLabel}
        </CascadeItem>
      )}
      {skipAI
        ? ais.map((ai) => <Models key={ai} ai={ai} choice={choice} applied={applied} onChoose={onChoose} />)
        : ais.map((ai) => {
            const locked = started && ai !== choice.ai;
            return (
              <CascadeSub
                key={ai}
                icon={<AIIcon ai={ai} />}
                current={ai === choice.ai}
                disabled={locked}
                note={locked ? "開始後は変更不可" : undefined}
                items={list(ai)}
              >
                {aiNames[ai]}
              </CascadeSub>
            );
          })}
    </CascadeMenu>
  );
}

// ボタンに出す、選んだモデルとエフォート。自動(undefined)なら「自動」
function useChoiceLabel(choice: ChoiceView | undefined, applied: AppliedModelView): string {
  const { api } = useApp();
  const ai = choice?.ai ?? "claude";
  const models = useQuery({
    queryKey: queryKeys.models(ai),
    queryFn: () => api.models(ai),
    enabled: choice !== undefined,
  });
  if (choice === undefined) return autoLabel;
  const current = withCurrent(models.data ?? [], choice).find((m) => m.id === choice.model);
  return choiceLabel(choice, current?.name ?? choice.model, (current?.efforts ?? []).length > 0, applied);
}

// 選んでいるモデルが一覧に無ければ(無くなったモデル)、ID で足す。対応が分からないので、「既定」と同じ段階を出す
function withCurrent(list: ModelView[], { model }: ChoiceView): ModelView[] {
  if (list.some((m) => m.id === model)) return list;
  return [...list, { id: model, name: model, efforts: list.find((m) => m.id === "")?.efforts ?? [] }];
}

// ai のモデルの一覧。エージェントが動くと新しくなるので、開くたびに取り直す
function Models({
  ai,
  choice,
  applied,
  onChoose,
}: {
  ai: AI;
  choice: SpawnChoiceView;
  applied: AppliedModelView;
  onChoose: (choice: ChoiceView) => void;
}) {
  const { api } = useApp();
  const models = useQuery({
    queryKey: queryKeys.models(ai),
    queryFn: () => api.models(ai),
    refetchOnMount: "always",
  });
  const none = () => {};
  if (!models.data) {
    return (
      <CascadeItem disabled onSelect={none}>
        {models.isError ? errorMessage(models.error) : "読み込み中"}
      </CascadeItem>
    );
  }
  const list = isFixed(choice) && ai === choice.ai ? withCurrent(models.data, choice) : models.data;
  return list.map(({ id, name, efforts }) => {
    const current = ai === choice.ai && id === choice.model;
    const text = id === "" ? defaultWith(current ? applied.model : "") : name;
    if (efforts.length === 0) {
      return (
        <CascadeItem key={id} current={current} onSelect={() => onChoose({ ai, model: id, effort: "" })}>
          {text}
        </CascadeItem>
      );
    }
    return (
      <CascadeSub
        key={id}
        current={current}
        items={["", ...efforts].map((effort) => {
          const chosen = current && effort === choice.effort;
          return (
            <CascadeItem key={effort} current={chosen} onSelect={() => onChoose({ ai, model: id, effort })}>
              {effort === "" ? defaultWith(chosen ? effortLabel(applied.effort) : "") : effortLabel(effort)}
            </CascadeItem>
          );
        })}
      >
        {text}
      </CascadeSub>
    );
  });
}

type TriggerProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  caption: boolean;
  // 自動なら undefined
  ai: AI | undefined;
  value: string;
};

const Trigger = forwardRef<HTMLButtonElement, TriggerProps>(function Trigger(
  { label, caption, ai, value, ...rest },
  ref,
) {
  const text = ai === undefined ? `${label}: ${value}` : `${label}: ${aiNames[ai]} ${value}`;
  return (
    <button
      {...rest}
      ref={ref}
      type="button"
      aria-label={text}
      title={text}
      className="flex min-h-[26px] max-w-full min-w-0 items-center gap-1.5 rounded-control px-2 text-left text-xs text-ink-sub outline-none hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent-ink disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-ink-sub"
    >
      {caption && <span className="shrink-0">{label}</span>}
      {ai !== undefined && <AIIcon ai={ai} />}
      <span className="min-w-0 wrap-anywhere">{value}</span>
      <ChevronDown aria-hidden="true" className="size-3 shrink-0" strokeWidth={2} />
    </button>
  );
});
