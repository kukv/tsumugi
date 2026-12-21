import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { sampleAgent } from "../../testing/samples";
import { Composer } from "./Composer";

test("変換中の ⌘Enter では送らない", async () => {
  const user = userEvent.setup();
  const send = vi.fn(async () => {});
  renderWithApi(<Composer agent={sampleAgent} />, { api: fakeApi({ send }) });
  const box = screen.getByRole("textbox", { name: "あなたとして zitadel-tf に送る" });
  await user.type(box, "なしで");

  // 変換の確定。isComposing が真のものと、Safari のように偽で keyCode 229 のもの
  fireEvent.keyDown(box, { key: "Enter", metaKey: true, isComposing: true });
  fireEvent.keyDown(box, { key: "Enter", metaKey: true, keyCode: 229 });
  // 送るのは非同期なので、呼ばれるならここまでに呼ばれる
  await act(() => new Promise((r) => setTimeout(r, 50)));

  expect(send).not.toHaveBeenCalled();
  expect((box as HTMLTextAreaElement).value).toBe("なしで");
});
