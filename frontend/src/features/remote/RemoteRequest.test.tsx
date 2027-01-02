import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type Api, ApiError, type RemoteView } from "../../api/client";
import App from "../../App";
import type { AgentEvent, ConnectAgentEvents } from "../../app/agentEvents";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import {
  sampleActiveRemote,
  sampleBlockers,
  sampleRemote,
  sampleSettings,
  sampleUnreadySettings,
} from "../../testing/samples";

// 窓が前にあるか。jsdom には窓の前後が無いので、document.hasFocus を差し替える
let front = true;

beforeEach(() => {
  localStorage.clear();
  front = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => front);
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// 窓を前に出すか後ろへ回して、画面に知らせる
function moveWindow(toFront: boolean) {
  front = toFront;
  fireEvent(window, new Event(toFront ? "focus" : "blur"));
}

type Request = NonNullable<RemoteView["request"]>;
const request: Request = { id: "1", name: "windows-pc", number: "a1b2 c3d4 e5f6 a7b8 c9d0" };
const title = "別の PC が接続の許可を待っています";

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

// 要求を出し入れできる Api でアプリを描く。許可と拒否は、成功すると要求が消える
function setup(overrides: Partial<Api> = {}, initial: RemoteView = sampleRemote) {
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  let status = initial;
  const settle = async () => {
    status = { ...status, request: null };
  };
  const approveRemote = vi.fn<Api["approveRemote"]>(settle);
  const rejectRemote = vi.fn<Api["rejectRemote"]>(settle);
  const send = vi.fn<Api["send"]>(async () => {});
  const listeners = new Set<(e: AgentEvent) => void>();
  const events: ConnectAgentEvents = (onEvent) => {
    listeners.add(onEvent);
    return () => listeners.delete(onEvent);
  };
  const api = fakeApi({
    settings: async () => ({ ...sampleSettings, remote: true }),
    remoteStatus: async () => status,
    checkClose: async () => sampleBlockers,
    approveRemote,
    rejectRemote,
    send,
    ...overrides,
  });
  const { queryClient } = renderWithApi(<App />, { api, events });
  // 要求を差し替えて、画面に取り直させる
  const show = async (next: Request | null = request, changes: Partial<RemoteView> = {}) => {
    status = { ...status, ...changes, request: next };
    await act(() => queryClient.invalidateQueries({ queryKey: ["remote"] }));
    await advance(1);
  };
  const expire = (next: Request | null = null) => {
    status = { ...status, request: next };
  };
  const emit = (e: AgentEvent) => act(() => listeners.forEach((listener) => listener(e)));
  return { user, show, expire, emit, approveRemote, rejectRemote, send };
}

const composerName = "あなたとして warden-tf に送信";
const composer = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: composerName, hidden: true });
// 起動して、会話の入力欄にフォーカスが移るのを待つ
async function start(overrides: Partial<Api> = {}, initial?: RemoteView) {
  const app = setup(overrides, initial);
  await screen.findByRole("textbox", { name: composerName });
  await advance(100);
  await waitFor(() => expect(document.activeElement).toBe(composer()));
  return app;
}

const popup = () => screen.queryByRole("alertdialog", { name: title });
const frame = () => screen.getByRole("alertdialog", { name: title });
const answer = (name: "許可" | "断る") => within(frame()).getByRole<HTMLButtonElement>("button", { name });
const disabled = () => [answer("断る").disabled, answer("許可").disabled];
const focused = () => document.activeElement;
// userEvent.tab は、止められなければ自分でフォーカスを移す。keydown だけを送って、ポップアップが移すことを確かめる
const tab = (shiftKey = false) => fireEvent.keyDown(focused() ?? document.body, { key: "Tab", shiftKey });
// 出てから 1 秒たつと押せる
const arm = () => advance(1000);
function expectUnanswered(app: ReturnType<typeof setup>) {
  expect(app.approveRemote).not.toHaveBeenCalled();
  expect(app.rejectRemote).not.toHaveBeenCalled();
  expect(app.send).not.toHaveBeenCalled();
}

