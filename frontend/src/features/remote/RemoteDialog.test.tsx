import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { type Api, ApiError, type RemoteView } from "../../api/client";
import { Shell } from "../../app/Shell";
import { failing, fakeApi, pending } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleActiveRemote, sampleSettings } from "../../testing/samples";
import { RemoteDialog } from "./RemoteDialog";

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
  let status: RemoteView = { code: "", addresses: [], peers: [] };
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

  status = { code: "", addresses: [], peers: [] };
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

test.each(["成功", "失敗"])("待っているあいだに閉じて、あとから%sしても、何も起こさない", async (result) => {
  const { connectRemote, resolve, reject } = held();
  const user = userEvent.setup();
  renderWithApi(<Shell />, {
    api: fakeApi({ settings: async () => ({ ...sampleSettings, remote: true }), connectRemote }),
  });
  await sidebarReady();
  await user.click(await screen.findByRole("button", { name: "リモート接続" }));
  await fill(user, "192.168.1.20", code);
  await user.click(button("接続"));
  await user.click(button("閉じる"));
  await user.click(screen.getByRole("button", { name: "設定" }));
  const settings = await screen.findByRole("dialog", { name: "設定" });

  await (result === "成功" ? resolve() : reject(new ApiError("conflict", "相手の PC に届きません")));
  expect(screen.getByRole("dialog", { name: "設定" })).toBe(settings);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("つながっている相手を「接続中」と出す。名前の文字はそのまま出す", async () => {
  const name = `<b>${"long-pc-name-".repeat(4)}</b>`;
  open({
    remoteStatus: async () => ({
      ...sampleActiveRemote,
      peers: [...sampleActiveRemote.peers, { id: "peer-2", name }],
    }),
  });
  const peers = within(await region("相手の PC"));
  expect(peers.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["windows-pc 接続中", `${name} 接続中`]);
  expect(peers.queryByText("つながっている PC はありません")).toBeNull();
});

test("相手がいなければ、そう出す", async () => {
  open();
  const peers = within(await region("相手の PC"));
  expect(peers.getByText("つながっている PC はありません")).toBeTruthy();
  expect(peers.queryByRole("listitem")).toBeNull();
});

test.each<[string, RemoteView]>([
  ["相手がいなくても", { code: "", addresses: [], peers: [] }],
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
