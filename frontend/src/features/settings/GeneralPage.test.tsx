import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { GeneralPage } from "./GeneralPage";

test("クローズ済みのエージェントを残す数だけを保存できる。範囲の外なら保存できない", async () => {
  const user = userEvent.setup();
  const saveKeepClosed = vi.fn(async () => {});
  const saveLocations = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  renderWithApi(<GeneralPage onDirtyChange={onOpenChange} />, {
    api: fakeApi({ saveKeepClosed, saveLocations }),
  });
  const field = await screen.findByRole("spinbutton", { name: "クローズ済みのエージェントを残す数" });
  expect(field).toHaveProperty("value", "5");
  const save = screen.getByRole("button", { name: "保存" });

  for (const bad of ["101", "1.5", ""]) {
    fireEvent.change(field, { target: { value: bad } });
    expect(save).toHaveProperty("disabled", true);
  }
  fireEvent.change(field, { target: { value: "0" } });
  await user.click(save);
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(saveKeepClosed.mock.calls).toEqual([[0]]);
  expect(saveLocations).not.toHaveBeenCalled();
});

test("何も変えていなければ保存できない", async () => {
  const saveKeepClosed = vi.fn(async () => {});
  renderWithApi(<GeneralPage onDirtyChange={() => {}} />, { api: fakeApi({ saveKeepClosed }) });
  const save = await screen.findByRole("button", { name: "保存" });
  await userEvent.setup().click(save);
  expect(save).toHaveProperty("disabled", true);
  expect(saveKeepClosed).not.toHaveBeenCalled();
});
