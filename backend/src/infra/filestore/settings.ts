// 設定の保存。
import { z } from "zod";
import type * as appsettings from "../../app/settings/repository";
import type * as appworkspace from "../../app/workspace/service";
import * as fspath from "../../domain/fspath/fspath";
import * as model from "../../domain/model/model";
import * as settings from "../../domain/settings/settings";
import * as work from "../../domain/work/work";
import * as schema from "./schema";
import type { Store } from "./store";
import { corrupt } from "./workspace";

// 無ければ、読むときに AI ごとの初期値にする。
const enabledFlag = z.boolean().nullish();

const modelUseRow = schema.row({
  model: schema.text,
  effort: schema.text,
});
type ModelUseRow = z.infer<typeof modelUseRow>;

// 「既定」の行は書かない。
const kindsRow = schema.row({
  research: modelUseRow.optional(),
  design: modelUseRow.optional(),
  implementation: modelUseRow.optional(),
  review: modelUseRow.optional(),
});
type KindsRow = z.infer<typeof kindsRow>;

const aiUseRow = schema.row({
  enabled: enabledFlag,
  model: schema.text,
  effort: schema.text,
  kinds: kindsRow.optional(), // 作業の種類ごとの値。どれも「既定」なら書かない
});
type AIUseRow = z.infer<typeof aiUseRow>;

const choiceRow = schema.row({
  ai: schema.text,
  model: schema.text,
  effort: schema.text,
});
type ChoiceRow = z.infer<typeof choiceRow>;

const aiRow = schema.row({
  claude: aiUseRow,
  openai: aiUseRow,
  lead: choiceRow,
  agent: choiceRow,
  preferred: schema.text,
  threshold: z.number().nullish(),
  agentAuto: schema.onlyTrue, // エージェントの AI を自動で選ぶ。そのとき agent は既定にし、前の版でも読めるようにする
});
type AIRow = z.infer<typeof aiRow>;

export const settingsRow = schema.row({
  repoRoots: schema.list(schema.text),
  workspaceRoot: schema.text,
  ai: aiRow.optional(), // どれも初期値なら書かない
  keepClosed: z
    .number()
    .nullish()
    .transform((v) => v ?? undefined), // 初期値なら書かない
});
type SettingsRow = z.infer<typeof settingsRow>;

// locations はどちらかの置き場所が空なら、未設定(undefined)を返す。
function locations(row: SettingsRow): settings.Locations | undefined {
  if (row.repoRoots.length === 0 || row.workspaceRoot === "") {
    return undefined;
  }
  const roots = row.repoRoots.map((raw) => fspath.newAbs(raw));
  const workspaceRoot = fspath.newAbs(row.workspaceRoot);
  return settings.newLocations(roots, workspaceRoot);
}

// aiToDomain は無い項目を初期値にする。
function aiToDomain(r: AIRow | undefined): settings.AISettings {
  const def = settings.defaultAISettings;
  if (r === undefined) return def;
  const use = (ai: model.AI): settings.AIUse => ({
    enabled: r[ai].enabled ?? def[ai].enabled,
    model: model.parseID(r[ai].model),
    effort: model.parseEffort(r[ai].effort),
    kinds: work.byKind((k) => {
      const row = r[ai].kinds?.[k];
      return row === undefined
        ? settings.defaultKinds[k]
        : { model: model.parseID(row.model), effort: model.parseEffort(row.effort) };
    }),
  });
  const choice = (c: ChoiceRow): model.Choice =>
    new model.Choice({
      ai: c.ai === "" ? "claude" : model.parseAI(c.ai),
      model: model.parseID(c.model),
      effort: model.parseEffort(c.effort),
    });
  return settings.newAISettings({
    claude: use("claude"),
    openai: use("openai"),
    lead: choice(r.lead),
    agent: r.agentAuto ? "auto" : choice(r.agent),
    preferred: r.preferred === "" ? def.preferred : model.parseAI(r.preferred),
    threshold: r.threshold ?? def.threshold,
  });
}

function newKindsRow(kinds: settings.AIUse["kinds"]): KindsRow | undefined {
  const row = work.byKind((k): ModelUseRow | undefined => {
    const { model: id, effort } = kinds[k];
    return id === undefined && effort === "" ? undefined : { model: id?.toString() ?? "", effort };
  });
  return work.kinds.every((k) => row[k] === undefined) ? undefined : row;
}

function newAIRow(s: settings.AISettings): AIRow {
  const use = (u: settings.AIUse): AIUseRow => ({
    enabled: u.enabled,
    model: u.model?.toString() ?? "",
    effort: u.effort,
    kinds: newKindsRow(u.kinds),
  });
  const choice = (c: model.Choice): ChoiceRow => ({ ai: c.ai, model: c.model?.toString() ?? "", effort: c.effort });
  return {
    claude: use(s.claude),
    openai: use(s.openai),
    lead: choice(s.lead),
    agent: choice(s.agent === "auto" ? model.defaultChoice : s.agent),
    preferred: s.preferred,
    threshold: s.threshold,
    agentAuto: s.agent === "auto" || undefined,
  };
}

// 書いた形が初期値と同じかを返す。
function isDefault(row: AIRow): boolean {
  return JSON.stringify(row) === JSON.stringify(newAIRow(settings.defaultAISettings));
}

// SettingsRepository は app/settings の Repository の実装。
export class SettingsRepository implements appsettings.Repository, appworkspace.SettingsReader {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  // load は保存した設定を返す。置き場所が空なら未設定にする。
  load(): Promise<settings.Settings> {
    return this.store.view((st) => {
      try {
        return new settings.Settings({
          locations: locations(st.settings),
          ai: aiToDomain(st.settings.ai),
          keepClosed: settings.newKeepClosed(st.settings.keepClosed ?? settings.defaultKeepClosed),
        });
      } catch (e) {
        throw corrupt("設定", e);
      }
    });
  }

  save(s: settings.Settings): Promise<void> {
    const ai = newAIRow(s.ai);
    const row: SettingsRow = {
      repoRoots: s.locations?.repoRoots.map((r) => r.toString()) ?? [],
      workspaceRoot: s.locations?.workspaceRoot.toString() ?? "",
      ai: isDefault(ai) ? undefined : ai,
      keepClosed: s.keepClosed === settings.defaultKeepClosed ? undefined : s.keepClosed,
    };
    return this.store.update((st) => {
      st.settings = row;
    });
  }
}
