import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { ActivityView, AgentView, ContextUsageView, TaskView } from "../../api/client";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleLeadTask, sampleLead, sampleTeamAgent, sampleTeamTask } from "../../testing/samples";
import { SidePanel } from "./SidePanel";

// ブランチの無いエージェントも並べる
const unbranched: AgentView = {
  ...sampleTeamAgent,
  id: "00000000-0000-4000-8000-000000000299",
  name: "nobranch",
  title: "nobranch",
  branch: "",
};
const task: TaskView = { ...sampleTeamTask, agents: [...sampleTeamTask.agents, unbranched] };

const usage = (u: Partial<ContextUsageView>): ContextUsageView => ({
  known: true,
  percent: 42,
  tokens: 84_000,
  maxTokens: 200_000,
  high: false,
  ...u,
});

function contextList() {
  return within(screen.getByRole("list", { name: "コンテキスト" }));
}

test("見出し「コンテキスト」の下に、全員をツリーの順に名前、割合、棒で 1 行ずつ出す", async () => {
  renderWithApi(<SidePanel task={task} agent={sampleLead} onOpen={() => {}} />, {
    api: fakeApi({ contextUsage: async () => usage({}) }),
  });

  expect(screen.getByRole("heading", { name: "コンテキスト" })).toBeTruthy();
  const list = contextList();
  await waitFor(() => expect(list.getAllByText("42%")).toHaveLength(4));
  const rows = list.getAllByRole("button");
  expect(rows.map((r) => r.textContent)).toEqual(
    ["リード", "aurora", "warden-tf", "nobranch"].map((name) => `${name}42%Claude84,000 / 200,000`),
  );
  expect(list.getAllByRole("meter")).toHaveLength(4);
  expect(rows[0]?.title).toBe("リード\n84,000 / 200,000（自動圧縮の枠）");
});

test("CLI の名前は、その会話の AI に合わせる", async () => {
  const codexLead = { ...sampleLead, choice: { ai: "openai" as const, model: "", effort: "" } };
  renderWithApi(<SidePanel task={{ ...task, agents: [codexLead] }} agent={codexLead} onOpen={() => {}} />, {
    api: fakeApi({ contextUsage: async () => usage({}) }),
  });
  expect(await contextList().findByText("OpenAI")).toBeTruthy();
});

test("high の行の棒は注意の色にする", async () => {
  renderWithApi(<SidePanel task={task} agent={sampleLead} onOpen={() => {}} />, {
    api: fakeApi({
      contextUsage: async (id) => usage(id === sampleTeamAgent.id ? { percent: 85, high: true } : {}),
    }),
  });

  const meter = await contextList().findByRole("meter", { name: "aurora のコンテキスト" });
  expect(meter.querySelector(".bg-waiting")).not.toBeNull();
  const lead = contextList().getByRole("meter", { name: "リード のコンテキスト" });
  expect(lead.querySelector(".bg-waiting")).toBeNull();
});

test("一度も取れていない行は名前だけを出し、割合と棒を出さない", async () => {
  const contextUsage = vi.fn(async (id: string) =>
    id === sampleLead.id ? usage({}) : { known: false, percent: 0, tokens: 0, maxTokens: 0, high: false },
  );
  renderWithApi(<SidePanel task={task} agent={sampleLead} onOpen={() => {}} />, { api: fakeApi({ contextUsage }) });

  const list = contextList();
  expect(await list.findByText("42%")).toBeTruthy();
  expect(list.getAllByRole("meter")).toHaveLength(1);
  expect(list.queryByText("0%")).toBeNull();
  expect(list.getByRole("button", { name: "aurora" }).title).toBe("aurora");
});

test("100% を超えたら割合はそのまま、棒は満タン。行を押すとその会話を開く", async () => {
  const user = userEvent.setup();
  const onOpen = vi.fn();
  renderWithApi(<SidePanel task={task} agent={sampleLead} onOpen={onOpen} />, {
    api: fakeApi({ contextUsage: async (id) => usage(id === sampleTeamAgent.id ? { percent: 112, high: true } : {}) }),
  });

  const list = contextList();
  expect(await list.findByText("112%")).toBeTruthy();
  expect(list.getByRole("meter", { name: "aurora のコンテキスト" }).getAttribute("aria-valuenow")).toBe("100");
  await user.click(list.getByRole("button", { name: /^aurora/ }));
  expect(onOpen).toHaveBeenCalledWith(sampleTeamAgent);
});

test("開いている会話のサブエージェントとプロセスだけを、種類ごとに出す", async () => {
  const activities = async (id: string): Promise<ActivityView[]> =>
    id === sampleTeamAgent.id
      ? [
          { id: "1", kind: "subagent", description: "調査", detail: "Explore", background: true },
          { id: "2", kind: "job", description: "テスト", detail: "bun run test", background: true },
        ]
      : [{ id: "1", kind: "job", description: "ほかの会話のもの", detail: "ls", background: false }];
  renderWithApi(<SidePanel task={task} agent={sampleTeamAgent} onOpen={() => {}} />, { api: fakeApi({ activities }) });

  const rows = (name: string) => within(screen.getByRole("list", { name })).getAllByRole("listitem");
  await screen.findByRole("list", { name: "プロセス" });
  // サブエージェントには「バックグラウンド」を付けない
  expect(rows("サブエージェント").map((r) => r.textContent)).toEqual(["調査Explore"]);
  expect(rows("プロセス").map((r) => r.textContent)).toEqual(["テストバックグラウンド"]);
  expect(rows("プロセス")[0]?.title).toBe("テスト\nbun run test");
  expect(screen.queryByText("ほかの会話のもの")).toBeNull();
});

test("コンテキストの下に、見出し「成果」と成果の行を出す", async () => {
  renderWithApi(<SidePanel task={task} agent={sampleLead} onOpen={() => {}} />);

  const panel = screen.getByRole("complementary", { name: "タスクの様子" });
  expect(
    within(panel)
      .getAllByRole("heading")
      .map((h) => h.textContent),
  ).toEqual(["コンテキスト", "成果"]);
  expect(screen.getByRole("button", { name: "リード" })).toBeTruthy();
  expect(screen.getByTitle("tsumugi（リード）")).toBeTruthy();
});

test("ブランチを切った worktree が無いタスクでは、見出し「成果」を出さない", () => {
  renderWithApi(<SidePanel task={sampleLeadTask} agent={sampleLead} onOpen={() => {}} />);

  expect(screen.getByRole("heading", { name: "コンテキスト" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "成果" })).toBeNull();
});
