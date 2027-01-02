import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { type Api, ApiError, type RemoteView } from "../../api/client";
import { clearNotice, useNotice } from "../../app/notice";
import { Shell } from "../../app/Shell";
import { failing, fakeApi, pending } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleActiveRemote, sampleRemote, sampleSettings } from "../../testing/samples";
import { RemoteDialog } from "./RemoteDialog";

afterEach(() => {
  vi.useRealTimers();
  // 通知はアプリ全体で 1 つのストアなので、テストごとに消す
  clearNotice();
});

const code = sampleActiveRemote.code;
const offer: RemoteView = { ...sampleActiveRemote, peers: [] };

function open(overrides: Partial<Api> = {}) {
  const user = userEvent.setup();
  const onOpenChange = vi.fn();
  const result = renderWithApi(<RemoteDialog onOpenChange={onOpenChange} />, { api: fakeApi(overrides) });
  return { user, onOpenChange, ...result };
}

const region = (name: string) => screen.findByRole("region", { name });
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const field = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });

async function fill(user: ReturnType<typeof userEvent.setup>, address: string, text: string) {
  await region("相手の PC につなぐ");
  if (address) await user.type(field("アドレス"), address);
  if (text) await user.type(field("接続コード"), text);
}

// 外から終わらせる connectRemote
function held() {
  let resolve = () => {};
  let reject: (e: Error) => void = () => {};
  const connectRemote = vi.fn<Api["connectRemote"]>(
    () =>
      new Promise<void>((ok, ng) => {
        resolve = ok;
        reject = ng;
      }),
  );
  return { connectRemote, resolve: () => act(async () => resolve()), reject: (e: Error) => act(async () => reject(e)) };
}

const sidebarRemote = () => screen.queryByRole("button", { name: "リモート接続" });
const sidebarReady = () => screen.findByRole("heading", { level: 1, name: "fix-warden-login" });

test.each<[string, Api["settings"]]>([
  ["オフ(初期値)", async () => sampleSettings],
  ["読み込み中", pending],
  ["読み込み失敗", failing],
])("設定が%sならサイドバーに出さず、状態を読まない", async (_, load) => {
  const settings = vi.fn(load);
  const remoteStatus = vi.fn(fakeApi().remoteStatus);
  renderWithApi(<Shell />, { api: fakeApi({ settings, remoteStatus }) });
  await sidebarReady();
  await waitFor(() => expect(settings).toHaveBeenCalled());
  await act(async () => {});
  expect(sidebarRemote()).toBeNull();
  expect(remoteStatus).not.toHaveBeenCalled();
});

