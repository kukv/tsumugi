import type { AI, AISettingsView } from "../../api/client";

const all: AI[] = ["claude", "openai"];

// オンの AI を、並べる順で返す
export const enabledAIs = (ai: AISettingsView) => all.filter((x) => ai[x].enabled);
