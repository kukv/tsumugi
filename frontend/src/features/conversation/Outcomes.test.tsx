import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { type AgentStatus, ApiError, type PullRequestView } from "../../api/client";
import type { AgentEvent, ConnectAgentEvents } from "../../app/agentEvents";
import { useNotice } from "../../app/notice";
import { useAgentEvents } from "../../app/useAgentEvents";
import { advance } from "../../testing/advance";
import { failing, fakeApi, pending } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import {
  sampleAgent,
  sampleChanges,
  sampleNoPullRequest,
  sampleNotHostedPullRequest,
  sampleLeadOutcome,
  sampleOutcome,
  samplePullRequest,
  sampleTeamAgent,
  sampleTeamOutcome,
} from "../../testing/samples";
import { Outcomes } from "./Outcomes";

afterEach(() => vi.useRealTimers());

// 通知が出たかを見るための覗き窓
function NoticeProbe() {
  return <p data-testid="notice">{useNotice()?.message}</p>;
}

// シェルと同じく、bun からのイベントを受ける
function Events() {
  useAgentEvents(() => {});
  return null;
}

// 偽の ConnectAgentEvents。status でエージェントの状態が変わった知らせを流す
function fakeEvents() {
  const listeners = new Set<(e: AgentEvent) => void>();
  const events: ConnectAgentEvents = (onEvent) => {
    listeners.add(onEvent);
    return () => listeners.delete(onEvent);
  };
  // mutation のキャッシュの知らせは次のタイマーで届くので、そこまで待つ
  const status = (agentId: string, value: AgentStatus) =>
    act(async () => {
      listeners.forEach((l) => l({ type: "status", agentId, status: value }));
      await vi.advanceTimersByTimeAsync(1);
    });
  return { events, status };
}

// 開け閉めできる欄。閉じているあいだもイベントは受ける
function Panel() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <Events />
      <button onClick={() => setOpen(!open)}>欄の開閉</button>
      {open && <Outcomes rows={[sampleOutcome]} />}
    </>
  );
}

const requestedButton = (name: string) => screen.queryByRole("button", { name: `${name} の PR は依頼済み` });

// 名前の行
function row(name: string): HTMLElement {
  return screen.getByText(name).closest("li") as HTMLElement;
}

const createButton = (name: string) => screen.queryByRole("button", { name: `${name} の PR を作成` });

const ghMessage = "GitHub を読めません。ターミナルで gh auth login を実行してください";

