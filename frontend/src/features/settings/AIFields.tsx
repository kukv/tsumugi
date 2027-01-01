import type { ReactNode } from "react";
import type { AI, AISettingsView, AIUseView } from "../../api/client";
import { CheckboxGroup } from "../../ui/CheckboxGroup";
import { Disclosure } from "../../ui/Disclosure";
import { RadioGroup } from "../../ui/RadioGroup";
import { TextField } from "../../ui/TextField";
import { ChoiceMenu } from "../model/ChoiceMenu";
import { enabledAIs } from "../model/enabledAIs";
import { aiNames, autoChoice, isFixed, workKindNames } from "../model/labels";

const switchNames: Record<AI, string> = { claude: "Claude を使う", openai: "Codex を使う" };

// 判定の正本はバックエンド。「保存」を押せるかだけに使う
export const isThresholdValid = ({ threshold }: AISettingsView) =>
  Number.isInteger(threshold) && threshold >= 1 && threshold <= 100;

type Props = {
  value: AISettingsView;
  onChange: (value: AISettingsView) => void;
  // この OS で Codex を使えない理由。使えるなら空
  codexUnavailable: string;
  disabled: boolean;
};

// 使う AI と、選ぶ初期値と、「自動」のときのモデル。AI を使用率で選ぶための欄は、両方オンのときだけ出す
export function AIFields({ value, onChange, codexUnavailable, disabled }: Props) {
  const ais = enabledAIs(value);
  const both = ais.length > 1;
  const switchTo = (on: string[]) => {
    const next = {
      ...value,
      claude: { ...value.claude, enabled: on.includes("claude") },
      openai: { ...value.openai, enabled: on.includes("openai") },
    };
    // 初期値の AI をオフにしたら、保存するとなる値(もう一方の既定)を先に見せる。自動はそのまま残す
    const [rest] = enabledAIs(next);
    const usable = (c: AISettingsView["lead"]) => (next[c.ai].enabled ? c : { ai: rest, model: "", effort: "" });
    onChange({ ...next, lead: usable(value.lead), agent: isFixed(value.agent) ? usable(value.agent) : value.agent });
  };
  const option = (ai: AI) => {
    const last = ais.length === 1 && ais[0] === ai;
    // もうオンなら、オフに戻せるようにする
    const unavailable = ai === "openai" && !value.openai.enabled ? codexUnavailable : "";
    return {
      value: ai,
      label: switchNames[ai],
      disabled: last || unavailable !== "",
      description: unavailable || (last ? "1 つはオンにします" : undefined),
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
            onChooseAuto={() => onChange({ ...value, agent: autoChoice })}
          />
        </Row>
      </Group>
      <Group
        label={both ? "AI を自動で選ぶときのエージェントのモデル" : "「自動」のエージェントのモデル"}
        note={both ? undefined : "エージェントに「自動」を選んだときに使います"}
      >
        {ais.map((ai) => (
          <AutoModels
            key={ai}
            ai={ai}
            label={both ? "自動で選ぶときのモデル" : "「自動」のモデル"}
            value={value[ai]}
            onChange={(use) => onChange({ ...value, [ai]: use })}
            disabled={disabled}
          />
        ))}
      </Group>
      {both && (
        <>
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

type AutoModelsProps = {
  ai: AI;
  label: string;
  value: AIUseView;
  onChange: (value: AIUseView) => void;
  disabled: boolean;
};

// 「自動」で ai に決まったときのモデル。作業の種類ごとの表は、長くなるのでたたんでおく
function AutoModels({ ai, label, value, onChange, disabled }: AutoModelsProps) {
  const changed = workKindNames.filter(([kind]) => value.kinds[kind].model !== "" || value.kinds[kind].effort !== "");
  const names = changed.map(([, name]) => name).join("・");
  return (
    <>
      <Row name={aiNames[ai]}>
        <ChoiceMenu
          label={label}
          choice={{ ai, model: value.model, effort: value.effort }}
          ais={[ai]}
          skipAI
          disabled={disabled}
          onChoose={({ model, effort }) => onChange({ ...value, model, effort })}
        />
      </Row>
      <Disclosure quiet summary={<span>作業の種類ごとのモデル{names && `（${names}）`}</span>}>
        <div role="group" aria-label={`${aiNames[ai]} の作業の種類ごとのモデル`} className="flex flex-col gap-1">
          <span className="text-xs text-ink-sub">「既定」は、上のモデルとエフォートを使います</span>
          {workKindNames.map(([kind, name]) => (
            <Row key={kind} name={name}>
              <ChoiceMenu
                label={`${name}のモデル`}
                choice={{ ai, ...value.kinds[kind] }}
                ais={[ai]}
                skipAI
                disabled={disabled}
                onChoose={({ model, effort }) =>
                  onChange({ ...value, kinds: { ...value.kinds, [kind]: { model, effort } } })
                }
              />
            </Row>
          ))}
        </div>
      </Disclosure>
    </>
  );
}

function Group({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-1">
      <span className="text-xs font-medium text-ink">{label}</span>
      {note && <span className="text-xs text-ink-sub">{note}</span>}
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
