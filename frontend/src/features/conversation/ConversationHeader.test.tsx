import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { AgentView, Api, TaskView } from "../../api/client";
import { clearNotice } from "../../app/notice";
import { NoticeHost } from "../../app/NoticeHost";
import { failing, fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleAgent, sampleOrchestrator, sampleTask, sampleTeamAgent, sampleTeamTask } from "../../testing/samples";
import { useTree } from "../workspace/useTree";
import { ConversationHeader } from "./ConversationHeader";

// 通知はアプリ全体で 1 つのストアなので、テストごとに消す
afterEach(() => act(clearNotice));

// 会話の入力欄は無いことにする(フォーカスの行き先は Shell のテストで確かめる)
const actions = { composerRef: { current: null }, onRename: () => {}, onAddAgent: () => {}, onClose: () => {} };

test("タスクの表示名と会話の相手を出し、名前に触れると作ったときのタスク名が分かる", () => {
  const header = (task: TaskView, agent: AgentView) =>
    renderWithApi(<ConversationHeader task={task} agent={agent} renaming={false} onRenameEnd={() => {}} {...actions} />);

  header(sampleTeamTask, sampleOrchestrator);
  expect(screen.getByRole("heading", { name: "コールバックを揃える" }).title).toBe("unify-callback");
  expect(screen.getByText("あなた ⇄ オーケストレーター")).toBeTruthy();
  cleanup();
  header(sampleTeamTask, sampleTeamAgent);
  expect(screen.getByText("オーケストレーター ⇄ br-cluster")).toBeTruthy();
  cleanup();
  header(sampleTask, sampleAgent);
  expect(screen.getByText("あなた ⇄ zitadel-tf")).toBeTruthy();
});

test("名前をダブルクリックすると onRename を呼ぶ。欄を出すかは renaming で決まる", async () => {
  const user = userEvent.setup();
  const onRename = vi.fn();
  renderWithApi(
    <ConversationHeader
      task={sampleTask}
      agent={sampleAgent}
      renaming={false}
      onRenameEnd={() => {}}
      {...actions}
      onRename={onRename}
    />,
  );

  await user.dblClick(screen.getByRole("heading", { name: sampleTask.title }));

  expect(onRename).toHaveBeenCalledWith(sampleTask);
  expect(screen.queryByRole("textbox")).toBeNull();
});

// 名前を変えているところから始める。終わったら欄を閉じる(本番では Shell)
function rename(overrides: Partial<Api> = {}) {
  const renameTask = vi.fn<Api["renameTask"]>(async () => {});
  const onRenameEnd = vi.fn();
  function Renaming() {
    const [renaming, setRenaming] = useState(true);
    const end = () => {
      onRenameEnd();
      setRenaming(false);
    };
    return (
      <>
        <ConversationHeader task={sampleTeamTask} agent={sampleOrchestrator} renaming={renaming} onRenameEnd={end} {...actions} />
        <button>外</button>
        <NoticeHost />
      </>
    );
  }
  const result = renderWithApi(<Renaming />, { api: fakeApi({ renameTask, ...overrides }) });
  return { ...result, user: userEvent.setup(), renameTask, onRenameEnd };
}

const field = () => screen.getByRole("textbox", { name: "タスクの名前" }) as HTMLInputElement;
// API を呼ぶのは非同期なので、呼ばれるならここまでに呼ばれる
const settle = () => act(() => new Promise((r) => setTimeout(r, 50)));