test("オンならサイドバーのボタンからダイアログが開き、途中でオフになれば閉じる", async () => {
  const user = userEvent.setup();
  let remote = true;
  const { queryClient } = renderWithApi(<Shell />, {
    api: fakeApi({ settings: async () => ({ ...sampleSettings, remote }) }),
  });
  await sidebarReady();
  const open = await screen.findByRole("button", { name: "リモート接続" });
  await user.click(open);
  const dialog = await screen.findByRole("dialog", { name: "リモート接続" });
  expect(within(dialog).getByText(/ほかの人からもらった接続コードは入れないでください/)).toBeTruthy();
  expect(
    within(dialog).getByText(/つなぐと、互いのタスクと会話が見えます。会話に書かれた内容は、そのまま見えます/),
  ).toBeTruthy();
  expect(within(dialog).getByText(/相手からの送信は、相手ごとに許可するまで受け付けません/)).toBeTruthy();

  remote = false;
  await act(() => queryClient.invalidateQueries({ queryKey: ["settings"] }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(sidebarRemote()).toBeNull();
});

test("コードを作成すると、コードとアドレスが出てコピーできる", async () => {
  let status: RemoteView = sampleRemote;
  const issueRemoteCode = vi.fn(async () => {
    status = offer;
  });
  const copyText = vi.fn(async () => {});
  const { user } = open({ remoteStatus: async () => status, issueRemoteCode, copyText });
  const here = within(await region("この PC につなぐ"));
  await user.click(here.getByRole("button", { name: "接続コードを作成" }));

  expect(await here.findByText(code)).toBeTruthy();
  expect(issueRemoteCode).toHaveBeenCalledTimes(1);
  const addresses = within(here.getByRole("list", { name: "この PC のアドレス" })).getAllByRole("listitem");
  expect(addresses.map((li) => li.textContent)).toEqual(["192.168.1.10 en0", "10.0.0.5 en1"]);
  expect(here.getByRole("button", { name: "接続コードを再作成" })).toBeTruthy();

  await user.click(here.getByRole("button", { name: "コピー" }));
  expect(copyText).toHaveBeenCalledWith(code);
  expect(await here.findByRole("button", { name: "コピー済み" })).toBeTruthy();
});

test("コードを作成できなければ理由を出す", async () => {
  const { user } = open({
    issueRemoteCode: () => Promise.reject(new ApiError("conflict", "ポート 28460 で待ち受けられません")),
  });
  await region("この PC につなぐ");
  await user.click(button("接続コードを作成"));
  expect((await screen.findByRole("alert")).textContent).toBe("ポート 28460 で待ち受けられません");
});

test("コードが無くなったら消える", async () => {
  let status = offer;
  const { queryClient } = open({ remoteStatus: async () => status });
  expect(await screen.findByText(code)).toBeTruthy();

  status = sampleRemote;
  await act(() => queryClient.invalidateQueries({ queryKey: ["remote"] }));
  await waitFor(() => expect(screen.queryByText(code)).toBeNull());
  expect(screen.queryByRole("list", { name: "この PC のアドレス" })).toBeNull();
  expect(screen.queryByRole("button", { name: "コピー" })).toBeNull();
  expect(button("接続コードを作成")).toBeTruthy();
});

test("アドレスとコードを入れて接続すると、入れた値を渡し、欄が空になる", async () => {
  const connectRemote = vi.fn(async () => {});
  const { user } = open({ connectRemote });
  await fill(user, "192.168.1.20", code);
  await user.click(button("接続"));
  expect(connectRemote).toHaveBeenCalledWith("192.168.1.20", code);
  await waitFor(() => expect(field("アドレス").value).toBe(""));
  expect(field("接続コード").value).toBe("");
});

test("つながらなければ理由を出し、入れた値を残す。欄を変えたら理由を消す", async () => {
  const reason = "いまの状態ではできません: 相手の PC に断られました。相手の PC で新しい接続コードを作成してください";
  const { user } = open({ connectRemote: () => Promise.reject(new ApiError("conflict", reason)) });
  await fill(user, "192.168.1.20", code);
  await user.click(button("接続"));
  expect((await screen.findByRole("alert")).textContent).toBe(reason);
  expect(field("アドレス").value).toBe("192.168.1.20");
  expect(field("接続コード").value).toBe(code);

  await user.type(field("アドレス"), "1");
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

test.each<[string, string, string]>([
  ["どちらも", "", ""],
  ["アドレスが", "", code],
  ["コードが", "192.168.1.20", ""],
  ["空白だけで", "  ", "  "],
])("%s空なら「接続」を押せず、Enter でも送らない", async (_, address, text) => {
  const connectRemote = vi.fn(async () => {});
  const { user } = open({ connectRemote });
  await fill(user, address, text);
  expect(button("接続").disabled).toBe(true);
  await user.type(field("接続コード"), "{Enter}");
  expect(connectRemote).not.toHaveBeenCalled();
});

test("待っているあいだは、ボタンでも Enter でも二重に送らない", async () => {
  const { connectRemote, resolve } = held();
  const { user } = open({ connectRemote });
  await fill(user, "192.168.1.20", code);
  await user.type(field("接続コード"), "{Enter}");
  await waitFor(() => expect(button("接続").disabled).toBe(true));

  await user.click(button("接続"));
  await user.type(field("アドレス"), "{Enter}");
  await user.type(field("接続コード"), "{Enter}");
  expect(connectRemote).toHaveBeenCalledTimes(1);
  // 待っているあいだの書き換えは、成功で消えてしまうので受けない
  expect(field("アドレス").readOnly).toBe(true);
  expect(field("接続コード").readOnly).toBe(true);

  await resolve();
  await waitFor(() => expect(field("アドレス").value).toBe(""));
});

test("日本語の変換中の Enter では送らない", async () => {
  const connectRemote = vi.fn(async () => {});
  const { user } = open({ connectRemote });
  await fill(user, "my-pc", code);
  expect(fireEvent.keyDown(field("アドレス"), { key: "Enter", isComposing: true })).toBe(false);
  expect(connectRemote).not.toHaveBeenCalled();
});

function NoticeProbe() {
  return <p data-testid="notice">{useNotice()?.message}</p>;
}
const notice = () => screen.getByTestId("notice").textContent;

// 接続を送ってダイアログを閉じ、返事は呼び出し側で終わらせる
async function sendAndClose() {
  const connection = held();
  const user = userEvent.setup();
  let remote = true;
  const settings = vi.fn(async () => ({ ...sampleSettings, remote }));
  renderWithApi(
    <>
      <Shell />
      <NoticeProbe />
    </>,
    { api: fakeApi({ settings, connectRemote: connection.connectRemote }) },
  );
  await sidebarReady();
  await user.click(await screen.findByRole("button", { name: "リモート接続" }));
  await fill(user, "192.168.1.20", code);
  await user.click(button("接続"));
  await user.click(button("閉じる"));
  const turnOff = () => {
    remote = false;
  };
  return { ...connection, user, settings, turnOff };
}

const unreachable = "いまの状態ではできません: 相手の PC に届きません";

test("閉じたあとに成功しても、何も起こさない", async () => {
  const { user, resolve } = await sendAndClose();
  await user.click(screen.getByRole("button", { name: "設定" }));
  const dialog = await screen.findByRole("dialog", { name: "設定" });
  await resolve();
  expect(screen.getByRole("dialog", { name: "設定" })).toBe(dialog);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(notice()).toBe("");
});

test("閉じたあとに失敗したら、理由を通知に出す。開いているダイアログは変えない", async () => {
  const { user, reject } = await sendAndClose();
  await user.click(screen.getByRole("button", { name: "設定" }));
  const dialog = await screen.findByRole("dialog", { name: "設定" });
  await reject(new ApiError("conflict", unreachable));
  await waitFor(() => expect(notice()).toBe(unreachable));
  expect(screen.getByRole("dialog", { name: "設定" })).toBe(dialog);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("設定をオフにして打ち切られた分は、通知しない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { reject, settings, turnOff } = await sendAndClose();
  // 画面が持っている設定は、まだオンのまま
  turnOff();
  const reads = settings.mock.calls.length;
  await reject(new ApiError("conflict", "いまの状態ではできません: リモート接続がオフです"));
  await waitFor(() => expect(settings.mock.calls.length).toBeGreaterThan(reads));
  await advance(10);
  expect(notice()).toBe("");
});

test("閉じて開き直しても、返事を待つあいだは送れない。そのあとの失敗は通知に出す", async () => {
  const { user, connectRemote, reject } = await sendAndClose();
  await user.click(screen.getByRole("button", { name: "リモート接続" }));
  await fill(user, "192.168.1.30", code);
  expect(button("接続").disabled).toBe(true);
  expect(button("接続").getAttribute("aria-busy")).toBe("true");
  await user.click(button("接続"));
  await user.type(field("接続コード"), "{Enter}");
  expect(connectRemote).toHaveBeenCalledTimes(1);

  await reject(new ApiError("conflict", unreachable));
  await waitFor(() => expect(notice()).toBe(unreachable));
  await waitFor(() => expect(button("接続").disabled).toBe(false));
  expect(field("アドレス").value).toBe("192.168.1.30");
});

test("開いたまま失敗したら、理由はダイアログの中だけに出す", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup();
  renderWithApi(
    <>
      <RemoteDialog onOpenChange={() => {}} />
      <NoticeProbe />
    </>,
    {
      api: fakeApi({
        // オフだと、どこで失敗しても通知されない
        settings: async () => ({ ...sampleSettings, remote: true }),
        connectRemote: () => Promise.reject(new ApiError("conflict", unreachable)),
      }),
    },
  );
  await fill(user, "192.168.1.20", code);
  await user.click(button("接続"));
  expect((await screen.findByRole("alert")).textContent).toBe(unreachable);
  await advance(10);
  expect(notice()).toBe("");
});

test("成功したら「アドレス」の欄へ移り、相手の一覧の変化は読み上げる", async () => {
  let status: RemoteView = sampleRemote;
  const { user } = open({
    remoteStatus: async () => status,
    connectRemote: async () => {
      status = { ...sampleActiveRemote, code: "" };
    },
  });
  const peers = within(await region("相手の PC"));
  const live = peers.getByText("覚えている PC はありません").closest('[aria-live="polite"]');
  expect(live).not.toBeNull();
  await fill(user, "192.168.1.20", code);
  await user.click(button("接続"));
  await waitFor(() => expect(document.activeElement).toBe(field("アドレス")));
  expect(live?.contains(peers.getByText("windows-pc"))).toBe(true);
});

// 偽の時計では findBy と waitFor が進まないので、時計を進めて流し切る
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

test("コードがある間だけ 30 秒ごとに読み直し、期限の切れたコードを消す", async () => {
  vi.useFakeTimers();
  let status = offer;
  const remoteStatus = vi.fn(async () => status);
  open({ remoteStatus });
  await advance(0);
  expect(screen.getByText(code)).toBeTruthy();

  // 知らせが来ないまま、期限が切れる
  status = sampleRemote;
  await advance(29_000);
  expect(remoteStatus).toHaveBeenCalledTimes(1);
  await advance(1_000);
  // 取り直した結果の描き直しは、次のタイマーで届く
  await advance(1);
  expect(screen.queryByText(code)).toBeNull();
  expect(remoteStatus).toHaveBeenCalledTimes(2);

  await advance(90_000);
  expect(remoteStatus).toHaveBeenCalledTimes(2);
});

test("読み直しに失敗しても、出ている内容を消さない", async () => {
  vi.useFakeTimers();
  const remoteStatus = vi
    .fn<Api["remoteStatus"]>()
    .mockResolvedValueOnce(sampleActiveRemote)
    .mockRejectedValue(new ApiError("internal", "予期しないエラーが起きました"));
  open({ remoteStatus });
  await advance(0);
  await advance(30_000);
  expect(remoteStatus).toHaveBeenCalledTimes(2);
  expect(screen.getByText("windows-pc")).toBeTruthy();
  expect(screen.getByText(code)).toBeTruthy();
});

test("相手は、名前の横に「接続中」を、下に小さく確認番号を出す。名前の文字はそのまま出す", async () => {
  // 状態に見える文を入れた名前
  const name = `<b>接続中 ${"long-pc-name-".repeat(4)}</b>`;
  open({
    remoteStatus: async () => ({
      ...sampleActiveRemote,
      peers: [
        ...sampleActiveRemote.peers,
        {
          id: "peer-2",
          name,
          number: "0000 1111 2222 3333 4444",
          address: null,
          connected: true,
          problem: null,
          canListTasks: true,
          canReadTimeline: false,
          canSend: false,
          acceptsSend: false,
        },
      ],
    }),
  });
  const peers = within(await region("相手の PC"));
  // 1 行目が名前と状態(名前は相手が決めた文字で、状態とは別の要素)、そのあとに確認番号と操作
  expect(peers.getAllByRole("listitem").map((li) => Array.from(li.children, (child) => child.textContent))).toEqual([
    ["windows-pc接続中", "確認番号 a1b2 c3d4 e5f6 a7b8 c9d0", "この PC への送信: 許可していません許可する", "取り消す"],
    [`${name}接続中`, "確認番号 0000 1111 2222 3333 4444", "この PC への送信: 許可していません許可する", "取り消す"],
  ]);
  expect(peers.getByText(name).getAttribute("title")).toBe(name);
  // 確認番号は、状態より小さい字で出す
  expect(peers.getAllByText(/^確認番号 /)[0]!.className.split(" ")).toContain("text-2xs");
  expect(peers.queryByText("覚えている PC はありません")).toBeNull();
});

test("相手がいなければ、そう出す", async () => {
  open();
  const peers = within(await region("相手の PC"));
  expect(peers.getByText("覚えている PC はありません")).toBeTruthy();
  expect(peers.queryByRole("listitem")).toBeNull();
});

test.each<[string, RemoteView]>([
  ["相手がいなくても", sampleRemote],
  ["相手がいても", sampleActiveRemote],
])("%s、自動でつなぎ直すことと、止め方を出す", async (_, status) => {
  open({ remoteStatus: async () => status });
  const peers = within(await region("相手の PC"));
  expect(
    peers.getByText(
      "切断されても、両方の tsumugi が動いていてリモート接続がオンなら、自動でつなぎ直します。つながらないようにするには、「取り消す」を押してください",
    ),
  ).toBeTruthy();
});

test("状態を読めなければ理由を出し、再試行で出る", async () => {
  const remoteStatus = vi
    .fn<Api["remoteStatus"]>()
    .mockRejectedValueOnce(new ApiError("internal", "予期しないエラーが起きました"))
    .mockResolvedValue(sampleActiveRemote);
  const { user } = open({ remoteStatus });
  expect(await screen.findByText("予期しないエラーが起きました")).toBeTruthy();
  await user.click(button("再試行"));
  expect(await region("相手の PC")).toBeTruthy();
});

test("相手の許可を待つ間は、この PC の確認番号を読み上げる。閉じて開き直しても出て、終われば消える", async () => {
  let status: RemoteView = { ...sampleRemote, waitingNumber: null };
  const api = { remoteStatus: async () => status };
  const first = open(api);
  const connect = within(await region("相手の PC につなぐ"));
  expect(connect.queryByText(/確認番号/)).toBeNull();
  // 読み上げの範囲は、出す前から置いておく
  const live = (await region("相手の PC につなぐ")).querySelector('[aria-live="polite"]');
  expect(live).not.toBeNull();

  status = { ...sampleRemote, waitingNumber: "a1b2 c3d4 e5f6 a7b8 c9d0" };
  await act(() => first.queryClient.invalidateQueries({ queryKey: ["remote"] }));
  const note = await connect.findByText("相手の PC で 90 秒以内に許可してください");
  expect(live?.contains(note)).toBe(true);
  expect(live?.contains(connect.getByText("この PC の確認番号 a1b2 c3d4 e5f6 a7b8 c9d0"))).toBe(true);

  first.unmount();
  const second = open(api);
  expect(await screen.findByText("この PC の確認番号 a1b2 c3d4 e5f6 a7b8 c9d0")).toBeTruthy();

  status = sampleRemote;
  await act(() => second.queryClient.invalidateQueries({ queryKey: ["remote"] }));
  await waitFor(() => expect(screen.queryByText(/確認番号/)).toBeNull());
  expect(screen.queryByText("相手の PC で 90 秒以内に許可してください")).toBeNull();
});

const connectedPeer = sampleActiveRemote.peers[0]!;
const lostPeer: RemoteView["peers"][number] = {
  id: "peer-2",
  name: "mac-mini",
  number: "0000 1111 2222 3333 4444",
  address: null,
  connected: false,
  problem: null,
  canListTasks: false,
  canReadTimeline: false,
  canSend: false,
  acceptsSend: false,
};
const remembered = (...peers: RemoteView["peers"]): RemoteView => ({ ...sampleRemote, peers });

test("切れている相手は「切断中」と出し、理由があればそのまま出す", async () => {
  const problem = "相手の PC で取り消された可能性があります";
  open({ remoteStatus: async () => remembered(connectedPeer, { ...lostPeer, problem }) });
  const [first, second] = within(await region("相手の PC")).getAllByRole("listitem");
  expect(within(second!).getByText("切断中")).toBeTruthy();
  expect(within(second!).getByText("確認番号 0000 1111 2222 3333 4444")).toBeTruthy();
  expect(within(second!).getByText(problem)).toBeTruthy();
  expect(first!.textContent).not.toContain(problem);
});

test("状態は、接続中を緑、切断中を赤で、色だけでなく印と文言で出す", async () => {
  open({ remoteStatus: async () => remembered(connectedPeer, lostPeer) });
  const [first, second] = within(await region("相手の PC")).getAllByRole("listitem");
  const on = within(first!).getByText("接続中");
  const off = within(second!).getByText("切断中");
  expect(on.className.split(" ")).toContain("text-connected");
  expect(off.className.split(" ")).toContain("text-disconnected");
  // 印は形が違い、読み上げない(文言が読み上げられる)
  const marks = [on, off].map((state) => state.querySelector("svg"));
  expect(marks.map((mark) => mark?.getAttribute("aria-hidden"))).toEqual(["true", "true"]);
  expect(marks[0]!.innerHTML).not.toBe(marks[1]!.innerHTML);
});

test("待ち受けられない理由を出し、コードの作成と接続の欄は残す", async () => {
  const listenError = "ポート 28460 で待ち受けられません";
  open({ remoteStatus: async () => ({ ...remembered(lostPeer), listenError }) });
  expect((await screen.findByRole("alert")).textContent).toBe(listenError);
  expect(button("接続コードを作成")).toBeTruthy();
  expect(field("アドレス")).toBeTruthy();
});

test("使えないときは理由を出し、コードの作成と接続の欄を出さない", async () => {
  const blocked = "この PC で、別の tsumugi がリモート接続を使っています";
  open({ remoteStatus: async () => ({ ...sampleRemote, blocked }) });
  expect((await screen.findByRole("alert")).textContent).toBe(blocked);
  expect(screen.queryByRole("button", { name: "接続コードを作成" })).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByText("覚えている PC はありません")).toBeNull();
});

const confirmName = "相手の取り消し";
const confirm = () => screen.getByRole("dialog", { name: confirmName });
const confirmShown = () => screen.queryByRole("dialog", { name: confirmName });
const inConfirm = (name: string) => within(confirm()).getByRole<HTMLButtonElement>("button", { name });
const alsoThere = "相手の PC でも取り消してください";

// 覚えた相手を持ち、取り消すと一覧から消える
function openRemembered(peers: RemoteView["peers"], overrides: Partial<Api> = {}) {
  let status = remembered(...peers);
  const set = (...next: RemoteView["peers"]) => {
    status = remembered(...next);
  };
  const revokeRemote = vi.fn<Api["revokeRemote"]>(async (id) => set(...status.peers.filter((p) => p.id !== id)));
  const result = open({ remoteStatus: async () => status, revokeRemote, ...overrides });
  const reload = () => act(() => result.queryClient.invalidateQueries({ queryKey: ["remote"] }));
  return { ...result, revokeRemote, set, reload };
}

async function askRevoke(user: ReturnType<typeof userEvent.setup>, name: string) {
  const row = within(await region("相手の PC"))
    .getByText(name)
    .closest("li");
  await user.click(within(row!).getByRole("button", { name: "取り消す" }));
}

test.each<[string, RemoteView["peers"][number], boolean]>([
  ["接続中の", connectedPeer, false],
  ["切れている", lostPeer, true],
])("%s相手の確かめ", async (_, peer, lost) => {
  const { user, revokeRemote } = openRemembered([peer]);
  await askRevoke(user, peer.name);
  expect(confirm().textContent).toContain(
    `${peer.name} を取り消しますか? すぐに切断し、もう一度つなぐには新しい接続コードと許可が要ります`,
  );
  expect(within(confirm()).queryByText(alsoThere) !== null).toBe(lost);
  expect(revokeRemote).not.toHaveBeenCalled();
});

test("切れていて理由の無い相手も取り消せて、一覧から消える", async () => {
  const { user, revokeRemote } = openRemembered([connectedPeer, lostPeer]);
  await askRevoke(user, lostPeer.name);
  await user.click(inConfirm("取り消す"));
  expect(revokeRemote).toHaveBeenCalledExactlyOnceWith("peer-2");
  await waitFor(() => expect(confirmShown()).toBeNull());
  expect(screen.queryByText(lostPeer.name)).toBeNull();
  expect(screen.getByText(connectedPeer.name)).toBeTruthy();
  // 押した行は消えたので、フォーカスは下のダイアログの中に残る
  const below = screen.getByRole("dialog", { name: "リモート接続" });
  await waitFor(() => expect(below.contains(document.activeElement)).toBe(true));
});

test("取り消しをやめると、呼ばない", async () => {
  const { user, revokeRemote } = openRemembered([connectedPeer]);
  await askRevoke(user, connectedPeer.name);
  await user.click(inConfirm("キャンセル"));
  await waitFor(() => expect(confirmShown()).toBeNull());
  await askRevoke(user, connectedPeer.name);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(confirmShown()).toBeNull());
  expect(screen.getByRole("dialog", { name: "リモート接続" })).toBeTruthy();
  expect(revokeRemote).not.toHaveBeenCalled();
});

test("取り消せなければ理由を確かめの中に出し、状態を取り直して、もう一度押せる", async () => {
  const reason = "切断しましたが、取り消しを保存できませんでした。もう一度「取り消す」を押してください";
  const revokeRemote = vi
    .fn<Api["revokeRemote"]>()
    .mockRejectedValueOnce(new ApiError("conflict", reason))
    .mockResolvedValue(undefined);
  const remoteStatus = vi.fn(async () => remembered(connectedPeer));
  const { user } = open({ remoteStatus, revokeRemote });
  await askRevoke(user, connectedPeer.name);
  const reads = remoteStatus.mock.calls.length;
  await user.click(inConfirm("取り消す"));
  expect((await within(confirm()).findByRole("alert")).textContent).toBe(reason);
  expect(remoteStatus.mock.calls.length).toBeGreaterThan(reads);
  await user.click(inConfirm("取り消す"));
  expect(revokeRemote).toHaveBeenCalledTimes(2);
});

test("つながっていた相手への取り消しは、送ったあとに切れても失敗しても、相手の PC での操作を求めない", async () => {
  let fail: (e: unknown) => void = () => {};
  const revokeRemote = () => new Promise<void>((_, reject) => (fail = reject));
  const { user, set, reload } = openRemembered([connectedPeer], { revokeRemote });
  await askRevoke(user, connectedPeer.name);
  await user.click(inConfirm("取り消す"));
  set({ ...connectedPeer, connected: false });
  await reload();
  expect(await screen.findByText(/^切断中/)).toBeTruthy();
  expect(within(confirm()).queryByText(alsoThere)).toBeNull();

  fail(new ApiError("conflict", "保存できませんでした"));
  expect(await within(confirm()).findByRole("alert")).toBeTruthy();
  expect(within(confirm()).queryByText(alsoThere)).toBeNull();
});

test("送っている間は、開き直しても二重に送らない", async () => {
  const revokeRemote = vi.fn<Api["revokeRemote"]>(() => new Promise<void>(() => {}));
  const { user } = openRemembered([connectedPeer], { revokeRemote });
  await askRevoke(user, connectedPeer.name);
  await user.click(inConfirm("取り消す"));
  await waitFor(() => expect(inConfirm("取り消す").disabled).toBe(true));
  await user.click(inConfirm("取り消す"));

  await user.click(inConfirm("キャンセル"));
  await askRevoke(user, connectedPeer.name);
  expect(inConfirm("取り消す").disabled).toBe(true);
  expect(revokeRemote).toHaveBeenCalledTimes(1);
});

test("確かめの文は接続の状態に合わせて変わり、相手が消えたら閉じて、戻っても開かない", async () => {
  const { user, set, reload, revokeRemote } = openRemembered([connectedPeer]);
  await askRevoke(user, connectedPeer.name);
  expect(within(confirm()).queryByText(alsoThere)).toBeNull();

  set({ ...connectedPeer, connected: false });
  await reload();
  expect(await within(confirm()).findByText(alsoThere)).toBeTruthy();

  set();
  await reload();
  await waitFor(() => expect(confirmShown()).toBeNull());
  set(connectedPeer);
  await reload();
  expect(await screen.findByText(connectedPeer.name)).toBeTruthy();
  expect(confirmShown()).toBeNull();
  expect(revokeRemote).not.toHaveBeenCalled();
});

// レイアウトは jsdom で確かめられないので、折り返せる作りであることを見る
test("確かめの中の長い名前は、途中で折り返す", async () => {
  const name = "n".repeat(64);
  const { user } = openRemembered([{ ...connectedPeer, name }]);
  await askRevoke(user, name);
  expect(within(confirm()).getByText(name).closest("p")?.className.split(" ")).toContain("break-words");
});

const addressName = "アドレスの変更";
const addressDialog = () => screen.getByRole("dialog", { name: addressName });
const addressShown = () => screen.queryByRole("dialog", { name: addressName });
const inAddress = (name: string) => within(addressDialog()).getByRole<HTMLButtonElement>("button", { name });
const addressInput = () => within(addressDialog()).getByRole<HTMLInputElement>("textbox", { name: "アドレス" });
const keptNote = "今の接続はそのままで、次につなぐときから使います";

// この PC がコードを入れた相手
const joinedPeer = { ...connectedPeer, address: "192.168.1.10" };

async function askAddress(user: ReturnType<typeof userEvent.setup>, name: string) {
  const row = within(await region("相手の PC"))
    .getByText(name)
    .closest("li");
  await user.click(within(row!).getByRole("button", { name: "アドレスを変更" }));
}

async function retype(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.clear(addressInput());
  if (text) await user.type(addressInput(), text);
}

test("アドレスのある相手にだけ、アドレスの行とボタンを出す", async () => {
  open({ remoteStatus: async () => remembered(joinedPeer, lostPeer) });
  const [first, second] = within(await region("相手の PC")).getAllByRole("listitem");
  expect(within(first!).getByText("アドレス 192.168.1.10")).toBeTruthy();
  const change = within(first!).getByRole("button", { name: "アドレスを変更" });
  expect(document.getElementById(change.getAttribute("aria-describedby")!)?.textContent).toBe(joinedPeer.name);
  expect(within(second!).queryByRole("button", { name: "アドレスを変更" })).toBeNull();
  expect(within(second!).queryByText(/^アドレス/)).toBeNull();
});

test.each<[string, boolean]>([
  ["接続中", true],
  ["切断中", false],
])("%sの相手のアドレスを直すと、入れた値を渡して閉じる", async (_, connected) => {
  const peer = { ...joinedPeer, connected };
  const changeRemoteAddress = vi.fn(async () => {});
  const { user } = openRemembered([peer], { changeRemoteAddress });
  await askAddress(user, peer.name);
  expect(within(addressDialog()).getByText(peer.name).closest("p")?.className.split(" ")).toContain("break-words");
  expect(addressInput().value).toBe("192.168.1.10");
  expect(document.activeElement).toBe(addressInput());
  expect(within(addressDialog()).queryByText(keptNote) !== null).toBe(connected);

  await retype(user, "192.168.1.30");
  await user.click(inAddress("変更"));
  expect(changeRemoteAddress).toHaveBeenCalledExactlyOnceWith(peer.id, "192.168.1.30");
  await waitFor(() => expect(addressShown()).toBeNull());
  expect(screen.getByRole("dialog", { name: "リモート接続" })).toBeTruthy();
});

test("Enter でも送る。日本語の変換中の Enter では送らない", async () => {
  const changeRemoteAddress = vi.fn(async () => {});
  const { user } = openRemembered([joinedPeer], { changeRemoteAddress });
  await askAddress(user, joinedPeer.name);
  expect(fireEvent.keyDown(addressInput(), { key: "Enter", isComposing: true })).toBe(false);
  expect(changeRemoteAddress).not.toHaveBeenCalled();
  await user.type(addressInput(), "{Enter}");
  expect(changeRemoteAddress).toHaveBeenCalledTimes(1);
});

test("空白だけなら「変更」を押せず、Enter でも送らない", async () => {
  const changeRemoteAddress = vi.fn(async () => {});
  const { user } = openRemembered([joinedPeer], { changeRemoteAddress });
  await askAddress(user, joinedPeer.name);
  await retype(user, "  ");
  expect(inAddress("変更").disabled).toBe(true);
  await user.type(addressInput(), "{Enter}");
  expect(changeRemoteAddress).not.toHaveBeenCalled();
});

test("変更をやめると呼ばず、開き直すと今の値から始める", async () => {
  const changeRemoteAddress = vi.fn(async () => {});
  const { user } = openRemembered([joinedPeer], { changeRemoteAddress });
  await askAddress(user, joinedPeer.name);
  await retype(user, "192.168.1.30");
  await user.click(inAddress("キャンセル"));
  await waitFor(() => expect(addressShown()).toBeNull());
  await askAddress(user, joinedPeer.name);
  expect(addressInput().value).toBe("192.168.1.10");
  expect(changeRemoteAddress).not.toHaveBeenCalled();
});

test("直せなければ理由を中に出し、入れた値を残す。欄を変えたら消して、もう一度送れる", async () => {
  const reason = "アドレスを確かめてください";
  const changeRemoteAddress = vi
    .fn<Api["changeRemoteAddress"]>()
    .mockRejectedValueOnce(new ApiError("validation", reason))
    .mockResolvedValue(undefined);
  const remoteStatus = vi.fn(async () => remembered(joinedPeer));
  const { user } = open({ remoteStatus, changeRemoteAddress });
  await askAddress(user, joinedPeer.name);
  await retype(user, "http://192.168.1.30");
  const reads = remoteStatus.mock.calls.length;
  await user.click(inAddress("変更"));
  expect((await within(addressDialog()).findByRole("alert")).textContent).toBe(reason);
  expect(addressInput().value).toBe("http://192.168.1.30");
  expect(remoteStatus.mock.calls.length).toBeGreaterThan(reads);

  await retype(user, "192.168.1.30");
  await waitFor(() => expect(within(addressDialog()).queryByRole("alert")).toBeNull());
  await user.click(inAddress("変更"));
  await waitFor(() => expect(addressShown()).toBeNull());
});

test("送っている間は、開き直しても二重に送らない", async () => {
  const changeRemoteAddress = vi.fn<Api["changeRemoteAddress"]>(() => new Promise<void>(() => {}));
  const { user } = openRemembered([joinedPeer], { changeRemoteAddress });
  await askAddress(user, joinedPeer.name);
  await user.type(addressInput(), "{Enter}");
  await waitFor(() => expect(inAddress("変更").disabled).toBe(true));
  expect(addressInput().readOnly).toBe(true);
  await user.type(addressInput(), "{Enter}");

  await user.click(inAddress("キャンセル"));
  await askAddress(user, joinedPeer.name);
  expect(inAddress("変更").disabled).toBe(true);
  await user.type(addressInput(), "{Enter}");
  expect(changeRemoteAddress).toHaveBeenCalledTimes(1);
});

test("返事を待つ間に開き直すと送った値で始まり、成功したあとも前のアドレスを送らない", async () => {
  let resolve = () => {};
  const changeRemoteAddress = vi.fn<Api["changeRemoteAddress"]>(() => new Promise<void>((ok) => (resolve = ok)));
  const { user } = openRemembered([joinedPeer], { changeRemoteAddress });
  await askAddress(user, joinedPeer.name);
  await retype(user, "192.168.1.30");
  await user.click(inAddress("変更"));
  await user.click(inAddress("キャンセル"));
  await askAddress(user, joinedPeer.name);
  expect(addressInput().value).toBe("192.168.1.30");

  await act(async () => resolve());
  await waitFor(() => expect(inAddress("変更").disabled).toBe(false));
  await user.click(inAddress("変更"));
  expect(changeRemoteAddress.mock.calls.map(([, address]) => address)).toEqual(["192.168.1.30", "192.168.1.30"]);
});

test("読み直しでアドレスが変わっても、入力中の値は変えない", async () => {
  const { user, set, reload } = openRemembered([joinedPeer]);
  await askAddress(user, joinedPeer.name);
  await retype(user, "192.168.1.3");
  set({ ...joinedPeer, address: "192.168.1.40", connected: false });
  await reload();
  await waitFor(() => expect(within(addressDialog()).queryByText(keptNote)).toBeNull());
  expect(addressInput().value).toBe("192.168.1.3");
});

test.each<[string, RemoteView["peers"]]>([
  ["相手が一覧から消える", []],
  ["アドレスの役が無くなる", [{ ...joinedPeer, address: null }]],
])("%sと閉じ、戻っても開かない", async (_, next) => {
  const { user, set, reload } = openRemembered([joinedPeer]);
  await askAddress(user, joinedPeer.name);
  set(...next);
  await reload();
  await waitFor(() => expect(addressShown()).toBeNull());
  set(joinedPeer);
  await reload();
  expect(await screen.findByText("アドレス 192.168.1.10")).toBeTruthy();
  expect(addressShown()).toBeNull();
});

const renewName = "鍵の再作成";
const renewDialog = () => screen.getByRole("dialog", { name: renewName });
const renewShown = () => screen.queryByRole("dialog", { name: renewName });
const inRenew = (name: string) => within(renewDialog()).getByRole<HTMLButtonElement>("button", { name });
const renewLead =
  "鍵を再作成しますか? 次の PC をすべて忘れ、すぐに切断します。もう一度つなぐには、新しい接続コードと許可が要ります";
const renewLeadEmpty = "鍵を再作成しますか? すぐに切断します。もう一度つなぐには、新しい接続コードと許可が要ります";
const renewLeadBroken =
  "鍵を再作成しますか? 覚えている PC をすべて忘れます。もう一度つなぐには、新しい接続コードと許可が要ります";
const renewUnreadable =
  "読めないので、一覧は出せません。先に、設定でリモート接続をオフにしてからオンに戻し、直らないか試してください";
const oldRecords =
  "切断中の PC には古い記録が残ります。相手の PC でも取り消してください。鍵が漏れた疑いがあるときは、すべての相手の PC で、この PC が一覧に残っていないか確かめてください";
const renewLeaked = "鍵が漏れた疑いがあるときは、すべての相手の PC で、この PC が一覧に残っていないか確かめてください";
const keyed = (...peers: RemoteView["peers"]): RemoteView => ({ ...remembered(...peers), canRenewKey: true });
const unreadable = "この PC の鍵か、覚えた相手の記録を読めないので、リモート接続を使えません";
const brokenView: RemoteView = { ...sampleRemote, blocked: unreadable, canRenewKey: true };

// 状態を差し替えられる。作り直すと空になる
function openKeyed(initial: RemoteView, overrides: Partial<Api> = {}) {
  let status = initial;
  const set = (next: RemoteView) => {
    status = next;
  };
  const renewRemoteKey = vi.fn<Api["renewRemoteKey"]>(async () => set(sampleRemote));
  const result = open({ remoteStatus: async () => status, renewRemoteKey, ...overrides });
  const reload = () => act(() => result.queryClient.invalidateQueries({ queryKey: ["remote"] }));
  return { ...result, renewRemoteKey, set, reload };
}

async function askRenew(user: ReturnType<typeof userEvent.setup>) {
  const section = within(await region("この PC の鍵"));
  await user.click(section.getByRole("button", { name: "鍵を再作成" }));
}

// 確かめに出ている相手。1 件ごとの、名前と状態
const forgotten = () =>
  within(renewDialog())
    .queryAllByRole("listitem")
    .map((li) => Array.from(li.children, (child) => child.textContent));

// 確かめの中の段落
const paragraphs = () => Array.from(renewDialog().querySelectorAll("p"), (p) => p.textContent);

test.each<[string, RemoteView, boolean]>([
  ["作り直せる", keyed(), true],
  ["使えない理由があっても作り直せる", brokenView, true],
  ["鍵が無い", sampleRemote, false],
  ["作り直せない理由で使えない", { ...sampleRemote, blocked: "別の tsumugi が使っています" }, false],
])("%sとき、「鍵を再作成」を出すかを分ける", async (_, status, shown) => {
  open({ remoteStatus: async () => status });
  await screen.findByRole("dialog", { name: "リモート接続" });
  await waitFor(() => expect(screen.queryByText(/覚えている PC はありません|使っています|使えません/)).not.toBeNull());
  expect(screen.queryByRole("button", { name: "鍵を再作成" }) !== null).toBe(shown);
  expect(screen.queryByRole("region", { name: "この PC の鍵" }) !== null).toBe(shown);
});

test("確かめに覚えている相手が全部出て、やめると呼ばない", async () => {
  const name = "n".repeat(64);
  const { user, renewRemoteKey } = openKeyed(keyed(connectedPeer, { ...lostPeer, name }));
  await askRenew(user);
  expect(paragraphs()).toEqual([renewLead, oldRecords]);
  expect(forgotten()).toEqual([
    [connectedPeer.name, "接続中"],
    [name, "切断中"],
  ]);
  expect(within(renewDialog()).getByText(name).className.split(" ")).toContain("break-words");
  // 長い一覧は中でスクロールし、キーボードでもスクロールできる
  const list = within(renewDialog()).getByRole("group", { name: "忘れる PC" });
  expect(list.className.split(" ")).toContain("overflow-y-auto");
  expect(list.tabIndex).toBe(0);

  await user.click(inRenew("キャンセル"));
  await waitFor(() => expect(renewShown()).toBeNull());
  await askRenew(user);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(renewShown()).toBeNull());
  expect(screen.getByRole("dialog", { name: "リモート接続" })).toBeTruthy();
  expect(renewRemoteKey).not.toHaveBeenCalled();
});

test("相手がいなければ、一覧と切断中の PC の文は出さず、漏れた疑いの文は出す", async () => {
  const { user } = openKeyed(keyed());
  await askRenew(user);
  expect(paragraphs()).toEqual([renewLeadEmpty, renewLeaked]);
  expect(within(renewDialog()).queryByRole("group")).toBeNull();
});

test("記録が壊れているときは、一覧の代わりに読めないことを出す", async () => {
  const { user, renewRemoteKey } = openKeyed(brokenView);
  await askRenew(user);
  expect(paragraphs()).toEqual([renewLeadBroken, renewUnreadable, oldRecords]);
  expect(within(renewDialog()).queryByRole("listitem")).toBeNull();
  await user.click(inRenew("再作成"));
  expect(renewRemoteKey).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(renewShown()).toBeNull());
});

