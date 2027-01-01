import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PlanUsageView } from "../../api/client";
import * as notice from "../../app/notice";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { PlanUsage } from "./PlanUsage";

// 時刻は手元の時刻で組む(どのタイムゾーンでも同じ表示になる)
const at = (month: number, day: number, hour: number, minute = 0) =>
  new Date(2026, month - 1, day, hour, minute).toISOString();

const fiveHour = { name: "5h", percent: 42, resetsAt: at(12, 26, 18) };
const weekly = { name: "週", percent: 63, resetsAt: at(12, 29, 9) };
const usage: PlanUsageView = {
  ai: "claude",
  windows: [fiveHour, weekly],
  takenAt: at(12, 26, 14, 58),
};

// Date だけを止める(waitFor のタイマーは本物のまま)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 26, 15, 0));
});
afterEach(() => vi.useRealTimers());

function renderUsage(planUsage: () => Promise<PlanUsageView[]>) {
  const request = vi.fn(planUsage);
  const result = renderWithApi(<PlanUsage />, { api: fakeApi({ planUsage: request }) });
  return { ...result, request };
}

const rows = () => screen.getAllByRole("listitem").map((li) => li.textContent);

test("届いた枠ごとに、見出しと横棒と割合とリセットの時刻を出す", async () => {
  renderUsage(async () => [usage]);
  await screen.findByRole("list", { name: "Claude のプランの使用率" });
  expect(screen.getByRole("heading", { name: "Claude" })).toBeTruthy();
  expect(rows()).toEqual(["5h42%18:00 リセット", "週63%12/29 09:00 リセット"]);
  expect(screen.getAllByRole("meter").map((m) => m.getAttribute("aria-valuenow"))).toEqual(["42", "63"]);
  // 取ったばかりの値には、取った時刻を出さない
  expect(screen.getByRole("list").getAttribute("title")).toBeNull();
});

test("AI ごとに見出しと枠を分けて出す", async () => {
  const openai: PlanUsageView = { ...usage, ai: "openai", windows: [{ name: "30日", percent: 7, resetsAt: "" }] };
  renderUsage(async () => [usage, openai]);
  const list = await screen.findByRole("list", { name: "OpenAI のプランの使用率" });
  expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual(["Claude", "OpenAI"]);
  expect(list.textContent).toBe("30日7%");
});

test("リセットの時刻が分からなければ、その文だけを出さない", async () => {
  renderUsage(async () => [{ ...usage, windows: [{ ...fiveHour, resetsAt: "" }, weekly] }]);
  await screen.findByRole("list");
  expect(rows()).toEqual(["5h42%", "週63%12/29 09:00 リセット"]);
});

test("取った時刻が 5 分より古ければ、title に出す", async () => {
  renderUsage(async () => [{ ...usage, takenAt: at(12, 26, 14, 54) }]);
  expect((await screen.findByRole("list")).getAttribute("title")).toBe("14:54 に取得");
});

test("前の日に取った値なら、title に日付と時刻を出す", async () => {
  renderUsage(async () => [{ ...usage, takenAt: at(12, 25, 14, 54) }]);
  expect((await screen.findByRole("list")).getAttribute("title")).toBe("12/25 14:54 に取得");
});

test("一度も取れていなければ、何も描かない", async () => {
  const { container, request, queryClient } = renderUsage(async () => []);
  await waitFor(() => expect(request).toHaveBeenCalled());
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(container.innerHTML).toBe("");
});

test("要求が失敗しても、何も描かず、通知も出さない", async () => {
  const showNotice = vi.spyOn(notice, "showNotice");
  const { container, request, queryClient } = renderUsage(async () => {
    throw new Error("失敗");
  });
  await waitFor(() => expect(request).toHaveBeenCalled());
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(container.innerHTML).toBe("");
  expect(showNotice).not.toHaveBeenCalled();
});
