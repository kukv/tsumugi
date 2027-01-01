import type { ReactNode } from "react";
import type { AI, AISettingsView } from "../../api/client";
import { CheckboxGroup } from "../../ui/CheckboxGroup";
import { RadioGroup } from "../../ui/RadioGroup";
import { TextField } from "../../ui/TextField";
import { ChoiceMenu } from "../model/ChoiceMenu";
import { enabledAIs } from "../model/enabledAIs";
import { aiNames } from "../model/labels";

// Codex を動かすアダプターがまだ無いので、オンにできない。足すとき(設計書 docs/superpowers/specs/2027-01-02-codex-support-design.md の
// 7 節の手順 4)に、backend/src/domain/model/model.ts の requireUsable と一緒に外す
const codexReady = false;

const switchNames: Record<AI, string> = { claude: "Claude を使う", openai: "Codex を使う" };

// 判定の正本はバックエンド。「保存」を押せるかだけに使う
export const isThresholdValid = ({ threshold }: AISettingsView) =>
  Number.isInteger(threshold) && threshold >= 1 && threshold <= 100;

type Props = { value: AISettingsView; onChange: (value: AISettingsView) => void; disabled: boolean };

// 使う AI と、選ぶ初期値。自動で選ぶための欄は、両方オンのときだけ出す
export function AIFields({ value, onChange, disabled }: Props) {
  const ais = enabledAIs(value);
  const switchTo = (on: string[]) => {
    const next = {
      ...value,
      claude: { ...value.claude, enabled: on.includes("claude") },
      openai: { ...value.openai, enabled: on.includes("openai") },
    };
    // 初期値の AI をオフにしたら、保存するとなる値(もう一方の既定)を先に見せる
    const [rest] = enabledAIs(next);
    const usable = (c: AISettingsView["lead"]) => (next[c.ai].enabled ? c : { ai: rest, model: "", effort: "" });
    onChange({ ...next, lead: usable(value.lead), agent: usable(value.agent) });
  };
  const option = (ai: AI) => {
    const last = ais.length === 1 && ais[0] === ai;
    const notReady = ai === "openai" && !codexReady && !value.openai.enabled;
    return {
      value: ai,
      label: switchNames[ai],
      disabled: last || notReady,
      description: notReady ? "まだ使えません" : last ? "1 つはオンにします" : undefined,
    };
  };
  return (
    <>
      <CheckboxGroup
        label="AI"
        options={[option("claude"), option("openai")]}
        value={ais}
        onValueChange={switchTo}
        disabled={disabled}
      />
      <Group label="新しいタスクの初期値">
        <Row name="リード">
          <ChoiceMenu
            label="リードの初期値"
            choice={value.lead}
            ais={ais}
            disabled={disabled}
            onChoose={(lead) => onChange({ ...value, lead })}
          />
        </Row>
        <Row name="エージェント">
          <ChoiceMenu
            label="エージェントの初期値"
            choice={value.agent}
            ais={ais}
            disabled={disabled}
            onChoose={(agent) => onChange({ ...value, agent })}
          />
        </Row>
      </Group>
      {ais.length > 1 && (
        <>
          <Group label="AI を自動で選ぶときのエージェントのモデル">
            {ais.map((ai) => (
              <Row key={ai} name={aiNames[ai]}>
                <ChoiceMenu
                  label="自動で選ぶときのモデル"
                  choice={{ ai, model: value[ai].model, effort: value[ai].effort }}
                  ais={[ai]}
                  skipAI
                  disabled={disabled}
                  onChoose={({ model, effort }) => onChange({ ...value, [ai]: { enabled: true, model, effort } })}
                />
              </Row>
            ))}
          </Group>
          <RadioGroup
            label="優先する AI"
            options={ais.map((ai) => ({ value: ai, label: aiNames[ai] }))}
            value={value.preferred}
            onValueChange={(ai) => onChange({ ...value, preferred: ai as AI })}
            disabled={disabled}
          />
          <TextField
            label="使用率の閾値（%）"
            hint="優先する AI の使用率がこれを超えると、もう一方を使います"
            error={isThresholdValid(value) ? undefined : "1〜100 の整数を入力してください"}
            type="number"
            min={1}
            max={100}
            value={Number.isNaN(value.threshold) ? "" : value.threshold}
            onChange={(e) => onChange({ ...value, threshold: e.target.valueAsNumber })}
            disabled={disabled}
            className="max-w-24"
          />
        </>
      )}
    </>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-1">
      <span className="text-xs font-medium text-ink">{label}</span>
      {children}
    </div>
  );
}

function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-24 shrink-0 text-ui">{name}</span>
      {children}
    </div>
  );
}