test("入力の途中に出ると、フォーカスは枠に移り、続けて打った Enter と Space では何も起きない", async () => {
  const app = await start();
  await app.user.type(composer(), "push して");
  await app.show();

  const dialog = frame();
  expect(focused()).toBe(dialog);
  const describedBy = document.getElementById(dialog.getAttribute("aria-describedby") ?? "");
  expect(describedBy?.textContent).toContain("相手の名前: windows-pc");
  expect(describedBy?.textContent).toContain("確認番号 a1b2 c3d4 e5f6 a7b8 c9d0");
  expect(describedBy?.textContent).toContain(
    "20 桁すべてが相手の画面の番号と同じなら許可してください。90 秒たつと、断ったことになります",
  );
  expect(describedBy?.textContent).toContain("許可すると、互いのタスクと会話が見えます");
  expect(within(dialog).getByText("windows-pc").getAttribute("title")).toBe("windows-pc");
  // 押す順は「断る」「許可」
  expect(
    within(dialog)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["断る", "許可"]);

  await app.user.keyboard("{Enter} {Enter}");
  await arm();
  await app.user.keyboard("{Enter} {Enter}");
  expectUnanswered(app);
  expect(focused()).toBe(dialog);
  expect(composer().value).toBe("push して");
});

// 名前は相手が決めるので、長くても、名前の行の頭の語と確認番号の行が残るようにする。
// レイアウトは jsdom で確かめられないので、名前だけが縮んで切れる作りであることを見る
test("長い名前は、名前だけを切る", async () => {
  const app = await start();
  const name = "長".repeat(64);
  await app.show({ ...request, name });

  const shown = within(frame()).getByText(name);
  expect(shown.getAttribute("title")).toBe(name);
  expect(shown.className.split(" ")).toEqual(expect.arrayContaining(["min-w-0", "truncate"]));
  const label = shown.previousElementSibling;
  expect(label?.textContent).toBe("相手の名前: ");
  expect(label?.className.split(" ")).toContain("shrink-0");
  expect(within(frame()).getByText(`確認番号 ${request.number}`).contains(shown)).toBe(false);
});

test("出てから 1 秒は押せず、Tab でも移れない。要求が入れ替わると数え直す", async () => {
  const app = await start();
  await app.show();
  await advance(500);
  expect(disabled()).toEqual([true, true]);
  await app.user.click(answer("許可"));
  await app.user.click(answer("断る"));
  tab();
  expect(focused()).toBe(frame());
  expectUnanswered(app);

  await advance(500);
  expect(disabled()).toEqual([false, false]);
  tab();
  tab();
  expect(focused()).toBe(answer("許可"));

  await app.show({ ...request, id: "2" });
  expect(disabled()).toEqual([true, true]);
  // 「許可」に置いたフォーカスを持ち越さない
  expect(focused()).toBe(frame());
  await app.user.keyboard("{Enter}");
  await advance(500);
  expect(disabled()).toEqual([true, true]);
  await advance(500);
  expect(disabled()).toEqual([false, false]);
  expectUnanswered(app);
  await app.user.click(answer("許可"));
  expect(app.approveRemote).toHaveBeenCalledExactlyOnceWith("2");
});

test("Tab は「断る」「許可」の順に回り、外へ出ない。Shift+Tab は逆", async () => {
  const app = await start();
  await app.show();
  await arm();
  const order = (shiftKey: boolean) =>
    [1, 2, 3].map(() => {
      tab(shiftKey);
      return focused()?.textContent;
    });
  expect(order(false)).toEqual(["断る", "許可", "断る"]);
  act(() => frame().focus());
  expect(order(true)).toEqual(["許可", "断る", "許可"]);
  expectUnanswered(app);
});

test.each<["許可" | "断る", number]>([
  ["断る", 1],
  ["許可", 2],
])("キーだけで「%s」を選べる", async (name, tabs) => {
  const app = await start();
  await app.show();
  await arm();
  for (let i = 0; i < tabs; i++) tab();
  await app.user.keyboard("{Enter}");
  const [called, other] =
    name === "許可" ? [app.approveRemote, app.rejectRemote] : [app.rejectRemote, app.approveRemote];
  expect(called).toHaveBeenCalledExactlyOnceWith("1");
  expect(other).not.toHaveBeenCalled();
  await advance(1);
  expect(popup()).toBeNull();
});