test("送る前は、読み直しに合わせて接続の状態と相手の増減を出す", async () => {
  const { user, set, reload } = openKeyed(keyed(connectedPeer));
  await askRenew(user);
  set(keyed({ ...connectedPeer, connected: false }, lostPeer));
  await reload();
  await waitFor(() =>
    expect(forgotten()).toEqual([
      [connectedPeer.name, "切断中"],
      [lostPeer.name, "切断中"],
    ]),
  );
  set(keyed());
  await reload();
  await waitFor(() => expect(paragraphs()).toEqual([renewLeadEmpty, renewLeaked]));
});

test("送る前に作り直せなくなったら閉じて、戻っても開かない", async () => {
  const { user, set, reload, renewRemoteKey } = openKeyed(keyed(connectedPeer));
  await askRenew(user);
  set({ ...sampleRemote, blocked: "別の tsumugi が使っています" });
  await reload();
  await waitFor(() => expect(renewShown()).toBeNull());
  set(keyed(connectedPeer));
  await reload();
  expect(await region("この PC の鍵")).toBeTruthy();
  expect(renewShown()).toBeNull();
  expect(renewRemoteKey).not.toHaveBeenCalled();
});

test.each<[string, RemoteView, string[]]>([
  ["相手がいる", keyed(connectedPeer), [renewLead, oldRecords]],
  ["壊れている", brokenView, [renewLeadBroken, renewUnreadable, oldRecords]],
])("%sとき、送ったあとは返事が来るまで閉じず、送った時点の文を出し続ける", async (_, initial, shown) => {
  let finish = () => {};
  const renewRemoteKey = () => new Promise<void>((resolve) => (finish = resolve));
  const { user, set, reload } = openKeyed(initial, { renewRemoteKey });
  await askRenew(user);
  const sent = forgotten();
  await user.click(inRenew("再作成"));
  set(sampleRemote);
  await reload();
  await waitFor(() => expect(screen.queryByRole("region", { name: "この PC の鍵", hidden: true })).toBeNull());
  expect(paragraphs()).toEqual(shown);
  expect(forgotten()).toEqual(sent);

  await act(async () => finish());
  await waitFor(() => expect(renewShown()).toBeNull());
  // 開いたボタンは消えたので、フォーカスは下のダイアログの中に残る
  const below = screen.getByRole("dialog", { name: "リモート接続" });
  await waitFor(() => expect(below.contains(document.activeElement)).toBe(true));
});

