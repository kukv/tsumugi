import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { type AISettingsView, ApiError } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleBothAISettings, sampleSettings, sampleTree } from "../../testing/samples";
import { AIPage } from "./AIPage";

describe("AI の設定", () => {
  const load = async () => {
    const dialog = await screen.findByRole("region", { name: "AI とモデル" });
    await within(dialog).findByRole("group", { name: "AI" });
    return dialog;
  };
  const claudeOff = (ai: AISettingsView): AISettingsView => {
    const openai = { ai: "openai" as const, model: "", effort: "" };
    return { ...ai, claude: { ...ai.claude, enabled: false }, lead: openai, agent: openai };
  };

  const windows = "Windows ではまだ使えません";

  test("Codex を使えない OS では、理由を出してオンにさせず、Claude も外せない。使用率で選ぶための欄は出さない", async () => {
    renderWithApi(<AIPage onDirtyChange={() => {}} />, {
      api: fakeApi({ settings: async () => ({ ...sampleSettings, codexUnavailable: windows }) }),
    });
    const dialog = await load();
    const box = (name: string) => within(dialog).getByRole<HTMLInputElement>("checkbox", { name });
    expect([box("Claude を使う").checked, box("Claude を使う").disabled]).toEqual([true, true]);
    expect([box("Codex を使う").checked, box("Codex を使う").disabled]).toEqual([false, true]);
    expect(within(dialog).getByText(windows)).toBeTruthy();
    expect(within(dialog).queryByRole("radiogroup", { name: "優先する AI" })).toBeNull();
    expect(within(dialog).queryByRole("spinbutton", { name: "使用率の閾値（%）" })).toBeNull();
  });

  test("Codex を使えない OS でも、もうオンなら、オフに戻せる", async () => {
    renderWithApi(<AIPage onDirtyChange={() => {}} />, {
      api: fakeApi({ settings: async () => ({ ...sampleBothAISettings, codexUnavailable: windows }) }),
    });
    const dialog = await load();
    expect(within(dialog).getByRole("checkbox", { name: "Codex を使う" })).toHaveProperty("disabled", false);
  });

  test("オンにした Codex が使えなければ、理由を出し、入力を残す", async () => {
    const user = userEvent.setup();
    const reason = "いまの状態ではできません: Codex にログインしていません。";
    const saveAISettings = vi.fn(async () => {
      throw new ApiError("conflict", reason);
    });
    const setRemote = vi.fn(async () => {});
    const onOpenChange = vi.fn();
    renderWithApi(<AIPage onDirtyChange={onOpenChange} />, { api: fakeApi({ saveAISettings, setRemote }) });
    const dialog = await load();
    const box = (name: string) => within(dialog).getByRole<HTMLInputElement>("checkbox", { name });
    await user.click(box("Codex を使う"));
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await within(dialog).findByText(reason, { exact: false });
    expect(setRemote).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    expect(box("Codex を使う").checked).toBe(true);
  });

  test("新しいタスクの初期値を変えて、AI の設定だけを保存する", async () => {
    const user = userEvent.setup();
    const saveAISettings = vi.fn(async () => {});
    const saveLocations = vi.fn(async () => {});
    const onOpenChange = vi.fn();
    renderWithApi(<AIPage onDirtyChange={onOpenChange} />, {
      api: fakeApi({ saveAISettings, saveLocations }),
    });
    const dialog = await load();
    await user.click(within(dialog).getByRole("button", { name: "エージェントの初期値: Claude 既定" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Claude" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Haiku" }));
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(saveAISettings).toHaveBeenCalledWith({
      ...sampleSettings.ai,
      agent: { ai: "claude", model: "haiku", effort: "" },
    });
    expect(saveLocations).not.toHaveBeenCalled();
  });

  test("エージェントの初期値は自動にでき、片方の AI をオフにしても残る", async () => {
    const user = userEvent.setup();
    const saveAISettings = vi.fn(async () => {});
    renderWithApi(<AIPage onDirtyChange={() => {}} />, {
      api: fakeApi({ settings: async () => sampleBothAISettings, saveAISettings }),
    });
    const dialog = await load();
    await user.click(within(dialog).getByRole("button", { name: "エージェントの初期値: Claude 既定" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "自動" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Codex を使う" }));
    await within(dialog).findByRole("button", { name: "エージェントの初期値: 自動" });
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(saveAISettings).toHaveBeenCalledWith({
        ...sampleBothAISettings.ai,
        openai: { ...sampleBothAISettings.ai.openai, enabled: false },
        agent: { ai: "auto", model: "", effort: "" },
      }),
    );
  });

  test("両方オンなら、自動で選ぶためのモデル、優先、閾値を変えられる。閾値が範囲の外なら保存できない", async () => {
    const user = userEvent.setup();
    const saveAISettings = vi.fn(async () => {});
    renderWithApi(<AIPage onDirtyChange={() => {}} />, {
      api: fakeApi({ settings: async () => sampleBothAISettings, saveAISettings }),
    });
    const dialog = await load();
    await user.click(within(dialog).getByRole("button", { name: "自動で選ぶときのモデル: OpenAI 既定" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "GPT-5.5" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "低" }));
    await user.click(within(dialog).getByRole("radio", { name: "OpenAI" }));
    const threshold = within(dialog).getByRole("spinbutton", { name: "使用率の閾値（%）" });
    const save = within(dialog).getByRole("button", { name: "保存" });
    for (const bad of ["101", "0", "1.5"]) {
      fireEvent.change(threshold, { target: { value: bad } });
      expect(save).toHaveProperty("disabled", true);
    }
    expect(within(dialog).getByText("1〜100 の整数を入力してください")).toBeTruthy();
    fireEvent.change(threshold, { target: { value: "50" } });
    await user.click(save);
    await waitFor(() =>
      expect(saveAISettings).toHaveBeenCalledWith({
        ...sampleBothAISettings.ai,
        openai: { ...sampleBothAISettings.ai.openai, model: "gpt-5.5", effort: "low" },
        preferred: "openai",
        threshold: 50,
      }),
    );
  });

  const openKinds = (dialog: HTMLElement, at = 0) =>
    fireEvent.click(within(dialog).getAllByRole("button", { name: /^▶?作業の種類ごとのモデル/ })[at] as HTMLElement);

  test("作業の種類ごとのモデルを AI ごとに変えられ、変えた種類が見出しに出る", async () => {
    const user = userEvent.setup();
    const saveAISettings = vi.fn(async () => {});
    renderWithApi(<AIPage onDirtyChange={() => {}} />, {
      api: fakeApi({ settings: async () => sampleBothAISettings, saveAISettings }),
    });
    const dialog = await load();
    openKinds(dialog, 1);
    await user.click(within(dialog).getByRole("button", { name: "設計のモデル: OpenAI 既定" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "GPT-5.5" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "低" }));
    expect(await within(dialog).findByText("作業の種類ごとのモデル（設計）")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    const { openai } = sampleBothAISettings.ai;
    await waitFor(() =>
      expect(saveAISettings).toHaveBeenCalledWith({
        ...sampleBothAISettings.ai,
        openai: { ...openai, kinds: { ...openai.kinds, design: { model: "gpt-5.5", effort: "low" } } },
      }),
    );
  });

  test("AI が 1 つでも、自動と、その AI の表だけを選べる。オフの AI の表は残る", async () => {
    const user = userEvent.setup();
    const saveAISettings = vi.fn(async () => {});
    const { claude, openai } = sampleBothAISettings.ai;
    const kinds = { ...claude.kinds, review: { model: "opus", effort: "high" } };
    const agent = { ai: "openai" as const, model: "", effort: "" };
    const ai = { ...sampleBothAISettings.ai, claude: { ...claude, enabled: false, kinds }, lead: agent, agent };
    renderWithApi(<AIPage onDirtyChange={() => {}} />, {
      api: fakeApi({ settings: async () => ({ ...sampleBothAISettings, ai }), saveAISettings }),
    });
    const dialog = await load();
    const group = within(dialog).getByRole("group", { name: "「自動」のエージェントのモデル" });
    expect(within(group).getByText("エージェントに「自動」を選んだときに使います")).toBeTruthy();
    expect(within(group).queryByText("Claude")).toBeNull();
    openKinds(dialog);
    await user.click(within(dialog).getByRole("button", { name: "調査のモデル: OpenAI 既定" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "GPT-5.5" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "低" }));
    await user.click(within(dialog).getByRole("button", { name: "エージェントの初期値: OpenAI 既定" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^自動/ }));
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(saveAISettings).toHaveBeenCalledWith({
        ...ai,
        openai: { ...openai, kinds: { ...openai.kinds, research: { model: "gpt-5.5", effort: "low" } } },
        agent: { ai: "auto", model: "", effort: "" },
      }),
    );
  });

  test("動いている会話がある AI をオフにするときは、確かめてから保存する", async () => {
    const user = userEvent.setup();
    const saveAISettings = vi.fn(async () => {});
    renderWithApi(<AIPage onDirtyChange={() => {}} />, {
      api: fakeApi({ settings: async () => sampleBothAISettings, saveAISettings }),
    });
    const running = sampleTree
      .flatMap((w) => w.tasks.flatMap((t) => t.agents))
      .filter((a) => a.status !== "stopped").length;
    const dialog = await load();
    await user.click(within(dialog).getByRole("checkbox", { name: "Claude を使う" }));
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await screen.findByText(`Claude の会話が ${running} 件動いています。オフにすると停止します。`);
    expect(saveAISettings).not.toHaveBeenCalled();

    // やめても、変えた値は残る
    await user.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Claude を使う" }).checked).toBe(false);
    await user.click(screen.getByRole("button", { name: "保存" }));
    await user.click(await screen.findByRole("button", { name: "オフにして保存" }));
    await waitFor(() => expect(saveAISettings).toHaveBeenCalledWith(claudeOff(sampleBothAISettings.ai)));
  });

  test("動いている会話が無ければ、確かめずに保存する", async () => {
    const user = userEvent.setup();
    const saveAISettings = vi.fn(async () => {});
    renderWithApi(<AIPage onDirtyChange={() => {}} />, {
      api: fakeApi({ settings: async () => sampleBothAISettings, tree: async () => [], saveAISettings }),
    });
    const dialog = await load();
    await user.click(within(dialog).getByRole("checkbox", { name: "Claude を使う" }));
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saveAISettings).toHaveBeenCalledTimes(1));
  });
});
