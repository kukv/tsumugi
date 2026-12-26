import { MutationObserver, onlineManager, type QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createQueryClient } from "./queryClient";

let client: QueryClient;

beforeEach(() => {
  client = createQueryClient();
  client.mount();
  onlineManager.setOnline(false);
});

afterEach(() => {
  client.unmount();
  client.clear();
  onlineManager.setOnline(true);
});

test("オフラインでも調べて失敗の理由を出し、つながったらすぐ取り直す", async () => {
  const queryFn = vi
    .fn<() => Promise<string>>()
    .mockRejectedValueOnce(new Error("つながりません"))
    .mockResolvedValue("PR");
  const observer = new QueryObserver(client, { queryKey: ["pull-request"], queryFn });
  const unsubscribe = observer.subscribe(() => {});

  await vi.waitFor(() => expect(observer.getCurrentResult().error?.message).toBe("つながりません"));

  onlineManager.setOnline(true);
  await vi.waitFor(() => expect(observer.getCurrentResult()).toMatchObject({ data: "PR", error: null }));
  unsubscribe();
});

// 止めておくと、つながったときに、忘れたころの「PR を作る」が push してしまう
test("オフラインでも更新をすぐに流す", async () => {
  const mutationFn = vi.fn(async () => {});
  void new MutationObserver(client, { mutationFn }).mutate();

  await vi.waitFor(() => expect(mutationFn).toHaveBeenCalledTimes(1));
});