test("作り直せなければ理由を中に出し、今の状態に合わせて、もう一度押せる", async () => {
  const reason = "鍵を消せませんでした。もう一度試してください";
  let fail: (e: unknown) => void = () => {};
  const renewRemoteKey = vi
    .fn<Api["renewRemoteKey"]>()
    .mockImplementationOnce(() => new Promise<void>((_, reject) => (fail = reject)))
    .mockResolvedValue(undefined);
  const remoteStatus = vi.fn(async () => keyed(connectedPeer));
  const { user } = open({ remoteStatus, renewRemoteKey });
  await askRenew(user);
  await user.click(inRenew("再作成"));
  remoteStatus.mockResolvedValue(brokenView);
  const reads = remoteStatus.mock.calls.length;
  await act(async () => fail(new ApiError("conflict", reason)));
  expect((await within(renewDialog()).findByRole("alert")).textContent).toBe(reason);
  expect(remoteStatus.mock.calls.length).toBeGreaterThan(reads);
  await waitFor(() => expect(paragraphs()).toContain(renewLeadBroken));
  await user.click(inRenew("再作成"));
  expect(renewRemoteKey).toHaveBeenCalledTimes(2);
});

test("送っている間は、開き直しても二重に送らず、送った時点の相手を出す", async () => {
  const renewRemoteKey = vi.fn<Api["renewRemoteKey"]>(() => new Promise<void>(() => {}));
  const { user, set, reload } = openKeyed(keyed(connectedPeer), { renewRemoteKey });
  await askRenew(user);
  await user.click(inRenew("再作成"));
  await waitFor(() => expect(inRenew("再作成").disabled).toBe(true));
  await user.click(inRenew("再作成"));
  await user.click(inRenew("キャンセル"));
  set(keyed());
  await reload();
  await askRenew(user);
  expect(inRenew("再作成").disabled).toBe(true);
  expect(forgotten()).toEqual([[connectedPeer.name, "接続中"]]);
  expect(renewRemoteKey).toHaveBeenCalledTimes(1);
});

