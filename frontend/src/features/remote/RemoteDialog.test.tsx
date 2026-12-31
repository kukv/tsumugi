import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

  remote = false;
  await act(() => queryClient.invalidateQueries({ queryKey: ["settings"] }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(sidebarRemote()).toBeNull();
});

test("コードを作成すると、コードとアドレスが出てコピーできる", async () => {
  let status: RemoteView = { code: "", addresses: [], peers: [], request: null, waitingNumber: null };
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

  status = { code: "", addresses: [], peers: [], request: null, waitingNumber: null };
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
  const { reject, settings, turnOff } = await sendAndClose();
  // 画面が持っている設定は、まだオンのまま
  turnOff();
  const reads = settings.mock.calls.length;
  await reject(new ApiError("conflict", "いまの状態ではできません: リモート接続がオフです"));
  await waitFor(() => expect(settings.mock.calls.length).toBeGreaterThan(reads));
  await act(() => new Promise((done) => setTimeout(done, 10)));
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
  const user = userEvent.setup();
  renderWithApi(
    <>
      <RemoteDialog onOpenChange={() => {}} />
      <NoticeProbe />
    </>,
    { api: fakeApi({ connectRemote: () => Promise.reject(new ApiError("conflict", unreachable)) }) },
  );
  await fill(user, "192.168.1.20", code);
  await user.click(button("接続"));
  expect((await screen.findByRole("alert")).textContent).toBe(unreachable);
  await act(() => new Promise((done) => setTimeout(done, 10)));
  expect(notice()).toBe("");
});

test("成功したら「アドレス」の欄へ移り、相手の一覧の変化は読み上げる", async () => {
  let status: RemoteView = { code: "", addresses: [], peers: [], request: null, waitingNumber: null };
  const { user } = open({
    remoteStatus: async () => status,
    connectRemote: async () => {
      status = { ...sampleActiveRemote, code: "" };
    },
  });
  const peers = within(await region("相手の PC"));
  const live = peers.getByText("つながっている PC はありません").closest('[aria-live="polite"]');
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
  status = { code: "", addresses: [], peers: [], request: null, waitingNumber: null };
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

test("相手は、名前とは別の行に「接続中」と確認番号を出す。名前の文字はそのまま出す", async () => {
  // 状態に見える文を入れた名前
  const name = `<b>接続中 ${"long-pc-name-".repeat(4)}</b>`;
  open({
    remoteStatus: async () => ({
      ...sampleActiveRemote,
      peers: [
        ...sampleActiveRemote.peers,
        { id: "peer-2", name, number: "0000 1111 2222 3333 4444", canListTasks: true },
      ],
    }),
  });
  const peers = within(await region("相手の PC"));
  // 1 行目は相手が決めた名前だけ、2 行目が状態と確認番号
  expect(peers.getAllByRole("listitem").map((li) => Array.from(li.children, (child) => child.textContent))).toEqual([
    ["windows-pc", "接続中 確認番号 a1b2 c3d4 e5f6 a7b8 c9d0"],
    [name, "接続中 確認番号 0000 1111 2222 3333 4444"],
  ]);
  expect(peers.getByText(name).getAttribute("title")).toBe(name);
  expect(peers.queryByText("つながっている PC はありません")).toBeNull();
});

test("相手がいなければ、そう出す", async () => {
  open();
  const peers = within(await region("相手の PC"));
  expect(peers.getByText("つながっている PC はありません")).toBeTruthy();
  expect(peers.queryByRole("listitem")).toBeNull();
});

test.each<[string, RemoteView]>([
  ["相手がいなくても", { code: "", addresses: [], peers: [], request: null, waitingNumber: null }],
  ["相手がいても", sampleActiveRemote],
])("%s、切れたら新しいコードが要ることと、切り方を出す", async (_, status) => {
  open({ remoteStatus: async () => status });
  const peers = within(await region("相手の PC"));
  expect(
    peers.getByText(
      "通信が切れるか、どちらかの tsumugi を終えると切断されます。もう一度つなぐには、新しい接続コードが要ります。自分で切断するには、設定でリモート接続をオフにしてください",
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
