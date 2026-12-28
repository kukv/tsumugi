import type { MachineView } from "../api/client";
import { Banner } from "../ui/Banner";
import { versionGap } from "./machines";

// つながらない理由の文。seen は、つながっていたことがあるか
function reason(machine: MachineView, local: MachineView, seen: boolean): string {
  const { name, state } = machine;
  switch (state) {
    case "connecting":
      return seen ? `${name} との接続が切れました。再接続しています` : `${name} に接続しています`;
    case "offline":
      return seen
        ? `${name} との接続が切れました。再接続しています`
        : `${name} に接続できません。再接続を繰り返しています`;
    case "incompatible": {
      const gap = versionGap(local, machine);
      return `${name} とはアプリのバージョンが違うため、接続できません${gap && `（${gap}）`}`;
    }
    case "denied":
      return `${name} に許可されていないため、接続できません`;
    case "online":
      return "";
    default:
      state satisfies never;
      return "";
  }
}

type Props = {
  // 見ている PC
  machine: MachineView;
  // 手元の PC(版を比べて出すため)
  local: MachineView;
};

// 切れたときの帯。会話は下に残したままにする
export function ConnectionBanner({ machine, local }: Props) {
  return (
    // 読み上げの範囲は、切れる前から置いておく(後から足した範囲は読み上げられない)
    <div role="status">
      {machine.state !== "online" && (
        <div className="shrink-0 border-b border-line px-5 py-2.5">
          <Banner tone="warning">{reason(machine, local, true)}</Banner>
        </div>
      )}
    </div>
  );
}

// まだ何も取れていない PC を見ているときに、中央に出す文
export function ConnectionMessage({ machine, local }: Props) {
  return (
    <p role="status" className="m-0 text-center">
      {reason(machine, local, false)}
    </p>
  );
}