const renewFailure = "鍵を再作成できませんでした。もう一度試してください";

test("失敗のあと別の tsumugi が使っていたら、理由だけを出して閉じず、作り直せるまで押せない", async () => {
  let fail: (e: unknown) => void = () => {};
  const renewRemoteKey = () => new Promise<void>((_, reject) => (fail = reject));
  const { user, set, reload } = openKeyed(keyed(connectedPeer), { renewRemoteKey });
  await askRenew(user);
  await user.click(inRenew("再作成"));
  set({ ...sampleRemote, blocked: "別の tsumugi が使っています", canRenewKey: false });
  await act(async () => fail(new ApiError("conflict", renewFailure)));
  await waitFor(() => expect(paragraphs()).toEqual([renewFailure]));
  expect(screen.queryByRole("region", { name: "この PC の鍵", hidden: true })).toBeNull();
  expect(forgotten()).toEqual([]);
  expect(inRenew("再作成").disabled).toBe(true);

  set(keyed(connectedPeer));
  await reload();
  await waitFor(() => expect(inRenew("再作成").disabled).toBe(false));
  expect(paragraphs()).toEqual([renewLead, oldRecords, renewFailure]);
});

// 確かめを開いて送る。失敗は fail で起こす
async function sendRenew() {
  let fail: (e: unknown) => void = () => {};
  const renewRemoteKey = () => new Promise<void>((_, reject) => (fail = reject));
  const user = userEvent.setup();
  renderWithApi(
    <>
      <RemoteDialog onOpenChange={() => {}} />
      <NoticeProbe />
    </>,
    { api: fakeApi({ remoteStatus: async () => keyed(connectedPeer), renewRemoteKey }) },
  );
  await askRenew(user);
  await user.click(inRenew("再作成"));
  return { user, fail: () => act(async () => fail(new ApiError("conflict", renewFailure))) };
}