test.each<["許可" | "断る"]>([["許可"], ["断る"]])("「%s」を 2 回押しても 1 回だけ送る", async (name) => {
  const send = vi.fn(() => new Promise<void>(() => {}));
  const app = await start(name === "許可" ? { approveRemote: send } : { rejectRemote: send });
  await app.show();
  await arm();
  await app.user.dblClick(answer(name));
  expect(send).toHaveBeenCalledTimes(1);
  // 返事が来るまで両方とも押せず、フォーカスは枠に戻る
  expect(disabled()).toEqual([true, true]);
  expect(focused()).toBe(frame());
  await advance(5000);
  expect(disabled()).toEqual([true, true]);
});

test("返事が来ても、要求が消えるまでは押せない", async () => {
  const approveRemote = vi.fn(async () => {});
  const app = await start({ approveRemote });
  await app.show();
  await arm();
  await app.user.click(answer("許可"));
  await advance(100);
  expect(disabled()).toEqual([true, true]);
});

test("送れなければ理由を中に出し、もう一度押せる", async () => {
  const approveRemote = vi
    .fn<Api["approveRemote"]>()
    .mockRejectedValueOnce(new ApiError("internal", "予期しないエラーが起きました"))
    .mockResolvedValue(undefined);
  const app = await start({ approveRemote });
  await app.show();
  await arm();
  await app.user.click(answer("許可"));
  expect((await within(frame()).findByRole("alert")).textContent).toBe("予期しないエラーが起きました");
  expect(disabled()).toEqual([false, false]);
  await app.user.click(answer("許可"));
  expect(approveRemote).toHaveBeenCalledTimes(2);
});

test("Esc と外側のクリックでは消えず、後ろのボタンもショートカットも動かない", async () => {
  const app = await start();
  await app.show();
  await arm();
  await app.user.keyboard("{Escape}");
  const overlay = document.querySelector(".bg-scrim");
  expect(overlay).not.toBeNull();
  if (overlay) await app.user.click(overlay);
  // 暗い所を押しても、フォーカスは枠に残る(外れると、Tab がポップアップの外へ出る)
  expect(focused()).toBe(frame());
  // userEvent は、本物の画面と同じく pointer-events: none のものを押せない
  await expect(app.user.click(screen.getByRole("button", { name: "新しいタスク", hidden: true }))).rejects.toThrow(
    "pointer-events",
  );
  fireEvent.keyDown(focused() ?? document.body, { key: "s", metaKey: true, shiftKey: true });
  fireEvent.keyDown(focused() ?? document.body, { key: "o", metaKey: true });
  expect(popup()).not.toBeNull();
  expect(screen.getByRole("navigation", { name: "ワークスペースとタスク", hidden: true })).toBeTruthy();
  expect(screen.queryByRole("dialog", { hidden: true })).toBeNull();
  expectUnanswered(app);
});

test("要求が消えるとポップアップも消え、打っていた文を残して入力欄に戻る。読み直しは 30 秒ごと", async () => {
  const app = await start();
  await app.user.type(composer(), "push して");
  composer().setSelectionRange(2, 2);
  await app.show();
  expect(popup()).not.toBeNull();
  // 知らせが来ないまま時間切れになる
  app.expire();
  await advance(30_000);
  await advance(1);
  expect(popup()).toBeNull();
  await waitFor(() => expect(focused()).toBe(composer()));
  expect(composer().value).toBe("push して");
  expect(composer().selectionStart).toBe(2);
});

test("設定がオフなら出ない", async () => {
  const remoteStatus = vi.fn(async () => ({ ...sampleRemote, request }));
  setup({ settings: async () => sampleSettings, remoteStatus });
  await screen.findByRole("textbox", { name: composerName });
  await advance(100);
  expect(popup()).toBeNull();
  expect(remoteStatus).not.toHaveBeenCalled();
});

test("初回の設定画面でも、知らせが来たら出る。閉じても壊れない", async () => {
  const app = setup({ settings: async () => ({ ...sampleUnreadySettings, remote: true }) });
  await screen.findByRole("heading", { name: "はじめに" });
  await advance(10);
  await app.show(null);
  expect(popup()).toBeNull();
  app.expire(request);
  await app.emit({ type: "remote" });
  await advance(200);
  expect(popup()).not.toBeNull();
  await arm();
  await app.user.click(answer("断る"));
  await advance(10);
  expect(popup()).toBeNull();
});

