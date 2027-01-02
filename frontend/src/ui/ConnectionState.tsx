import { CircleCheck, CircleX } from "lucide-react";
import { cx } from "./cx";

// リモート接続の相手の状態。色(緑と赤)に加えて、印の形(チェックと×)と文言でも分ける。
// 名前の横に置くので、名前に押されて潰れないよう、幅は縮めず折り返さない
export function ConnectionState({ connected }: { connected: boolean }) {
  const Icon = connected ? CircleCheck : CircleX;
  return (
    <span
      data-connected={connected}
      className={cx(
        "inline-flex shrink-0 items-center gap-1 text-xs font-semibold whitespace-nowrap",
        connected ? "text-connected" : "text-disconnected",
      )}
    >
      <Icon aria-hidden="true" className="size-3.5" strokeWidth={2} />
      {connected ? "接続中" : "切断中"}
    </span>
  );
}