test("確かめを開いたままの失敗は中に出すだけで、通知しない", async () => {
  const { fail } = await sendRenew();
  await fail();
  expect((await within(renewDialog()).findByRole("alert")).textContent).toBe(renewFailure);
  expect(notice()).toBe("");
});

test.each<[string, boolean]>([
  ["閉じたあと", false],
  ["閉じて開き直したあと", true],
])("%sの失敗は通知で知らせる", async (_, reopen) => {
  const { user, fail } = await sendRenew();
  await user.click(inRenew("キャンセル"));
  await waitFor(() => expect(renewShown()).toBeNull());
  if (reopen) await askRenew(user);
  await fail();
  await waitFor(() => expect(notice()).toBe(renewFailure));
});

const sendLine = /^この PC への送信: /;
const allowConfirm = () => screen.getByRole("dialog", { name: "送信の許可" });
const allowShown = () => screen.queryByRole("dialog", { name: "送信の許可" });
const inAllow = (name: string) => within(allowConfirm()).getByRole<HTMLButtonElement>("button", { name });
// 見出しの × も読み上げは「閉じる」なので、文のあるボタンを引く
const allowClose = () =>
  within(allowConfirm())
    .getAllByRole<HTMLButtonElement>("button", { name: "閉じる" })
    .find((b) => b.textContent === "閉じる")!;