test("出ている間に元の入力欄が消えたら、フォーカスは main に移る", async () => {
  const app = await start();
  const input = document.body.appendChild(document.createElement("input"));
  input.focus();
  await app.show();
  input.remove();
  await app.show(null);
  await waitFor(() => expect(focused()).toBe(screen.getByRole("main")));
});

describe("窓が後ろにあるとき", () => {
  test("何秒たっても押せず、前に来てから 1 秒で押せる", async () => {
    const app = await start();
    front = false;
    await app.show();
    await advance(5000);
    expect(disabled()).toEqual([true, true]);
    tab();
    expect(focused()).toBe(frame());

    await act(async () => moveWindow(true));
    expect(disabled()).toEqual([true, true]);
    await advance(500);
    expect(disabled()).toEqual([true, true]);
    await advance(500);
    expect(disabled()).toEqual([false, false]);
    expectUnanswered(app);
  });

  test("途中で後ろに回ると、すぐ押せなくなり、次に前に来てから数え直す", async () => {
    const app = await start();
    await app.show();
    await advance(700);
    await act(async () => moveWindow(false));
    await advance(5000);
    expect(disabled()).toEqual([true, true]);
    await act(async () => moveWindow(true));
    await advance(700);
    expect(disabled()).toEqual([true, true]);
    await advance(300);
    expect(disabled()).toEqual([false, false]);

    await act(async () => moveWindow(false));
    expect(disabled()).toEqual([true, true]);
  });

  test("「許可」にフォーカスを置いて後ろに回り、戻ってすぐの Enter では送らない", async () => {
    const app = await start();
    await app.show();
    await arm();
    tab();
    tab();
    expect(focused()).toBe(answer("許可"));
    await act(async () => moveWindow(false));
    await act(async () => moveWindow(true));
    await app.user.keyboard("{Enter}");
    await arm();
    await app.user.keyboard("{Enter}");
    expect(focused()).toBe(frame());
    expectUnanswered(app);
  });

  // 窓が前に来たことを受け取れないことがある。押せないままにならないよう、中を一度押せば数え始める
  test.each<[string, () => Element]>([
    ["枠", frame],
    ["「許可」", () => answer("許可")],
    ["「断る」", () => answer("断る")],
    // 本物の画面では、押せないボタンは押した先にならず、下の欄が受ける
    ["ボタンの欄", () => answer("許可").parentElement!],
  ])("知らせが無いまま%sを一度押すと、送らずに数え始める", async (_, target) => {
    const app = await start();
    front = false;
    await app.show();
    await advance(5000);
    await app.user.click(target());
    expectUnanswered(app);
    expect(disabled()).toEqual([true, true]);
    await advance(500);
    expect(disabled()).toEqual([true, true]);
    await advance(500);
    expect(disabled()).toEqual([false, false]);
    expectUnanswered(app);
    await app.user.click(answer("許可"));
    expect(app.approveRemote).toHaveBeenCalledExactlyOnceWith("1");
    expect(app.rejectRemote).not.toHaveBeenCalled();
  });

  test("中を押して数え始めたあとで後ろに回ると、また押せなくなる", async () => {
    const app = await start();
    front = false;
    await app.show();
    await app.user.click(frame());
    await arm();
    expect(disabled()).toEqual([false, false]);
    await act(async () => moveWindow(false));
    expect(disabled()).toEqual([true, true]);
  });

  // WebKit は、押せないボタンの上で押したことを親へ知らせないことがある
  test("押せない間のボタンは、押した先にならないようにする", async () => {
    const app = await start();
    await app.show();
    for (const name of ["許可", "断る"] as const) {
      expect(answer(name).className.split(" ")).toContain("disabled:pointer-events-none");
    }
  });

  test("変換を待って出したときも、前に来てから 1 秒を数え、フォーカスは入力欄に残る", async () => {
    const app = await start();
    front = false;
    fireEvent.compositionStart(composer());
    await app.show();
    await advance(10_000);
    expect(disabled()).toEqual([true, true]);
    expect(focused()).toBe(composer());
    await act(async () => moveWindow(true));
    await arm();
    expect(disabled()).toEqual([false, false]);
    await act(async () => moveWindow(false));
    expect(disabled()).toEqual([true, true]);
    expect(focused()).toBe(composer());
    fireEvent.compositionEnd(composer());
    await advance(1);
    expect(focused()).toBe(frame());
    expectUnanswered(app);
  });
});

