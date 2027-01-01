import { useQuery } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import type { AgentRemainsView, Api } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { failing, fakeApi, pending } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { cleanRemains, sampleTeamTask } from "../../testing/samples";
import { deleteCheckQuery } from "./closeCheck";
import { DeleteAgentsDialog } from "./DeleteAgentsDialog";

const agents = sampleTeamTask.agents.slice(1).map((a) => ({ ...a, status: "stopped" as const, closed: true }));
const [aurora, warden] = agents;
const dirty: AgentRemainsView = { ...cleanRemains(aurora.id), uncommitted: ["main.go"], disposable: false };

function open(targets: typeof agents, api: Partial<Api>) {
  const onOpenChange = vi.fn();
  renderWithApi(<DeleteAgentsDialog agents={targets} onOpenChange={onOpenChange} />, { api: fakeApi(api) });
  return { user: userEvent.setup(), onOpenChange };
}

const button = (name: string) => screen.findByRole("button", { name });

test("未 push のコミットだけなら、ブランチに残ることを伝えて、破棄せずに削除する", async () => {
  const deleteAgents = vi.fn(async () => []);
  const { user, onOpenChange } = open([warden], {
    checkDeleteAgents: async () => [{ ...cleanRemains(warden.id), unpushed: 2 }],
    deleteAgents,
  });
  await user.click(await button("削除"));
  expect(screen.getByText("未 push のコミット 2 件は、ローカルのブランチに残ります。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "破棄して削除" })).toBeNull();
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(deleteAgents.mock.calls).toEqual([[[warden.id], false]]);
});

test("変更が残っていれば、ファイル名を見せて、破棄を選んだときだけ削除する", async () => {
  const deleteAgents = vi.fn(async () => []);
  const { user, onOpenChange } = open([aurora], { checkDeleteAgents: async () => [dirty], deleteAgents });
  expect(await screen.findByText("main.go")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "削除" })).toBeNull();
  await user.click(await button("破棄して削除"));
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(deleteAgents.mock.calls).toEqual([[[aurora.id], true]]);
});

test("混ざっていれば、変更のないものだけを削除できる", async () => {
  const deleteAgents = vi.fn(async () => []);
  const { user, onOpenChange } = open(agents, {
    checkDeleteAgents: async () => [dirty, cleanRemains(warden.id)],
    deleteAgents,
  });
  await user.click(await button("変更のないものだけ削除"));
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(deleteAgents.mock.calls).toEqual([[[warden.id], false]]);
});

test("混ざったまま破棄を選ぶと、変更のあるものだけをブランチごと消す", async () => {
  const deleteAgents = vi.fn(async () => []);
  const { user, onOpenChange } = open(agents, {
    checkDeleteAgents: async () => [dirty, cleanRemains(warden.id)],
    deleteAgents,
  });
  await user.click(await button("破棄して削除"));
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(deleteAgents.mock.calls).toEqual([
    [[warden.id], false],
    [[aurora.id], true],
  ]);
});

test("確かめたあとに変更が増えていたら、閉じずに確かめ直す", async () => {
  let remains = cleanRemains(aurora.id);
  const { user, onOpenChange } = open([aurora], {
    checkDeleteAgents: async () => [remains],
    deleteAgents: async () => {
      remains = dirty;
      return [dirty];
    },
  });
  await user.click(await button("削除"));
  expect(await screen.findByText("main.go")).toBeTruthy();
  await waitFor(async () => expect(await button("破棄して削除")).toHaveProperty("disabled", false));
  expect(onOpenChange).not.toHaveBeenCalled();
});

test("削除に失敗したら、閉じずに理由を出す", async () => {
  const { user, onOpenChange } = open([aurora], { deleteAgents: failing });
  await user.click(await button("削除"));
  expect(await screen.findByText("予期しないエラーが起きました")).toBeTruthy();
  await waitFor(async () => expect(await button("削除")).toHaveProperty("disabled", false));
  expect(onOpenChange).not.toHaveBeenCalled();
});

test("サイドバーが調べた古い結果が残っていても、調べ直すまで削除させない", async () => {
  const checkDeleteAgents = vi.fn(async () => [cleanRemains(aurora.id)]);
  function Sidebar() {
    const { api } = useApp();
    const [opened, setOpened] = useState(false);
    const check = useQuery(deleteCheckQuery(api, [aurora.id]));
    return (
      <>
        {check.isSuccess && <button onClick={() => setOpened(true)}>開く</button>}
        {opened && <DeleteAgentsDialog agents={[aurora]} onOpenChange={() => {}} />}
      </>
    );
  }
  renderWithApi(<Sidebar />, { api: fakeApi({ checkDeleteAgents }) });
  const user = userEvent.setup();
  const opener = await button("開く");
  checkDeleteAgents.mockImplementation(pending);
  await user.click(opener);
  expect(await button("削除")).toHaveProperty("disabled", true);
});