const peerRow = async () => within(await region("相手の PC")).getByRole("listitem");
const askAllow = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(within(await peerRow()).getByRole("button", { name: "許可する" }));
const stop = async () => within(await peerRow()).getByRole<HTMLButtonElement>("button", { name: "許可をやめる" });
const accepting = { ...connectedPeer, acceptsSend: true };

// 覚えた相手を持ち、許可を変えると一覧に出る
function openSending(peer: RemoteView["peers"][number], overrides: Partial<Api> = {}) {
  let status = remembered(peer);
  const set = (next: RemoteView["peers"][number]) => {
    status = remembered(next);
  };
  const remoteStatus = vi.fn(async () => status);
  const setRemoteSend = vi.fn<Api["setRemoteSend"]>(async (_, allow) => set({ ...peer, acceptsSend: allow }));
  const result = open({ remoteStatus, setRemoteSend, ...overrides });
  return { ...result, set, remoteStatus, setRemoteSend };
}

test.each([
  ["接続中", connectedPeer],
  ["切断中", lostPeer],
])("%sの相手も、確かめて「許可する」を押すまで許可を送らない", async (_, peer) => {
  const { user, setRemoteSend } = openSending(peer);
  expect(within(await peerRow()).getByText(sendLine).textContent).toBe("この PC への送信: 許可していません");
  await askAllow(user);
  expect(allowConfirm().textContent).toContain(
    `${peer.name} からこの PC のエージェントに指示を送れるようにします。エージェントを通じて、この PC でコマンドを動かせます。コマンドは、この PC で確認を出さずに動くことがあります。自分の PC だけを許可してください`,
  );
  await user.click(inAllow("キャンセル"));
  await waitFor(() => expect(allowShown()).toBeNull());
  expect(setRemoteSend).not.toHaveBeenCalled();

  await askAllow(user);
  await user.click(inAllow("許可する"));
  await waitFor(() => expect(allowShown()).toBeNull());
  expect(setRemoteSend.mock.calls).toEqual([[peer.id, true]]);
  expect(within(await peerRow()).getByText(sendLine).textContent).toBe("この PC への送信: 許可しています");
});

test("同じ名前の相手が 2 台あっても、確かめに押した相手の確認番号を出し、その相手を許可する", async () => {
  const setRemoteSend = vi.fn<Api["setRemoteSend"]>(async () => {});
  const second = { ...lostPeer, name: connectedPeer.name };
  const { user } = open({ remoteStatus: async () => remembered(connectedPeer, second), setRemoteSend });
  const [, other] = within(await region("相手の PC")).getAllByRole("listitem");
  await user.click(within(other!).getByRole("button", { name: "許可する" }));
  expect(within(allowConfirm()).getByText(`確認番号 ${second.number}`)).toBeTruthy();
  expect(allowConfirm().textContent).not.toContain(connectedPeer.number);
  await user.click(inAllow("許可する"));
  expect(setRemoteSend.mock.calls).toEqual([[second.id, true]]);
});

test("許可の保存を待つ間は「閉じる」になり、閉じても許可は通る", async () => {
  let resolve = () => {};
  const setRemoteSend = vi.fn<Api["setRemoteSend"]>(
    () =>
      new Promise<void>((ok) => {
        resolve = () => {
          opened.set(accepting);
          ok();
        };
      }),
  );
  const opened = openSending(connectedPeer, { setRemoteSend });
  await askAllow(opened.user);
  await opened.user.click(inAllow("許可する"));
  await waitFor(() => expect(allowClose()).toBeTruthy());
  expect(within(allowConfirm()).queryByRole("button", { name: "キャンセル" })).toBeNull();
  await opened.user.click(allowClose());
  await waitFor(() => expect(allowShown()).toBeNull());
  expect(setRemoteSend).toHaveBeenCalledTimes(1);

  await act(async () => resolve());
  await waitFor(async () => expect(await sendButtons()).toEqual(["許可をやめる"]));
  expect(within(await peerRow()).getByText(sendLine).textContent).toBe("この PC への送信: 許可しています");
});

test("許可をやめるときは確かめない", async () => {
  const { user, setRemoteSend } = openSending(accepting);
  await user.click(await stop());
  expect(allowShown()).toBeNull();
  expect(setRemoteSend.mock.calls).toEqual([[accepting.id, false]]);
  expect(await within(await peerRow()).findByRole("button", { name: "許可する" })).toBeTruthy();
});

test("許可できなければ理由を確かめの中に出し、状態を取り直して、もう一度押せる", async () => {
  const reason = "送信の許可を保存できませんでした。もう一度試してください";
  const setRemoteSend = vi
    .fn<Api["setRemoteSend"]>()
    .mockRejectedValueOnce(new ApiError("conflict", reason))
    .mockResolvedValue(undefined);
  const { user, remoteStatus } = openSending(connectedPeer, { setRemoteSend });
  await askAllow(user);
  const reads = remoteStatus.mock.calls.length;
  await user.click(inAllow("許可する"));
  expect((await within(allowConfirm()).findByRole("alert")).textContent).toBe(reason);
  expect(inAllow("キャンセル")).toBeTruthy();
  expect(remoteStatus.mock.calls.length).toBeGreaterThan(reads);
  await user.click(inAllow("許可する"));
  expect(setRemoteSend).toHaveBeenCalledTimes(2);
});

