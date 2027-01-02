import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, test, vi } from "vitest";
import { type AISettingsView, ApiError } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleBothAISettings, sampleSettings, sampleTree } from "../../testing/samples";
import { useTree } from "../workspace/useTree";
import { SettingsDialog } from "./SettingsDialog";

// シェルと同じくツリーを読んでいる状態にする(保存の後の取り直しを確かめるため)
function TreeReader() {
  useTree();
  return null;
}

test("置き場所を外して保存できる", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, { api: fakeApi({ saveLocations }) });
  const dialog = await screen.findByRole("dialog", { name: "設定" });
  const roots = await within(dialog).findByRole("list", { name: "リポジトリの置き場所" });
  // 置き場所ごとの数は sampleRepos から数える
  expect(await within(within(roots).getByRole("group", { name: "/Users/me/src" })).findByText("2 個")).toBeTruthy();

  await user.click(within(dialog).getByRole("button", { name: "/Users/me/src を外す" }));
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(saveLocations).toHaveBeenCalledWith({
    repoRoots: ["/Users/me/ghq"],
    workspaceRoot: "/Users/me/dev/workspaces",
  });
});

test("置き場所を全部外すと保存できない", async () => {
  const user = userEvent.setup();
  renderWithApi(<SettingsDialog open onOpenChange={() => {}} />);
  const dialog = await screen.findByRole("dialog", { name: "設定" });
  await within(dialog).findByRole("list", { name: "リポジトリの置き場所" });

  await user.click(within(dialog).getByRole("button", { name: "/Users/me/ghq を外す" }));
  await user.click(within(dialog).getByRole("button", { name: "/Users/me/src を外す" }));

  expect(within(dialog).getByRole("button", { name: "保存" })).toHaveProperty("disabled", true);
});

test("置き場所の保存のあとの取り込みに失敗しても、設定とツリーを取り直して理由を出す", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {
    throw new ApiError("conflict", "ワークスペースを取り込めませんでした");
  });
  const settings = vi.fn(async () => sampleSettings);
  const tree = vi.fn(async () => []);
  // ツリーはシェルが読んでいる
  renderWithApi(
    <>
      <TreeReader />
      <SettingsDialog open onOpenChange={() => {}} />
    </>,
    { api: fakeApi({ saveLocations, settings, tree }) },
  );
  await waitFor(() => expect(tree).toHaveBeenCalled());
  const dialog = await screen.findByRole("dialog", { name: "設定" });
  await within(dialog).findByRole("list", { name: "リポジトリの置き場所" });
  const before = { settings: settings.mock.calls.length, tree: tree.mock.calls.length };

  await user.click(within(dialog).getByRole("button", { name: "/Users/me/src を外す" }));
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  expect((await within(dialog).findByRole("alert")).textContent).toBe("ワークスペースを取り込めませんでした");
  expect(settings.mock.calls.length).toBeGreaterThan(before.settings);
  expect(tree.mock.calls.length).toBeGreaterThan(before.tree);
});

test("設定のダイアログでは、ワークスペースの置き場所が無ければ保存するときに作ると出す", async () => {
  renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, {
    api: fakeApi({
      checkLocation: async (path) =>
        path === "/Users/me/dev/workspaces" ? { exists: false, repos: 0 } : { exists: true, repos: 2 },
    }),
  });

  expect(await screen.findByText("フォルダがありません。保存時に作成します")).toBeTruthy();
});

test("何も変えずに保存すると、何も保存せずに閉じる", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {});
  const setRemote = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, {
    api: fakeApi({ saveLocations, setRemote }),
  });
  const dialog = await screen.findByRole("dialog", { name: "設定" });
  // 読み込み中は「保存」が押せないので、中身が出てから押す
  await within(dialog).findByRole("list", { name: "リポジトリの置き場所" });
  await user.click(within(dialog).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(saveLocations).not.toHaveBeenCalled();
  expect(setRemote).not.toHaveBeenCalled();
});

// 中身が読み込まれるのを待って、リモート接続のチェックボックスを引く
async function findRemote() {
  const dialog = await screen.findByRole("dialog", { name: "設定" });
  const group = await within(dialog).findByRole("group", { name: "開発中の機能" });
  return { dialog, checkbox: within(group).getByRole<HTMLInputElement>("checkbox", { name: "リモート接続" }) };
}

