import type { AI, AppliedModelView, ChoiceView, SpawnChoiceView } from "../../api/client";

export const aiNames: Record<AI, string> = { claude: "Claude", openai: "OpenAI" };

// 使用率を見て AI を選ぶ選択
export const autoChoice: SpawnChoiceView = { ai: "auto", model: "", effort: "" };
export const autoLabel = "自動";

// AI が決まっている選択か(自動でない)
export const isFixed = (choice: SpawnChoiceView): choice is ChoiceView => choice.ai !== "auto";

const defaultLabel = "既定";

const effortLabels: Record<string, string> = {
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "特高",
  max: "最大",
};

export const effortLabel = (effort: string) => effortLabels[effort] ?? effort;

// 「既定」に、実際に使われるものを添える。分からなければ「既定」だけ
export const defaultWith = (...actual: string[]) => {
  const known = actual.filter((a) => a !== "");
  return known.length === 0 ? defaultLabel : `${defaultLabel}（${known.join("・")}）`;
};

// 選んだモデルとエフォートを 1 行にする。name は選んだモデルの名前、efforts は対応する段階があるか
export function choiceLabel(
  { model, effort }: ChoiceView,
  name: string,
  efforts: boolean,
  applied: AppliedModelView,
): string {
  const actual = effortLabel(applied.effort);
  if (model === "" && effort === "") return defaultWith(applied.model, actual);
  const modelText = model === "" ? defaultWith(applied.model) : name;
  if (!efforts) return modelText;
  return `${modelText}・${effort === "" ? defaultWith(actual) : effortLabel(effort)}`;
}