const notStopped = "いまは送信を止めています。保存できませんでした";
const sendButtons = async () =>
  within(await peerRow())
    .queryAllByRole("button", { name: /^許可/ })
    .map((b) => b.textContent);

test("許可をやめられなければ、理由を相手の行に出し、押し直して成功すると消える", async () => {
  let failing = true;
  const opened = openSending(accepting, {
    setRemoteSend: async () => {
      // バックエンドは、保存に失敗しても止める
      opened.set(connectedPeer);
      if (failing) throw new ApiError("conflict", notStopped);
    },
  });
  await opened.user.click(await stop());
  const row = within(await peerRow());
  expect((await row.findByRole("alert")).textContent).toBe(notStopped);
  expect(await sendButtons()).toEqual(["許可をやめる"]);
  expect(row.getByText(sendLine).textContent).toBe("この PC への送信: 許可していません");

  failing = false;
  await opened.user.click(await stop());
  await waitFor(async () => expect(await sendButtons()).toEqual(["許可する"]));
  expect(row.queryByRole("alert")).toBeNull();
});

test("やめる指示が届かずに失敗したときも、理由を出して、押し直せる", async () => {
  const setRemoteSend = vi.fn<Api["setRemoteSend"]>(async () => {
    throw new ApiError("conflict", "届きませんでした");
  });
  const { user } = openSending(accepting, { setRemoteSend });
  await user.click(await stop());
  const row = within(await peerRow());
  expect((await row.findByRole("alert")).textContent).toBe("届きませんでした");
  expect(row.getByText(sendLine).textContent).toBe("この PC への送信: 許可しています");
  await user.click(await stop());
  expect(setRemoteSend).toHaveBeenCalledTimes(2);
});

test("許可を送っている間は、開き直しても二重に送らない", async () => {
  const setRemoteSend = vi.fn<Api["setRemoteSend"]>(() => new Promise<void>(() => {}));
  const { user } = openSending(connectedPeer, { setRemoteSend });
  await askAllow(user);
  await user.click(inAllow("許可する"));
  await waitFor(() => expect(inAllow("許可する").disabled).toBe(true));
  await user.click(allowClose());
  await askAllow(user);
  expect(inAllow("許可する").disabled).toBe(true);
  expect(setRemoteSend).toHaveBeenCalledTimes(1);
});

test("やめるのを送っている間は、許可していない表示になっても、押せない「許可をやめる」だけを出す", async () => {
  const setRemoteSend = vi.fn<Api["setRemoteSend"]>(() => new Promise<void>(() => {}));
  const { user, set, queryClient } = openSending(accepting, { setRemoteSend });
  await user.click(await stop());
  await waitFor(async () => expect((await stop()).disabled).toBe(true));

  set(connectedPeer);
  await act(() => queryClient.invalidateQueries({ queryKey: ["remote"] }));
  expect((await stop()).disabled).toBe(true);
  expect(await sendButtons()).toEqual(["許可をやめる"]);
  expect(setRemoteSend).toHaveBeenCalledTimes(1);
});

test("やめるのを送っている間に開き直しても、押せない「許可をやめる」だけを出す", async () => {
  let status = remembered(accepting);
  const setRemoteSend = vi.fn<Api["setRemoteSend"]>(() => new Promise<void>(() => {}));
  let toggle = () => {};
  function Screen() {
    const [shown, setShown] = useState(true);
    useEffect(() => {
      toggle = () => setShown((v) => !v);
    }, []);
    return shown && <RemoteDialog onOpenChange={() => {}} />;
  }
  const user = userEvent.setup();
  const { queryClient } = renderWithApi(<Screen />, {
    api: fakeApi({ remoteStatus: async () => status, setRemoteSend }),
  });
  await user.click(await stop());

  status = remembered(connectedPeer);
  await act(() => queryClient.invalidateQueries({ queryKey: ["remote"] }));
  await act(async () => toggle());
  await act(async () => toggle());

  expect((await stop()).disabled).toBe(true);
  expect(await sendButtons()).toEqual(["許可をやめる"]);
  expect(setRemoteSend).toHaveBeenCalledTimes(1);
});

test("確かめの最中に相手が消えたら閉じ、戻っても開かない", async () => {
  const { user, set, queryClient, setRemoteSend } = openSending(connectedPeer);
  const reload = () => act(() => queryClient.invalidateQueries({ queryKey: ["remote"] }));
  await askAllow(user);
  set({ ...lostPeer });
  await reload();
  await waitFor(() => expect(allowShown()).toBeNull());
  set(connectedPeer);
  await reload();
  expect(await screen.findByText(connectedPeer.name)).toBeTruthy();
  expect(allowShown()).toBeNull();
  expect(setRemoteSend).not.toHaveBeenCalled();
});

test("相手が 2 台なら、選んだ相手に許可とやめるを送る", async () => {
  const setRemoteSend = vi.fn<Api["setRemoteSend"]>(async () => {});
  const second = { ...lostPeer, acceptsSend: true };
  const { user } = open({ remoteStatus: async () => remembered(connectedPeer, second), setRemoteSend });
  const [first, other] = within(await region("相手の PC")).getAllByRole("listitem");
  await user.click(within(other!).getByRole("button", { name: "許可をやめる" }));
  await user.click(within(first!).getByRole("button", { name: "許可する" }));
  await user.click(inAllow("許可する"));
  expect(setRemoteSend.mock.calls).toEqual([
    [second.id, false],
    [connectedPeer.id, true],
  ]);
});

const sendFailure = "保存できませんでした";

// 通知も描く。ダイアログは toggle で閉じて開き直せる。失敗は fail で起こす
function openWithNotice(peer: RemoteView["peers"][number]) {
  let fail: (e: unknown) => void = () => {};
  const setRemoteSend = () => new Promise<void>((_, reject) => (fail = reject));
  let toggle = () => {};
  function Screen() {
    const [shown, setShown] = useState(true);
    useEffect(() => {
      toggle = () => setShown((v) => !v);
    }, []);
    return (
      <>
        {shown && <RemoteDialog onOpenChange={() => {}} />}
        <NoticeProbe />
      </>
    );
  }
  const user = userEvent.setup();
  renderWithApi(<Screen />, { api: fakeApi({ remoteStatus: async () => remembered(peer), setRemoteSend }) });
  return {
    user,
    toggle: () => act(async () => toggle()),
    fail: () => act(async () => fail(new ApiError("conflict", sendFailure))),
  };
}

test("許可の失敗は、確かめを開いていれば中に出し、閉じたあとは通知で知らせる", async () => {
  const { user, fail } = openWithNotice(connectedPeer);
  await askAllow(user);
  await user.click(inAllow("許可する"));
  await fail();
  expect((await within(allowConfirm()).findByRole("alert")).textContent).toBe(sendFailure);
  expect(notice()).toBe("");

  await user.click(inAllow("許可する"));
  await user.click(allowClose());
  await waitFor(() => expect(allowShown()).toBeNull());
  await fail();
  await waitFor(() => expect(notice()).toBe(sendFailure));
});

test("やめる失敗は、開いていれば行にだけ出す", async () => {
  const { user, fail } = openWithNotice(accepting);
  await user.click(await stop());
  await fail();
  expect((await within(await peerRow()).findByRole("alert")).textContent).toBe(sendFailure);
  expect(notice()).toBe("");
});

test("やめる返事の前に開き直すと押せないままで、失敗は通知で知らせる", async () => {
  const { user, toggle, fail } = openWithNotice(accepting);
  await user.click(await stop());
  await toggle();
  await toggle();
  expect((await stop()).disabled).toBe(true);
  await fail();
  await waitFor(() => expect(notice()).toBe(sendFailure));
});