test("リモート接続を入れて保存すると、リモート接続だけを保存して閉じる", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {});
  const setRemote = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, {
    api: fakeApi({ saveLocations, setRemote }),
  });
  const { dialog, checkbox } = await findRemote();

  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(setRemote).toHaveBeenCalledTimes(1);
  expect(setRemote).toHaveBeenCalledWith(true);
  expect(saveLocations).not.toHaveBeenCalled();
});

test("オンのリモート接続を外して保存できる", async () => {
  const user = userEvent.setup();
  const setRemote = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, {
    api: fakeApi({ settings: async () => ({ ...sampleSettings, remote: true }), setRemote }),
  });
  const { dialog, checkbox } = await findRemote();
  expect(checkbox.checked).toBe(true);

  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(setRemote).toHaveBeenCalledTimes(1);
  expect(setRemote).toHaveBeenCalledWith(false);
});

// 失敗のあとに取り直すと、画面の値が選んだ値と同じになりうるので、触ったら同じでも送る
test("リモート接続を入れてから外して保存すると、オフを保存する", async () => {
  const user = userEvent.setup();
  const setRemote = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, { api: fakeApi({ setRemote }) });
  const { dialog, checkbox } = await findRemote();

  await user.click(checkbox);
  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(setRemote).toHaveBeenCalledTimes(1);
  expect(setRemote).toHaveBeenCalledWith(false);
});

test("置き場所の保存に失敗しても、オフは送られている", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {
    throw new ApiError("validation", "置き場所を保存できませんでした");
  });
  const setRemote = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, {
    api: fakeApi({ settings: async () => ({ ...sampleSettings, remote: true }), saveLocations, setRemote }),
  });
  const { dialog, checkbox } = await findRemote();

  await user.click(within(dialog).getByRole("button", { name: "/Users/me/src を外す" }));
  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  expect((await within(dialog).findByRole("alert")).textContent).toBe("置き場所を保存できませんでした");
  expect(setRemote).toHaveBeenCalledWith(false);
  expect(onOpenChange).not.toHaveBeenCalled();
});

test("オフの保存に失敗して画面の値がオフになっても、もう一度保存すると送られる", async () => {
  const user = userEvent.setup();
  let remote = true;
  // 切断は済んで、保存だけが失敗する
  const setRemote = vi.fn(async () => {});
  setRemote.mockImplementationOnce(async () => {
    remote = false;
    throw new ApiError("internal", "予期しないエラーが起きました");
  });
  const settings = vi.fn(async () => ({ ...sampleSettings, remote }));
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, { api: fakeApi({ settings, setRemote }) });
  const { dialog, checkbox } = await findRemote();

  await user.click(checkbox);
  const before = settings.mock.calls.length;
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  expect((await within(dialog).findByRole("alert")).textContent).toBe("予期しないエラーが起きました");
  await waitFor(() => expect(settings.mock.calls.length).toBeGreaterThan(before));
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(setRemote).toHaveBeenCalledTimes(2);
  expect(setRemote).toHaveBeenLastCalledWith(false);
});

test("保存を押し直すと、前の失敗の理由は消えて、今回の理由が出る", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {
    throw new ApiError("validation", "置き場所を保存できませんでした");
  });
  // 1 回目はオフが成功して置き場所が失敗、2 回目はオフが失敗する
  const setRemote = vi.fn(async () => {});
  setRemote
    .mockResolvedValueOnce(undefined)
    .mockRejectedValue(new ApiError("internal", "予期しないエラーが起きました"));
  renderWithApi(<SettingsDialog open onOpenChange={vi.fn()} />, {
    api: fakeApi({ settings: async () => ({ ...sampleSettings, remote: true }), saveLocations, setRemote }),
  });
  const { dialog, checkbox } = await findRemote();

  await user.click(within(dialog).getByRole("button", { name: "/Users/me/src を外す" }));
  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));
  expect((await within(dialog).findByRole("alert")).textContent).toBe("置き場所を保存できませんでした");

  await user.click(within(dialog).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toBe("予期しないエラーが起きました"));
});

