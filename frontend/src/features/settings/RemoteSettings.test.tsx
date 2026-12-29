import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { ApiError, type MachineView, type RemoteSettingsView } from "../../api/client";
import type { RemoteApi } from "../../api/remote";
import { pending } from "../../testing/fakeApi";
import { fakeRemote, sampleLocal, sampleRemoteSettings, sampleWindows, sampleWsl } from "../../testing/fakeRemote";
import { renderWithApi } from "../../testing/render";
import { RemoteSettings } from "./RemoteSettings";

afterEach(() => vi.useRealTimers());

function open(api: Partial<RemoteApi> = {}, machines: MachineView[] = [sampleLocal, sampleWindows, sampleWsl]) {
  const { unmount } = renderWithApi(<RemoteSettings />, { remote: fakeRemote({ machines, api }) });
  return { ...userEvent.setup(), unmount };
}

const button = (name: string) => screen.findByRole("button", { name });

test("受け付けを切り替え、変えたあとの状態を出す", async () => {
  let settings: RemoteSettingsView = { ...sampleRemoteSettings, on: false };
  const setRemoteAccess = vi.fn(async (on: boolean) => void (settings = { ...settings, on }));
  const user = open({ remoteSettings: async () => settings, setRemoteAccess });
  // 受け付けていなければ、コードを出しても使えない
  expect(await button("PC を追加")).toHaveProperty("disabled", true);
  await user.click(screen.getByRole("checkbox", { name: "ほかの PC からの接続を許可" }));
  expect(setRemoteAccess).toHaveBeenCalledWith(true);
  await waitFor(() => expect(screen.getByRole("button", { name: "PC を追加" })).toHaveProperty("disabled", false));
});

test("切り替えられなければ理由を出し、元の状態のままにする", async () => {
  const message = "ポートをほかの設定が使っています";
  const user = open({ setRemoteAccess: () => Promise.reject(new ApiError("conflict", message)) });
  await user.click(await screen.findByRole("checkbox", { name: "ほかの PC からの接続を許可" }));
  expect(await screen.findByText(message)).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "ほかの PC からの接続を許可" })).toHaveProperty("checked", true);
});

test("コードを出しているあいだだけ許可した PC を取り直し、増えたらコードをしまう", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let peers = sampleRemoteSettings.peers;
  const remoteSettings = vi.fn(async () => ({ ...sampleRemoteSettings, peers }));
  open({ remoteSettings });
  const add = await button("PC を追加");
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(remoteSettings).toHaveBeenCalledTimes(1);

  fireEvent.click(add);
  expect(await screen.findByText("K7QM2X9R")).toBeTruthy();
  peers = [...peers, { id: "p2", name: "mac-mini" }];
  await act(() => vi.advanceTimersByTimeAsync(3000));
  // 取り直した結果が画面に出るのは、間隔のタイマーのさらに後
  expect(await screen.findByText("mac-mini")).toBeTruthy();
  expect(screen.queryByText("K7QM2X9R")).toBeNull();

  const calls = remoteSettings.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(remoteSettings).toHaveBeenCalledTimes(calls);
});

test("期限が切れたコードはしまう", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  open();
  fireEvent.click(await button("PC を追加"));
  expect(await screen.findByText("K7QM2X9R")).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
  expect(screen.queryByText("K7QM2X9R")).toBeNull();
});

test("許可を取り消す", async () => {
  const revokePeer = vi.fn(async () => {});
  const user = open({ revokePeer });
  await user.click(await button("win-desktop の許可を取り消し"));
  expect(revokePeer).toHaveBeenCalledWith("p1");
});

test("相手の名前とコードでつなぎ、できたら欄を空にする。できなければ理由を出して残す", async () => {
  const message = "コードが違います";
  const pairMachine = vi.fn<RemoteApi["pairMachine"]>(() => Promise.reject(new ApiError("validation", message)));
  const user = open({ pairMachine });
  const host = await screen.findByRole("textbox", { name: "PC の名前" });
  await user.type(host, " mac-mini ");
  await user.type(screen.getByRole("textbox", { name: "コード" }), "K7QM2X9R");
  await user.click(screen.getByRole("button", { name: "接続" }));
  expect(await screen.findByText(message)).toBeTruthy();
  expect(pairMachine).toHaveBeenCalledWith("mac-mini", "K7QM2X9R");
  expect(host).toHaveProperty("value", " mac-mini ");

  pairMachine.mockResolvedValue();
  await user.click(screen.getByRole("button", { name: "接続" }));
  await waitFor(() => expect(host).toHaveProperty("value", ""));
});