test("欄に今の名前が全部選ばれて入り、書いて Enter で 1 回だけ名前を変える", async () => {
  const { user, renameTask, onRenameEnd } = rename();
  expect(document.activeElement).toBe(field());
  expect(field().value).toBe("コールバックを揃える");
  expect([field().selectionStart, field().selectionEnd]).toEqual([0, field().value.length]);

  await user.keyboard("ログインの修正{Enter}");
  await settle();

  expect(renameTask.mock.calls).toEqual([[sampleTeamTask.id, "ログインの修正"]]);
  expect(onRenameEnd).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("外を押しても決まる", async () => {
  const { user, renameTask, onRenameEnd } = rename();

  await user.keyboard("ログインの修正");
  await user.click(screen.getByRole("button", { name: "外" }));
  await settle();

  expect(renameTask.mock.calls).toEqual([[sampleTeamTask.id, "ログインの修正"]]);
  expect(onRenameEnd).toHaveBeenCalledTimes(1);
});

test.each([
  ["Esc", "ログインの修正{Escape}"],
  ["変えずに Enter", "{Enter}"],
  ["前後に空白を足しただけで Enter", "{End} {Enter}"],
])("%s では名前を変えずに終わる", async (_, keys) => {
  const { user, renameTask, onRenameEnd } = rename();

  await user.keyboard(keys);
  await settle();

  expect(renameTask).not.toHaveBeenCalled();
  expect(onRenameEnd).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("heading", { name: "コールバックを揃える" })).toBeTruthy();
});

test("窓がフォーカスを失っただけでは決めず、戻っても全部は選び直さないので、続きから書ける", async () => {
  const { user, renameTask, onRenameEnd } = rename();
  await user.keyboard("ログイン");

  // 別のアプリへ移って戻る。blur は届くが、document.activeElement は欄のまま
  fireEvent.blur(field());
  await settle();
  expect(onRenameEnd).not.toHaveBeenCalled();
  expect(renameTask).not.toHaveBeenCalled();
  fireEvent.focus(field());
  await user.keyboard("の修正");

  expect(field().value).toBe("ログインの修正");
});

test("名前は 100 文字までしか打てない", async () => {
  const { user } = rename();
  await user.keyboard("あ".repeat(101));
  expect(field().value).toHaveLength(100);
});

test("空にして Enter なら、空の名前を渡す(作ったときのタスク名の表示に戻る)", async () => {
  const { user, renameTask } = rename();

  await user.clear(field());
  await user.keyboard("{Enter}");
  await settle();

  expect(renameTask.mock.calls).toEqual([[sampleTeamTask.id, ""]]);
});

test("変換中の Enter では決まらず、Esc でもやめない", async () => {
  const { user, renameTask, onRenameEnd } = rename();
  await user.keyboard("ログイン");

  for (const key of ["Enter", "Escape"]) {
    // isComposing が真のものと、Safari のように偽で keyCode 229 のもの
    fireEvent.keyDown(field(), { key, isComposing: true });
    fireEvent.keyDown(field(), { key, keyCode: 229 });
  }
  await settle();

  expect(renameTask).not.toHaveBeenCalled();
  expect(onRenameEnd).not.toHaveBeenCalled();
  expect(field().value).toBe("ログイン");
});

test("書いている途中で見出しごと消えたら、名前を変えない", async () => {
  const { user, renameTask, unmount } = rename();
  await user.keyboard("ログインの修正");

  unmount();
  await settle();

  expect(renameTask).not.toHaveBeenCalled();
});

test("失敗したら元の名前に戻り、通知に理由を出す", async () => {
  const { user } = rename({ renameTask: failing });

  await user.keyboard("ログインの修正{Enter}");

  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("予期しないエラーが起きました"));
  expect(screen.getByRole("heading", { name: "コールバックを揃える" })).toBeTruthy();
});

test("名前を変えたら、ツリーを取り直した名前が出る", async () => {
  const user = userEvent.setup();
  let title = sampleTask.title;
  const tree = async () => [{ name: "home-lab", dir: "/Users/me/dev/workspaces/home-lab", repos: [], tasks: [{ ...sampleTask, title }] }];
  const renameTask = async (_: string, next: string) => void (title = next);
  function FromTree() {
    const [renaming, setRenaming] = useState(true);
    const task = useTree().data?.[0].tasks[0];
    return task ? (
      <ConversationHeader
        task={task}
        agent={sampleAgent}
        renaming={renaming}
        onRenameEnd={() => setRenaming(false)}
        {...actions}
      />
    ) : null;
  }
  renderWithApi(<FromTree />, { api: fakeApi({ tree, renameTask }) });
  await screen.findByRole("textbox", { name: "タスクの名前" });

  await user.keyboard("ログインの修正{Enter}");

  expect((await screen.findByRole("heading", { name: "ログインの修正" })).title).toBe(sampleTask.name);
});

test("「ターミナルで開く」で openInTerminal(agentId) を呼ぶ。ターミナルで操作中はボタンを出さない", async () => {
  const user = userEvent.setup();
  const openInTerminal = vi.fn(async () => {});
  const header = (agent: AgentView) =>
    renderWithApi(
      <ConversationHeader task={sampleTask} agent={agent} renaming={false} onRenameEnd={() => {}} {...actions} />,
      { api: fakeApi({ openInTerminal }) },
    );

  header(sampleAgent);
  await user.click(screen.getByRole("button", { name: "ターミナルで開く" }));
  expect(openInTerminal).toHaveBeenCalledWith(sampleAgent.id);
  cleanup();
  header({ ...sampleAgent, status: "terminal" });
  expect(screen.queryByRole("button", { name: "ターミナルで開く" })).toBeNull();
  expect(screen.getByRole("button", { name: "タスクのメニュー" })).toBeTruthy();
});

test("ターミナルで開けなかったら、通知に理由を出す", async () => {
  const user = userEvent.setup();
  renderWithApi(
    <>
      <ConversationHeader task={sampleTask} agent={sampleAgent} renaming={false} onRenameEnd={() => {}} {...actions} />
      <NoticeHost />
    </>,
    { api: fakeApi({ openInTerminal: failing }) },
  );

  await user.click(screen.getByRole("button", { name: "ターミナルで開く" }));

  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("予期しないエラーが起きました"));
});