test("置き場所の保存に失敗したら、リモート接続は保存しない", async () => {
  const user = userEvent.setup();
  const saveLocations = vi.fn(async () => {
    throw new ApiError("validation", "置き場所を保存できませんでした");
  });
  const setRemote = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, {
    api: fakeApi({ saveLocations, setRemote }),
  });
  const { dialog, checkbox } = await findRemote();

  await user.click(within(dialog).getByRole("button", { name: "/Users/me/src を外す" }));
  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  expect((await within(dialog).findByRole("alert")).textContent).toBe("置き場所を保存できませんでした");
  expect(setRemote).not.toHaveBeenCalled();
  expect(onOpenChange).not.toHaveBeenCalled();
});

test.each([
  ["オン", false, ["saveLocations", "setRemote true"]],
  ["オフ", true, ["setRemote false", "saveLocations"]],
])("置き場所と一緒に%sにすると、オフは置き場所の前、オンはあとに保存する", async (_, remote, order) => {
  const user = userEvent.setup();
  const calls: string[] = [];
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, {
    api: fakeApi({
      settings: async () => ({ ...sampleSettings, remote }),
      saveLocations: async () => {
        calls.push("saveLocations");
      },
      setRemote: async (on) => {
        calls.push(`setRemote ${on}`);
      },
    }),
  });
  const { dialog, checkbox } = await findRemote();

  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "/Users/me/src を外す" }));
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(calls).toEqual(order);
});

test("リモート接続の保存に失敗したら理由を出して閉じず、もう一度押せば保存できる", async () => {
  const user = userEvent.setup();
  const setRemote = vi.fn(async () => {});
  setRemote.mockRejectedValueOnce(new ApiError("internal", "予期しないエラーが起きました"));
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, { api: fakeApi({ setRemote }) });
  const { dialog, checkbox } = await findRemote();

  await user.click(checkbox);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  expect((await within(dialog).findByRole("alert")).textContent).toBe("予期しないエラーが起きました");
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(checkbox.checked).toBe(true);

  await user.click(within(dialog).getByRole("button", { name: "保存" }));

  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(setRemote).toHaveBeenCalledTimes(2);
  expect(setRemote).toHaveBeenLastCalledWith(true);
});

test("置き場所のフォルダが無くても、リモート接続だけなら保存できる", async () => {
  const user = userEvent.setup();
  const setRemote = vi.fn(async () => {});
  renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, {
    api: fakeApi({ checkLocation: async () => ({ exists: false, repos: 0 }), setRemote }),
  });
  const { dialog, checkbox } = await findRemote();
  await within(dialog).findByText("フォルダがありません。保存時に作成します");

  await user.click(checkbox);
  const save = within(dialog).getByRole("button", { name: "保存" });
  expect(save).toHaveProperty("disabled", false);
  await user.click(save);

  await waitFor(() => expect(setRemote).toHaveBeenCalledTimes(1));
});

// 閉じたあと、同じキャッシュのまま開き直せるようにする
function Reopener() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        開き直す
      </button>
      <SettingsDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

test("保存したあとに開き直すと、新しい値が出る", async () => {
  const user = userEvent.setup();
  let remote = false;
  let answers = true;
  renderWithApi(<Reopener />, {
    api: fakeApi({
      settings: async () => (answers ? { ...sampleSettings, remote } : new Promise<never>(() => {})),
      setRemote: async (on) => {
        remote = on;
      },
    }),
  });
  const first = await findRemote();

  await user.click(first.checkbox);
  await user.click(within(first.dialog).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // 開き直したときの取得は返さず、保存の後に取り直した値が出ることを確かめる
  answers = false;
  await user.click(screen.getByRole("button", { name: "開き直す" }));

  const { checkbox } = await findRemote();
  expect(checkbox.checked).toBe(true);
});

test("クローズ済みのエージェントを残す数だけを保存できる。範囲の外なら保存できない", async () => {
  const user = userEvent.setup();
  const saveKeepClosed = vi.fn(async () => {});
  const saveLocations = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, {
    api: fakeApi({ saveKeepClosed, saveLocations }),
  });
  const field = await screen.findByRole("spinbutton", { name: "クローズ済みのエージェントを残す数" });
  expect(field).toHaveProperty("value", "5");
  const save = screen.getByRole("button", { name: "保存" });

  for (const bad of ["101", "1.5", ""]) {
    fireEvent.change(field, { target: { value: bad } });
    expect(save).toHaveProperty("disabled", true);
  }
  fireEvent.change(field, { target: { value: "0" } });
  await user.click(save);
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(saveKeepClosed.mock.calls).toEqual([[0]]);
  expect(saveLocations).not.toHaveBeenCalled();
});

