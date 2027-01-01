import { screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { fakeApi } from "../../testing/fakeApi";
import { renderWithApi } from "../../testing/render";
import { AttachmentList } from "./AttachmentList";

test("agentId を渡さないと、画像でも中身を取りに行かず名前だけを出す", () => {
  const attachmentData = vi.fn(async () => ({ media: "image/png", data: "" }));
  const view = { id: "att_01", name: "screen.png", size: 1, image: true };
  const { container } = renderWithApi(<AttachmentList items={[{ key: view.id, name: view.name, view }]} />, {
    api: fakeApi({ attachmentData }),
  });

  expect(screen.getByText("screen.png")).toBeTruthy();
  expect(attachmentData).not.toHaveBeenCalled();
  expect(container.querySelector("img")).toBeNull();
});