// 欄を離れると決まる入力欄は、ポップアップへ移っただけでは決めない
describe("タスクの名前を変えている途中", () => {
  async function renaming() {
    const renameTask = vi.fn<Api["renameTask"]>(async () => {});
    const app = await start({ renameTask });
    await app.user.click(screen.getByRole("button", { name: "タスクのメニュー" }));
    await app.user.click(await screen.findByRole("button", { name: "名前を変更" }));
    const field = await screen.findByRole<HTMLInputElement>("textbox", { name: "タスク名" });
    await waitFor(() => expect(focused()).toBe(field));
    await app.user.keyboard("書きかけ");
    return { ...app, renameTask, field };
  }

  test.each<["許可" | "断る", boolean]>([
    ["許可", false],
    ["断る", false],
    ["断る", true],
  ])("出ても決めず、「%s」のあとは欄に戻って続きを打てる(変換の途中: %s)", async (name, composing) => {
    const app = await renaming();
    if (composing) fireEvent.compositionStart(app.field);
    await app.show();
    if (composing) {
      expect(popup()).toBeNull();
      fireEvent.compositionEnd(app.field);
      await advance(1);
    }
    expect(focused()).toBe(frame());
    expect(app.renameTask).not.toHaveBeenCalled();
    expect(app.field.isConnected).toBe(true);
    expect(app.field.value).toBe("書きかけ");

    await arm();
    await app.user.click(answer(name));
    await advance(10);
    await waitFor(() => expect(focused()).toBe(app.field));
    expect(app.renameTask).not.toHaveBeenCalled();
    await app.user.keyboard("の名前{Enter}");
    expect(app.renameTask).toHaveBeenCalledTimes(1);
    expect(app.renameTask.mock.calls[0]?.[1]).toBe("書きかけの名前");
  });
});

describe("日本語の変換", () => {
  // 変換中のキー。macOS の WebKit は、変換を確定する Enter を isComposing が偽で keyCode 229 にする
  const composingKeys = [
    ["isComposing が真", { key: "Enter", isComposing: true }],
    ["keyCode が 229", { key: "Enter", keyCode: 229 }],
  ] as const;

  function compose(input: HTMLElement) {
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "にほんご" } });
  }

  test.each(composingKeys)("変換中は出ず、終わると出る。確定の Enter(%s)では何も起きない", async (_, enter) => {
    const app = await start();
    compose(composer());
    await app.show();
    fireEvent.keyDown(composer(), enter);
    expect(popup()).toBeNull();
    expect(focused()).toBe(composer());

    fireEvent.compositionEnd(composer());
    // 合図の中ではフォーカスを動かさない
    expect(focused()).toBe(composer());
    fireEvent.keyDown(composer(), enter);
    await advance(1);
    expect(focused()).toBe(frame());
    fireEvent.keyDown(frame(), enter);
    await arm();
    fireEvent.keyDown(frame(), enter);
    await app.user.keyboard("{Enter}");
    expectUnanswered(app);
    expect(composer().value).toBe("にほんご");
  });

  test("続けて次の変換が始まれば、まだ出さない", async () => {
    const app = await start();
    compose(composer());
    await app.show();
    fireEvent.compositionEnd(composer());
    fireEvent.compositionStart(composer());
    await advance(100);
    expect(popup()).toBeNull();
    fireEvent.compositionEnd(composer());
    await advance(1);
    expect(popup()).not.toBeNull();
  });

  test.each(composingKeys)(
    "10 秒たつと変換中でも出るが、フォーカスは入力欄に残り、終わると枠へ移る(%s)",
    async (_, enter) => {
      const app = await start();
      compose(composer());
      await app.show();
      await advance(9000);
      expect(popup()).toBeNull();
      await advance(1000);
      expect(popup()).not.toBeNull();
      expect(focused()).toBe(composer());
      // 後ろは押せない
      expect(document.body.style.pointerEvents).toBe("none");
      fireEvent.keyDown(composer(), enter);
      await arm();
      expect(focused()).toBe(composer());
      fireEvent.keyDown(composer(), enter);
      expectUnanswered(app);

      fireEvent.compositionEnd(composer());
      expect(focused()).toBe(composer());
      fireEvent.keyDown(composer(), enter);
      await advance(1);
      expect(focused()).toBe(frame());
      fireEvent.keyDown(frame(), enter);
      expectUnanswered(app);

      await app.user.click(answer("断る"));
      await advance(10);
      await waitFor(() => expect(focused()).toBe(composer()));
      expect(composer().value).toBe("にほんご");
    },
  );

  test("待つ間に要求が消えたら、出さない", async () => {
    const app = await start();
    compose(composer());
    await app.show();
    await app.show(null);
    fireEvent.compositionEnd(composer());
    await advance(20_000);
    expect(popup()).toBeNull();
  });

  test.each<[string, (input: HTMLInputElement) => void]>([
    ["欄が消えて", (input) => input.remove()],
    ["欄からフォーカスが外れて", (input) => input.blur()],
  ])("%s、変換の終わりが届かなくても出る", async (_, lose) => {
    const app = await start();
    const input = document.body.appendChild(document.createElement("input"));
    input.focus();
    fireEvent.compositionStart(input);
    await app.show();
    expect(popup()).toBeNull();
    lose(input);
    await advance(500);
    expect(focused()).toBe(frame());
    input.remove();
  });
});