test("差分、未コミット、PR、CI を行に出す", async () => {
  renderWithApi(<Outcomes rows={[sampleTeamOutcome]} />, {
    api: fakeApi({ changes: async () => ({ ...sampleChanges, uncommitted: 2 }) }),
  });

  const pr = await screen.findByRole("button", { name: /^#42 レビュー待ち CI 実行中/ });
  expect(pr.title).toBe(samplePullRequest.title);
  const br = within(row("aurora"));
  expect(await br.findByText("+120")).toBeTruthy();
  expect(br.getByText("−8")).toBeTruthy();
  expect(br.getByText("3 件")).toBeTruthy();
  expect(br.getByText("3 ファイル、120 行追加、8 行削除")).toBeTruthy();
  expect(br.getByText("未コミット 2")).toBeTruthy();
});

test("行の名前の下にブランチ名を出す", async () => {
  renderWithApi(<Outcomes rows={[sampleTeamOutcome]} />);

  expect(within(row("aurora")).getByText("unify-callback")).toBeTruthy();
});

test("差分も未コミットも無ければ「変更なし」とだけ出す", async () => {
  renderWithApi(<Outcomes rows={[sampleOutcome]} />, {
    api: fakeApi({
      changes: async () => ({ files: 0, added: 0, deleted: 0, uncommitted: 0, canOpenPullRequest: false }),
    }),
  });

  expect(await screen.findByText("変更なし")).toBeTruthy();
  expect(screen.queryByText(/未コミット/)).toBeNull();
});

test("GitHub のリポジトリでなければ、そう出して「PR を作る」を出さない", async () => {
  renderWithApi(<Outcomes rows={[sampleOutcome]} />, {
    api: fakeApi({ pullRequest: async () => sampleNotHostedPullRequest }),
  });

  const zt = within(row("warden-tf"));
  expect(await zt.findByText("GitHub のリポジトリではないため、PR は表示しません")).toBeTruthy();
  // 差分は出す
  expect(await zt.findByText("+120")).toBeTruthy();
  expect(createButton("warden-tf")).toBeNull();
});

test("PR を押すと、その URL を既定のブラウザで開く", async () => {
  const user = userEvent.setup();
  const openUrl = vi.fn(async () => {});
  renderWithApi(<Outcomes rows={[sampleTeamOutcome]} />, { api: fakeApi({ openUrl }) });

  await user.click(await screen.findByRole("button", { name: /^#42/ }));

  expect(openUrl.mock.calls).toEqual([["https://github.com/example/app/pull/42"]]);
});

test("PR が無く、コミットがあるときだけ『PR を作る』を出す", async () => {
  // aurora は進んだコミットが無い。warden-tf はある
  renderWithApi(<Outcomes rows={[sampleTeamOutcome, sampleOutcome]} />, {
    api: fakeApi({
      changes: async (id) => ({ ...sampleChanges, canOpenPullRequest: id === sampleAgent.id }),
      pullRequest: async () => sampleNoPullRequest,
    }),
  });

  await waitFor(() => expect(createButton("warden-tf")).toBeTruthy());
  expect(createButton("aurora")).toBeNull();
});

test("PR を調べているあいだは『PR を作る』を出さない", async () => {
  renderWithApi(<Outcomes rows={[sampleOutcome]} />, { api: fakeApi({ pullRequest: pending }) });

  expect(await screen.findByText("+120")).toBeTruthy();
  expect(createButton("warden-tf")).toBeNull();
});

test("PR を調べられなくても差分は出し、『PR を作る』は出さない", async () => {
  renderWithApi(<Outcomes rows={[sampleOutcome]} />, {
    api: fakeApi({
      pullRequest: async () => {
        throw new ApiError("conflict", ghMessage);
      },
    }),
  });

  expect(await screen.findByText(ghMessage)).toBeTruthy();
  expect(await screen.findByText("+120")).toBeTruthy();
  expect(createButton("warden-tf")).toBeNull();
});

test("取り直しに失敗したら、前の差分と PR を残して理由も出す", async () => {
  let broken = false;
  const api = fakeApi({
    changes: async () => (broken ? failing() : sampleChanges),
    pullRequest: async () => {
      if (broken) throw new ApiError("conflict", ghMessage);
      return samplePullRequest;
    },
  });
  const { queryClient } = renderWithApi(<Outcomes rows={[sampleTeamOutcome]} />, { api });
  await screen.findByRole("button", { name: /^#42/ });
  await screen.findByText("+120");

  broken = true;
  await act(() => queryClient.invalidateQueries());

  expect(await screen.findByText("差分を読めません")).toBeTruthy();
  expect(await screen.findByText(ghMessage)).toBeTruthy();
  expect(screen.getByText("+120")).toBeTruthy();
  expect(screen.getByRole("button", { name: /^#42/ })).toBeTruthy();
});

// 1 回目は失敗し、2 回目は settle を呼ぶまで待たせる
function failThenWait<T>(message: string, value: T) {
  let settle = () => {};
  const fetch = vi
    .fn<() => Promise<T>>()
    .mockRejectedValueOnce(new ApiError("conflict", message))
    .mockImplementationOnce(() => new Promise<T>((resolve) => (settle = () => resolve(value))));
  return { fetch, settle: () => settle() };
}

test("前の値が無いまま差分を取り直すあいだ、理由を出したままにし、読めたら消す", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { fetch, settle } = failThenWait("git を読めません", sampleChanges);
  const { queryClient } = renderWithApi(<Outcomes rows={[sampleTeamOutcome, sampleOutcome]} />, {
    api: fakeApi({ changes: (id) => (id === sampleTeamAgent.id ? fetch() : Promise.resolve(sampleChanges)) }),
  });
  await screen.findByText("差分を読めません");

  act(() => void queryClient.invalidateQueries({ queryKey: ["changes", sampleTeamAgent.id] }));
  await waitFor(() => expect(queryClient.isFetching()).toBe(1));
  await advance(20);
  expect(within(row("aurora")).getByText("差分を読めません")).toBeTruthy();
  // ほかのエージェントの行には出さない
  expect(within(row("warden-tf")).queryByText("差分を読めません")).toBeNull();

  await act(async () => settle());
  expect(await within(row("aurora")).findByText("+120")).toBeTruthy();
  expect(screen.queryByText("差分を読めません")).toBeNull();
});

test("前の値が無いまま PR を調べ直すあいだ、理由を出したままにし、調べられたら消す", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { fetch, settle } = failThenWait(ghMessage, sampleNoPullRequest);
  const { queryClient } = renderWithApi(<Outcomes rows={[sampleTeamOutcome, sampleOutcome]} />, {
    api: fakeApi({ pullRequest: (id) => (id === sampleAgent.id ? fetch() : Promise.resolve(samplePullRequest)) }),
  });
  await screen.findByText(ghMessage);

  act(() => void queryClient.invalidateQueries({ queryKey: ["pull-request", sampleAgent.id] }));
  await waitFor(() => expect(queryClient.isFetching()).toBe(1));
  await advance(20);
  expect(within(row("warden-tf")).getByText(ghMessage)).toBeTruthy();
  expect(within(row("aurora")).queryByText(ghMessage)).toBeNull();
  expect(createButton("warden-tf")).toBeNull();

  await act(async () => settle());
  await waitFor(() => expect(createButton("warden-tf")).toBeTruthy());
  expect(screen.queryByText(ghMessage)).toBeNull();
});

test("PR が無いと分かったあとで調べられなくなったら、『PR を作る』を引っ込める", async () => {
  let broken = false;
  const pullRequest = async () => {
    if (broken) throw new ApiError("conflict", ghMessage);
    return sampleNoPullRequest;
  };
  const { queryClient } = renderWithApi(<Outcomes rows={[sampleOutcome]} />, { api: fakeApi({ pullRequest }) });
  await waitFor(() => expect(createButton("warden-tf")).toBeTruthy());

  broken = true;
  await act(() => queryClient.invalidateQueries());

  expect(await screen.findByText(ghMessage)).toBeTruthy();
  expect(createButton("warden-tf")).toBeNull();
});

test("『PR を作る』は 1 回だけ呼び、終わったら PR に替わる", async () => {
  const user = userEvent.setup();
  let finish = () => {};
  let created = false;
  const requestPullRequest = vi.fn<(agentId: string, worktree: string) => Promise<void>>(
    () =>
      new Promise<void>((resolve) => {
        finish = () => {
          created = true;
          resolve();
        };
      }),
  );
  // 作ったあとの取り直しは、答えるまで待たせる
  let answer: (pr: PullRequestView) => void = () => {};
  const pullRequest = () =>
    created ? new Promise<PullRequestView>((resolve) => (answer = resolve)) : Promise.resolve(sampleNoPullRequest);
  renderWithApi(<Outcomes rows={[sampleOutcome]} />, { api: fakeApi({ requestPullRequest, pullRequest }) });

  const button = await screen.findByRole("button", { name: "warden-tf の PR を作成" });
  await user.click(button);
  await waitFor(() => expect(button).toHaveProperty("disabled", true));
  await user.click(button);
  await act(async () => finish());

  // 依頼が通ったあとは依頼済みなので押せない
  await user.click(button);
  expect(button).toHaveProperty("disabled", true);
  expect(requestPullRequest.mock.calls).toEqual([[sampleAgent.id, "warden-tf"]]);

  await act(async () => answer({ ...samplePullRequest, number: 43 }));
  expect(await screen.findByRole("button", { name: /^#43/ })).toBeTruthy();
  expect(createButton("warden-tf")).toBeNull();
});

const requestMessage = "エージェントを起動できませんでした: claude が見つかりません\nPATH を確認してください";

// 改行を残したまま照らし合わせる(既定では空白 1 つにまとめられる)
const findRequestMessage = () => screen.findByText(requestMessage, { normalizer: (text) => text });

test("失敗したら理由を行に出して取り直し、次に押したら消す", async () => {
  const user = userEvent.setup();
  const requestPullRequest = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce(new ApiError("conflict", requestMessage))
    .mockImplementationOnce(pending);
  const changes = vi.fn(async () => sampleChanges);
  const pullRequest = vi.fn(async () => sampleNoPullRequest);
  const { queryClient } = renderWithApi(
    <>
      <NoticeProbe />
      <Outcomes rows={[sampleOutcome, { ...sampleOutcome, agentId: "other", worktree: "other" }]} />
    </>,
    { api: fakeApi({ requestPullRequest, changes, pullRequest }) },
  );
  const button = await screen.findByRole("button", { name: "warden-tf の PR を作成" });
  changes.mockClear();
  pullRequest.mockClear();

  await user.click(button);

  const reason = await findRequestMessage();
  expect(row("warden-tf").contains(reason)).toBe(true);
  expect(screen.getByTestId("notice").textContent).toBe("");
  expect(changes.mock.calls).toEqual([[sampleAgent.id, "warden-tf"]]);
  expect(pullRequest.mock.calls).toEqual([[sampleAgent.id, "warden-tf"]]);

  // 取り直しでは消えない
  await act(() => queryClient.invalidateQueries());
  expect(await findRequestMessage()).toBeTruthy();

  await user.click(button);
  await waitFor(() => expect(screen.queryByText(/起動できませんでした/)).toBeNull());
  expect(button).toHaveProperty("disabled", true);
});

test("失敗の理由は、PR が見つかったら消す", async () => {
  const user = userEvent.setup();
  let found = false;
  const requestPullRequest = async () => {
    throw new ApiError("conflict", "PR #7 がもうあります");
  };
  const pullRequest = async () => (found ? { ...samplePullRequest, number: 7 } : sampleNoPullRequest);
  const { queryClient } = renderWithApi(<Outcomes rows={[sampleOutcome]} />, {
    api: fakeApi({ requestPullRequest, pullRequest }),
  });
  await user.click(await screen.findByRole("button", { name: "warden-tf の PR を作成" }));
  expect(await screen.findByText("PR #7 がもうあります")).toBeTruthy();

  found = true;
  await act(() => queryClient.invalidateQueries());

  expect(await screen.findByRole("button", { name: /^#7 / })).toBeTruthy();
  expect(screen.queryByText("PR #7 がもうあります")).toBeNull();
});

// 依頼を送るあいだに別のタスクへ移ることがある
test("欄を離れているあいだに失敗しても、戻れば理由が出る", async () => {
  const user = userEvent.setup();
  let fail = () => {};
  const requestPullRequest = () =>
    new Promise<void>((_, reject) => (fail = () => reject(new ApiError("conflict", requestMessage))));
  renderWithApi(<Panel />, { api: fakeApi({ requestPullRequest }) });
  const toggle = screen.getByRole("button", { name: "欄の開閉" });
  await user.click(await screen.findByRole("button", { name: "warden-tf の PR を作成" }));

  // 戻っても、終わるまでは押せない
  await user.click(toggle);
  await user.click(toggle);
  expect(await screen.findByRole("button", { name: "warden-tf の PR を作成" })).toHaveProperty("disabled", true);

  await user.click(toggle);
  await act(async () => fail());
  await user.click(toggle);
  expect(await findRequestMessage()).toBeTruthy();
  await waitFor(() => expect(createButton("warden-tf")).toHaveProperty("disabled", false));
});

// 「PR を作る」を押して、依頼が届くまで進める
async function requestPullRequestOnce(api: Parameters<typeof fakeApi>[0] = {}) {
  const user = userEvent.setup();
  const requestPullRequest = vi.fn(async () => {});
  const { events, status } = fakeEvents();
  const rendered = renderWithApi(
    <>
      <Events />
      <Outcomes rows={[sampleOutcome]} />
    </>,
    { api: fakeApi({ requestPullRequest, pullRequest: async () => sampleNoPullRequest, ...api }), events },
  );
  await user.click(await screen.findByRole("button", { name: "warden-tf の PR を作成" }));
  await waitFor(() => expect(requestedButton("warden-tf")).toBeTruthy());
  return { ...rendered, user, requestPullRequest, status };
}

// 依頼のときに待機中でも、状態が変わるまでは依頼済みのまま
test("依頼したら「依頼済み」にして、もう押せない", async () => {
  const { user, requestPullRequest } = await requestPullRequestOnce();
  const button = requestedButton("warden-tf") as HTMLElement;

  expect(button.textContent).toBe("依頼済み");
  expect(button).toHaveProperty("disabled", true);
  await user.click(button);
  expect(requestPullRequest.mock.calls).toEqual([[sampleAgent.id, "warden-tf"]]);
});

test.each<AgentStatus>(["idle", "stopped"])("依頼のあと PR が無いまま %s になったら、また押せる", async (end) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { user, requestPullRequest, status } = await requestPullRequestOnce();

  await status(sampleAgent.id, "working");
  await status(sampleAgent.id, "waiting");
  expect(requestedButton("warden-tf")).toBeTruthy();

  await status(sampleAgent.id, end);
  expect(createButton("warden-tf")).toHaveProperty("disabled", false);
  await user.click(createButton("warden-tf") as HTMLElement);
  expect(requestPullRequest).toHaveBeenCalledTimes(2);
});

// リードが 2 つの worktree にブランチを切っている
const leadRows = [sampleLeadOutcome, { ...sampleLeadOutcome, worktree: "aurora" }];

test("リードの行は worktree ごとに出し、名前にリードの印を付け、worktree で引き分ける", async () => {
  renderWithApi(<Outcomes rows={leadRows} />, {
    api: fakeApi({
      changes: async (_, worktree) => ({ ...sampleChanges, added: worktree === "tsumugi" ? 11 : 22 }),
      pullRequest: async (_, worktree) => ({ ...samplePullRequest, number: worktree === "tsumugi" ? 65 : 66 }),
    }),
  });

  const [first, second] = screen.getAllByRole("listitem");
  expect(within(first).getByTitle("tsumugi（リード）").textContent).toBe("tsumugi（リード）");
  expect(await within(first).findByText("+11")).toBeTruthy();
  expect(await within(first).findByRole("button", { name: /^#65/ })).toBeTruthy();
  expect(within(second).getByTitle("aurora（リード）")).toBeTruthy();
  expect(await within(second).findByText("+22")).toBeTruthy();
  expect(await within(second).findByRole("button", { name: /^#66/ })).toBeTruthy();
});

test("リードへの依頼は、押した行だけを依頼済みにし、リードのターンが終わったら外す。ほかの行の失敗の理由は残す", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup();
  const requestPullRequest = vi.fn(async (_: string, worktree: string) => {
    if (worktree === "aurora") throw new ApiError("conflict", "頼めませんでした");
  });
  const { events, status } = fakeEvents();
  renderWithApi(
    <>
      <Events />
      <Outcomes rows={leadRows} />
    </>,
    { api: fakeApi({ requestPullRequest, pullRequest: async () => sampleNoPullRequest }), events },
  );
  await user.click(await screen.findByRole("button", { name: "tsumugi（リード） の PR を作成" }));
  await waitFor(() => expect(requestedButton("tsumugi（リード）")).toBeTruthy());
  expect(createButton("aurora（リード）")).toHaveProperty("disabled", false);

  await user.click(createButton("aurora（リード）") as HTMLElement);
  expect(await screen.findByText("頼めませんでした")).toBeTruthy();
  expect(requestPullRequest.mock.calls).toEqual([
    [sampleLeadOutcome.agentId, "tsumugi"],
    [sampleLeadOutcome.agentId, "aurora"],
  ]);

  await status(sampleLeadOutcome.agentId, "idle");
  expect(createButton("tsumugi（リード）")).toHaveProperty("disabled", false);
  expect(screen.getByText("頼めませんでした")).toBeTruthy();
});

test("依頼のあとの取り直しが終わる前にターンが終わっても、また押せる", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  // 1 回目は答え、依頼のあとの取り直しは答えない
  const pullRequest = vi
    .fn<() => Promise<PullRequestView>>()
    .mockResolvedValueOnce(sampleNoPullRequest)
    .mockImplementation(pending);
  const { status } = await requestPullRequestOnce({ pullRequest });

  await status(sampleAgent.id, "idle");

  expect(createButton("warden-tf")).toHaveProperty("disabled", false);
});

test("ほかのエージェントのターンが終わっても、依頼済みのまま", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { status } = await requestPullRequestOnce();

  await status("other", "idle");

  expect(requestedButton("warden-tf")).toBeTruthy();
});

test("依頼のあと PR が出たら、PR の行を出してボタンを消す", async () => {
  let found = false;
  const { queryClient } = await requestPullRequestOnce({
    pullRequest: async () => (found ? samplePullRequest : sampleNoPullRequest),
  });

  found = true;
  await act(() => queryClient.invalidateQueries());

  expect(await screen.findByRole("button", { name: /^#42/ })).toBeTruthy();
  expect(requestedButton("warden-tf")).toBeNull();
  expect(createButton("warden-tf")).toBeNull();
});

test("欄を離れて戻っても「依頼済み」で、離れているあいだに終わっていれば、また押せる", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup();
  const { events, status } = fakeEvents();
  renderWithApi(<Panel />, { api: fakeApi({ pullRequest: async () => sampleNoPullRequest }), events });
  const toggle = screen.getByRole("button", { name: "欄の開閉" });
  await user.click(await screen.findByRole("button", { name: "warden-tf の PR を作成" }));
  await waitFor(() => expect(requestedButton("warden-tf")).toBeTruthy());

  await user.click(toggle);
  await user.click(toggle);
  await waitFor(() => expect(requestedButton("warden-tf")).toHaveProperty("disabled", true));

  await user.click(toggle);
  await status(sampleAgent.id, "idle");
  await user.click(toggle);
  await waitFor(() => expect(createButton("warden-tf")).toHaveProperty("disabled", false));
});

test("依頼済みを外しても、その前の失敗の理由は戻らない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const requestPullRequest = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce(new ApiError("conflict", requestMessage))
    .mockResolvedValue();
  const user = userEvent.setup();
  const { events, status } = fakeEvents();
  renderWithApi(<Panel />, {
    api: fakeApi({ requestPullRequest, pullRequest: async () => sampleNoPullRequest }),
    events,
  });
  await user.click(await screen.findByRole("button", { name: "warden-tf の PR を作成" }));
  await findRequestMessage();
  await waitFor(() => expect(createButton("warden-tf")).toHaveProperty("disabled", false));
  await user.click(createButton("warden-tf") as HTMLElement);
  await waitFor(() => expect(requestedButton("warden-tf")).toBeTruthy());

  await status(sampleAgent.id, "idle");

  expect(createButton("warden-tf")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test.each<[string, Partial<PullRequestView>, string]>([
  ["下書き", { state: "draft", review: "required", ci: "success" }, "#42 下書き CI 成功"],
  ["修正の依頼", { review: "changes_requested", ci: "failure" }, "#42 修正の依頼あり CI 失敗"],
  ["承認済みでチェックが無い", { review: "approved", ci: "none" }, "#42 承認済み"],
  ["レビューが要らない", { review: "none", ci: "none" }, "#42 オープン"],
])("PR の状態を 1 つの文言にまとめる(%s)", async (_, overrides, name) => {
  renderWithApi(<Outcomes rows={[sampleTeamOutcome]} />, {
    api: fakeApi({ pullRequest: async () => ({ ...samplePullRequest, ...overrides }) }),
  });

  expect(await screen.findByRole("button", { name })).toBeTruthy();
});

test.each<[PullRequestView["state"], string]>([
  ["merged", "マージ済み"],
  ["closed", "クローズ"],
])("%s では CI を出さない", async (state, label) => {
  renderWithApi(<Outcomes rows={[sampleTeamOutcome]} />, {
    api: fakeApi({ pullRequest: async () => ({ ...samplePullRequest, state, ci: "failure" }) }),
  });

  await userEvent.click(await screen.findByRole("button", { name: "完了 1" }));
  expect(screen.getByRole("button", { name: `#42 ${label}` })).toBeTruthy();
});

const mergedPullRequest: PullRequestView = { ...samplePullRequest, state: "merged" };
const finishedToggle = (count: number) => screen.findByRole("button", { name: `完了 ${count}` });

test("PR がマージ済みかクローズの行は「完了」にたたみ、開くと見られる", async () => {
  const user = userEvent.setup();
  const closedPullRequest = { ...sampleOutcome, agentId: "closed-pr", worktree: "closed-pr" };
  renderWithApi(<Outcomes rows={[sampleTeamOutcome, closedPullRequest, sampleOutcome]} />, {
    api: fakeApi({
      pullRequest: async (id) => {
        if (id === sampleTeamOutcome.agentId) return mergedPullRequest;
        return id === "closed-pr" ? { ...samplePullRequest, state: "closed" } : samplePullRequest;
      },
    }),
  });

  const toggle = await finishedToggle(2);
  expect(screen.queryByText(sampleTeamOutcome.worktree)).toBeNull();
  expect(screen.queryByText("closed-pr")).toBeNull();
  expect(row(sampleOutcome.worktree)).toBeTruthy();

  await user.click(toggle);
  expect(within(row(sampleTeamOutcome.worktree)).getByRole("button", { name: /^#42 マージ済み/ })).toBeTruthy();
  expect(within(row("closed-pr")).getByRole("button", { name: /^#42 クローズ/ })).toBeTruthy();
});

test("クローズ済みのエージェントの行は、PR が無ければたたみ、PR がオープンなら終わるまで残す", async () => {
  let current = samplePullRequest;
  const withoutPullRequest = { ...sampleOutcome, closed: true };
  const waiting = { ...sampleTeamOutcome, closed: true };
  const { queryClient } = renderWithApi(<Outcomes rows={[withoutPullRequest, waiting]} />, {
    api: fakeApi({ pullRequest: async (id) => (id === waiting.agentId ? current : sampleNoPullRequest) }),
  });

  await finishedToggle(1);
  expect(screen.queryByText(withoutPullRequest.worktree)).toBeNull();
  expect(row(waiting.worktree)).toBeTruthy();

  current = mergedPullRequest;
  await act(() => queryClient.invalidateQueries());
  await finishedToggle(2);
  expect(screen.queryByText(waiting.worktree)).toBeNull();
});

test("PR を調べられていない行は、エージェントがクローズ済みでもたたまない", async () => {
  renderWithApi(<Outcomes rows={[{ ...sampleOutcome, closed: true }]} />, { api: fakeApi({ pullRequest: failing }) });

  await within(row(sampleOutcome.worktree)).findByText("予期しないエラーが起きました");
  expect(screen.queryByRole("button", { name: /^完了/ })).toBeNull();
});