describe("AI の設定", () => {
  const load = async () => {
    const dialog = await screen.findByRole("dialog", { name: "設定" });
    await within(dialog).findByRole("group", { name: "AI" });
    return dialog;
  };
  const claudeOff = (ai: AISettingsView): AISettingsView => {
    const openai = { ai: "openai" as const, model: "", effort: "" };
    return { ...ai, claude: { ...ai.claude, enabled: false }, lead: openai, agent: openai };
  };

  const windows = "Windows ではまだ使えません";

  test("Codex を使えない OS では、理由を出してオンにさせず、Claude も外せない。使用率で選ぶための欄は出さない", async () => {
    renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, {
      api: fakeApi({ settings: async () => ({ ...sampleSettings, codexUnavailable: windows }) }),
    });
    const dialog = await load();
    const box = (name: string) => within(dialog).getByRole<HTMLInputElement>("checkbox", { name });
    expect([box("Claude を使う").checked, box("Claude を使う").disabled]).toEqual([true, true]);
    expect([box("Codex を使う").checked, box("Codex を使う").disabled]).toEqual([false, true]);
    expect(within(dialog).getByText(windows)).toBeTruthy();
    expect(within(dialog).queryByRole("radiogroup", { name: "優先する AI" })).toBeNull();
    // 数の欄は、閾値が無く、クローズ済みを残す数だけ
    expect(within(dialog).getAllByRole("spinbutton")).toHaveLength(1);
  });

  test("Codex を使えない OS でも、もうオンなら、オフに戻せる", async () => {
    renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, {
      api: fakeApi({ settings: async () => ({ ...sampleBothAISettings, codexUnavailable: windows }) }),
    });
    const dialog = await load();
    expect(within(dialog).getByRole("checkbox", { name: "Codex を使う" })).toHaveProperty("disabled", false);
  });

  test("オンにした Codex が使えなければ、理由と、ほかの変更も保存していないことを出し、入力を残す", async () => {
    const user = userEvent.setup();
    const reason = "いまの状態ではできません: Codex にログインしていません。";
    const saveAISettings = vi.fn(async () => {
      throw new ApiError("conflict", reason);
    });
    const setRemote = vi.fn(async () => {});
    const onOpenChange = vi.fn();
    renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, { api: fakeApi({ saveAISettings, setRemote }) });
    const dialog = await load();
    const box = (name: string) => within(dialog).getByRole<HTMLInputElement>("checkbox", { name });
    await user.click(box("Codex を使う"));
    await user.click(box("リモート接続"));
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await within(dialog).findByText(reason, { exact: false });
    expect(
      within(dialog).getByText(
        "変更はどれも保存していません。オンにした AI をオフに戻すと、ほかの変更を保存できます。",
      ),
    ).toBeTruthy();
    expect(setRemote).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect([box("Codex を使う").checked, box("リモート接続").checked]).toEqual([true, true]);
  });

  test("リモート接続のオフを先に済ませていれば、それだけは済んだと伝える", async () => {
    const user = userEvent.setup();
    renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, {
      api: fakeApi({
        settings: async () => ({ ...sampleSettings, remote: true }),
        setRemote: async () => {},
        saveAISettings: async () => {
          throw new ApiError("conflict", "だめ");
        },
      }),
    });
    const dialog = await load();
    await user.click(within(dialog).getByRole("checkbox", { name: "Codex を使う" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "リモート接続" }));
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await within(dialog).findByText(/^リモート接続はオフにしましたが、ほかの変更は保存していません。/);
  });

  test("新しいタスクの初期値を変えて、AI の設定だけを保存する", async () => {
    const user = userEvent.setup();
    const saveAISettings = vi.fn(async () => {});
    const saveLocations = vi.fn(async () => {});
    const onOpenChange = vi.fn();
    renderWithApi(<SettingsDialog open onOpenChange={onOpenChange} />, {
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
    renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, {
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
    renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, {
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
    renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, {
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
    renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, {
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
    renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, {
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
    renderWithApi(<SettingsDialog open onOpenChange={() => {}} />, {
      api: fakeApi({ settings: async () => sampleBothAISettings, tree: async () => [], saveAISettings }),
    });
    const dialog = await load();
    await user.click(within(dialog).getByRole("checkbox", { name: "Claude を使う" }));
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saveAISettings).toHaveBeenCalledTimes(1));
  });
});