test("つなぐ PC は、確かめてから外す。中継の先の WSL は並べない", async () => {
  const removeMachine = vi.fn(async () => {});
  const user = open({ removeMachine });
  const group = within(await screen.findByRole("group", { name: "この PC から操作する PC" }));
  await user.click(await group.findByRole("button", { name: "win-desktop を外す" }));
  expect(group.queryByText(sampleWsl.name)).toBeNull();
  expect(removeMachine).not.toHaveBeenCalled();
  expect(group.getByText("もう一度つなぐには、win-desktop でコードを出す必要があります。")).toBeTruthy();
  await user.click(group.getByRole("button", { name: "win-desktop を外す" }));
  expect(removeMachine).toHaveBeenCalledWith(sampleWindows.id);
});

test("WSL のディストリビューションを選ぶ", async () => {
  const setDistro = vi.fn(async () => {});
  const user = open({ setDistro });
  await user.click(await screen.findByRole("checkbox", { name: "Debian" }));
  expect(setDistro).toHaveBeenCalledWith("Debian", true);
});

test("ディストリビューションが無ければ WSL の欄を出さない", async () => {
  open({ remoteSettings: async () => ({ ...sampleRemoteSettings, distros: [] }) });
  await button("PC を追加");
  expect(screen.queryByRole("group", { name: "WSL" })).toBeNull();
});

test("読み込み中は、欄を出すかがまだ分からないので何も出さない", async () => {
  const remoteSettings = vi.fn<RemoteApi["remoteSettings"]>(pending);
  open({ remoteSettings });
  await waitFor(() => expect(remoteSettings).toHaveBeenCalled());
  expect(screen.queryByText("リモート接続")).toBeNull();
});

test("受け付けを使えない版では、WSL だけを出す。WSL も無ければ欄ごと出さない", async () => {
  const wslOnly = open({ remoteSettings: async () => ({ ...sampleRemoteSettings, ready: false }) });
  expect(await screen.findByRole("checkbox", { name: "Ubuntu" })).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: "ほかの PC からの接続を許可" })).toBeNull();
  expect(screen.queryByText("この PC を操作できる PC")).toBeNull();
  expect(screen.queryByText("この PC から操作する PC")).toBeNull();
  wslOnly.unmount();

  const remoteSettings = vi.fn(async () => ({ ...sampleRemoteSettings, ready: false, distros: [] }));
  open({ remoteSettings });
  await waitFor(() => expect(remoteSettings).toHaveBeenCalled());
  await act(async () => {});
  expect(screen.queryByText("リモート接続")).toBeNull();
});

test("受け付けはオンなのに接続を受けられていなければ、理由を出す", async () => {
  const problem = "Tailscale につながっていません";
  open({ remoteSettings: async () => ({ ...sampleRemoteSettings, problem }) });
  expect((await screen.findByRole("alert")).textContent).toBe(problem);
  expect(screen.getByRole("checkbox", { name: "ほかの PC からの接続を許可" })).toHaveProperty("checked", true);
});

test("オフにしても公開が残っていれば、オフのまま理由を出す", async () => {
  const problem = "公開を消せていません。自動でもう一度試します";
  let settings = sampleRemoteSettings;
  const setRemoteAccess = async (on: boolean) => void (settings = { ...settings, on, problem });
  const user = open({ remoteSettings: async () => settings, setRemoteAccess });
  const access = await screen.findByRole("checkbox", { name: "ほかの PC からの接続を許可" });
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(access);
  expect((await screen.findByRole("alert")).textContent).toBe(problem);
  expect(access).toHaveProperty("checked", false);
});

test("オンにできず公開も残ったら、できなかった理由と残っている理由を分けて出す", async () => {
  const refused = "Tailscale の HTTPS が無効です";
  const problem = "同じポートに別の公開設定があるため、公開を消せていません。Tailscale の設定を確かめてください";
  let settings: RemoteSettingsView = { ...sampleRemoteSettings, on: false };
  const user = open({
    remoteSettings: async () => settings,
    setRemoteAccess: async () => {
      settings = { ...settings, problem };
      throw new ApiError("conflict", refused);
    },
  });
  const access = await screen.findByRole("checkbox", { name: "ほかの PC からの接続を許可" });
  await user.click(access);
  await waitFor(() => expect(screen.getAllByRole("alert").map((e) => e.textContent)).toEqual([problem, refused]));
  expect(access).toHaveProperty("checked", false);
});