describe("ほかのものが開いているとき", () => {
  type App = ReturnType<typeof setup>;
  // 開いて手を付け、消えたあとに残っていることを確かめる関数を返す
  type Open = (app: App) => Promise<() => void>;

  const pickerName = /^(モデル|リード): /;
  const under: [string, Open][] = [
    [
      "新しいタスクのダイアログ",
      async ({ user }) => {
        await user.click(screen.getByRole("button", { name: "新しいタスク" }));
        const dialog = await screen.findByRole("dialog", { name: /に新しいタスク/ });
        const name = within(dialog).getByRole<HTMLInputElement>("textbox", { name: "タスク名" });
        await user.type(name, "書きかけ");
        return () => {
          expect(dialog.isConnected).toBe(true);
          expect(name.value).toBe("書きかけ");
          expect(focused()).toBe(name);
        };
      },
    ],
    [
      "設定画面",
      async ({ user }) => {
        await user.click(screen.getByRole("button", { name: "設定" }));
        const nav = screen.getByRole("navigation", { name: "設定の分類" });
        await user.click(within(nav).getByRole("button", { name: "リモート接続" }));
        const page = await screen.findByRole("region", { name: "リモート接続" });
        const remote = within(page).getByRole<HTMLInputElement>("checkbox", { name: "リモート接続" });
        await user.click(remote);
        return () => {
          expect(page.isConnected).toBe(true);
          expect(remote.checked).toBe(false);
          expect(focused()).toBe(remote);
        };
      },
    ],
    [
      "シート",
      async ({ user }) => {
        await user.click(screen.getByRole("button", { name: "ワークスペース home-lab" }));
        await user.click(screen.getByRole("button", { name: "home-lab を削除" }));
        const sheet = await screen.findByRole("dialog", { name: "home-lab を削除しますか?" });
        const removeDir = await within(sheet).findByRole<HTMLInputElement>("checkbox", { name: /も削除/ });
        await user.click(removeDir);
        const checked = removeDir.checked;
        return () => {
          expect(sheet.isConnected).toBe(true);
          expect(removeDir.checked).toBe(checked);
          expect(focused()).toBe(removeDir);
        };
      },
    ],
    [
      "メニュー",
      async ({ user }) => {
        await user.click(screen.getByRole("button", { name: "タスクのメニュー" }));
        const menu = await screen.findByRole("dialog");
        const item = within(menu).getAllByRole("button")[0]!;
        act(() => item.focus());
        return () => {
          expect(menu.isConnected).toBe(true);
          expect(focused()).toBe(item);
        };
      },
    ],
    [
      "モデルのメニュー",
      async ({ user }) => {
        await user.click(screen.getByRole("button", { name: pickerName }));
        const menu = await screen.findByRole("menu");
        const item = within(menu).getAllByRole("menuitem")[0]!;
        act(() => item.focus());
        return () => {
          expect(menu.isConnected).toBe(true);
          expect(focused()).toBe(item);
        };
      },
    ],
  ];

  const answers: [string, (app: App) => Promise<void>][] = [
    [
      "許可",
      async (app) => {
        tab();
        tab();
        await app.user.keyboard("{Enter}");
        expect(app.approveRemote).toHaveBeenCalledTimes(1);
      },
    ],
    [
      "断る",
      async (app) => {
        await app.user.click(answer("断る"));
        expect(app.rejectRemote).toHaveBeenCalledTimes(1);
      },
    ],
    [
      "時間切れ",
      async (app) => {
        await app.show(null);
      },
    ],
  ];

  describe.each(under)("%s", (_, open) => {
    test.each(answers)("%sで消えても、下は開いたままで、入力とフォーカスが戻る", async (_name, respond) => {
      const app = await start();
      const check = await open(app);
      await app.show();
      expect(focused()).toBe(frame());
      // Esc は一番手前だけに届き、下のものは閉じない
      await app.user.keyboard("{Escape}");
      await arm();
      await respond(app);
      await advance(10);
      expect(popup()).toBeNull();
      await waitFor(check);
    });
  });

  // 出た瞬間に、打ちかけの操作で別のものが開いた場合。後ろは押せないので fireEvent で開く
  const late: [string, string | RegExp, string][] = [
    ["ダイアログ", "新しいタスク", "dialog"],
    ["メニュー", "タスクのメニュー", "dialog"],
    ["モデルのメニュー", pickerName, "menu"],
  ];

  test.each(late)("出ている間に%sが開いても、ポップアップが手前で押せる", async (_, opener, role) => {
    // あとから開いたもの。読み上げから隠れていると名前では引けないので、role だけで引く
    const opened = () => screen.getByRole(role, { hidden: true });
    const app = await start();
    await app.show();
    await arm();
    const button = screen.getByRole("button", { name: opener, hidden: true });
    // モデルのメニューは click でなく、押し始めかキーで開く
    if (role === "menu") fireEvent.keyDown(button, { key: "Enter" });
    else fireEvent.click(button);
    await advance(10);

    // 出し直すので、読み上げから隠れず(popup は隠れたものを引かない)、後ろに置かれ、1 秒を数え直す
    expect(opened().compareDocumentPosition(frame())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(focused()).toBe(frame());
    expect(disabled()).toEqual([true, true]);
    await arm();
    await app.user.click(answer("許可"));
    expect(app.approveRemote).toHaveBeenCalledTimes(1);
    await advance(10);
    expect(popup()).toBeNull();
    // 戻り先は、あとから開いたものの中
    await waitFor(() => expect(opened().contains(focused())).toBe(true));
  });
});

test.each<["許可" | "断る"]>([["許可"], ["断る"]])(
  "取り消しの確かめの間に出ても取り消さず、「%s」のあとは確かめに戻る",
  async (name) => {
    const revokeRemote = vi.fn<Api["revokeRemote"]>(async () => {});
    const app = await start({ revokeRemote }, sampleActiveRemote);
    await app.user.click(await screen.findByRole("button", { name: /^リモート接続/ }));
    await app.user.click(await screen.findByRole("button", { name: "取り消す" }));
    const confirm = await screen.findByRole("dialog", { name: "相手の取り消し" });
    const revoke = within(confirm).getByRole<HTMLButtonElement>("button", { name: "取り消す" });
    // 「取り消す」にフォーカスを置いたところで出る
    act(() => revoke.focus());
    await app.show();
    expect(focused()).toBe(frame());
    await app.user.keyboard("{Enter} {Escape}");
    await arm();
    await app.user.keyboard("{Enter}");
    await app.user.click(answer(name));
    await advance(10);
    expect(popup()).toBeNull();
    expect(confirm.isConnected).toBe(true);
    await waitFor(() => expect(confirm.contains(focused())).toBe(true));
    expect(revokeRemote).not.toHaveBeenCalled();
  },
);

test("出ている間に下の確かめが閉じたら、答えたあとはリモート接続のダイアログに戻る", async () => {
  const app = await start({}, sampleActiveRemote);
  await app.user.click(await screen.findByRole("button", { name: /^リモート接続/ }));
  await app.user.click(await screen.findByRole("button", { name: "取り消す" }));
  await app.show();
  // 相手の側で取り消されて、一覧から消える
  await app.show(request, { peers: [] });
  await arm();
  await app.user.click(answer("許可"));
  await advance(10);
  expect(popup()).toBeNull();
  expect(screen.queryByRole("dialog", { name: "相手の取り消し" })).toBeNull();
  await waitFor(() => expect(screen.getByRole("dialog", { name: "リモート接続" }).contains(focused())).toBe(true));
});
