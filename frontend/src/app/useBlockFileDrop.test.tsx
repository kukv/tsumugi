import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { useBlockFileDrop } from "./useBlockFileDrop";

function Page() {
  useBlockFileDrop();
  return <p>本文</p>;
}

test("ファイルのドロップだけを止める(文字のドラッグは止めない)", () => {
  render(<Page />);
  // 既定の動きを止めると false が返る
  expect(fireEvent.drop(screen.getByText("本文"), { dataTransfer: { types: ["Files"] } })).toBe(false);
  expect(fireEvent.dragOver(screen.getByText("本文"), { dataTransfer: { types: ["Files"] } })).toBe(false);
  expect(fireEvent.drop(screen.getByText("本文"), { dataTransfer: { types: ["text/plain"] } })).toBe(true);
});
