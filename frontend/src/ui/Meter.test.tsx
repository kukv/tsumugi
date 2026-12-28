import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { Meter } from "./Meter";

test("読み上げの名前と割合を持ち、割合は 0 から 100 に収める", () => {
  render(
    <>
      <Meter percent={42} high={false} label="ふつう" />
      <Meter percent={112} high label="超え" />
      <Meter percent={-3} high={false} label="負" />
    </>,
  );
  expect(screen.getByRole("meter", { name: "ふつう" }).getAttribute("aria-valuenow")).toBe("42");
  expect(screen.getByRole("meter", { name: "超え" }).getAttribute("aria-valuenow")).toBe("100");
  expect(screen.getByRole("meter", { name: "負" }).getAttribute("aria-valuenow")).toBe("0");
});

test("読み上げる割合は、100 を超えてもそのまま", () => {
  render(<Meter percent={112} high label="超え" />);
  expect(screen.getByRole("meter").getAttribute("aria-valuetext")).toBe("112%");
});
