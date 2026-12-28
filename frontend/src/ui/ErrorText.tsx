import type { ReactNode } from "react";
import { cx } from "./cx";

// 欄や操作の下に出すエラーの文。出たときに読み上げる
export function ErrorText({ size = "xs", children }: { size?: "xs" | "2xs"; children: ReactNode }) {
  return (
    <p role="alert" className={cx("m-0 text-danger", size === "xs" ? "text-xs" : "text-2xs")}>
      {children}
    </p>
  );
}
