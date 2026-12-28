import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { ItemView } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { fakeRemote, sampleWindows } from "../../testing/fakeRemote";
import { renderWithApi } from "../../testing/render";
import { sampleAgent } from "../../testing/samples";
import { PermissionCard } from "./PermissionCard";

const item: ItemView = {
  kind: "permission",
  at: "2026-12-20T10:01:10Z",
  role: "",
  text: "",
  from: "",
  to: "",
  outgoing: false,
  failure: "",
  messageId: "",
  rewritable: false,
  attachments: [],
  requestId: "req_01",
  toolName: "Bash",
  input: '{"command":"git push origin fix-warden-login"}',
  permission: "pending",
  questions: [],
  tools: [],
};

test("拒否を押すと respondPermission(agentId, requestId, false)", async () => {
  const user = userEvent.setup();
  const respondPermission = vi.fn(async () => {});
  renderWithApi(<PermissionCard agentId={sampleAgent.id} item={item} />, { api: fakeApi({ respondPermission }) });

  await user.click(screen.getByRole("button", { name: "拒否" }));

  expect(respondPermission).toHaveBeenCalledWith(sampleAgent.id, "req_01", false);
});

test("返事を送れたら、取り直すまで許可も拒否も押せない", async () => {
  const user = userEvent.setup();
  const respondPermission = vi.fn(async () => {});
  renderWithApi(<PermissionCard agentId={sampleAgent.id} item={item} />, { api: fakeApi({ respondPermission }) });
  const allow = screen.getByRole("button", { name: "許可" }) as HTMLButtonElement;
  const deny = screen.getByRole("button", { name: "拒否" }) as HTMLButtonElement;

  await user.click(allow);
  await waitFor(() => expect(allow.disabled).toBe(true));
  expect(deny.disabled).toBe(true);
  await user.click(allow);
  await user.click(deny);

  expect(respondPermission).toHaveBeenCalledTimes(1);
});

test("無効になった許可確認には許可も拒否も出さない", () => {
  renderWithApi(<PermissionCard agentId={sampleAgent.id} item={{ ...item, permission: "expired" }} />);

  expect(screen.getByText("プロセスが停止したため無効になりました")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "許可" })).toBeNull();
  expect(screen.queryByRole("button", { name: "拒否" })).toBeNull();
});

test("サンドボックスのつなぐ先の確認は、道具の名前でなくネットワークとつなぐ先を出す", () => {
  renderWithApi(
    <PermissionCard
      agentId={sampleAgent.id}
      item={{ ...item, toolName: "SandboxNetworkAccess", input: '{"host":"example.com"}' }}
    />,
  );

  expect(screen.getByText("接続の許可を求めています")).toBeTruthy();
  expect(screen.getByText("ネットワーク example.com")).toBeTruthy();
  expect(screen.queryByText(/SandboxNetworkAccess/)).toBeNull();
});

test("切れている PC の確認には答えられない", async () => {
  const remote = fakeRemote({ machines: [] });
  renderWithApi(<PermissionCard agentId="a1" item={item} />, {
    remote,
    machine: { ...sampleWindows, state: "offline" },
  });
  for (const name of ["許可", "拒否"]) {
    expect(screen.getByRole("button", { name })).toHaveProperty("disabled", true);
  }
});
