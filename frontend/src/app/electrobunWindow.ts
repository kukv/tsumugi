import type { SubscribeMessages } from "./electrobunMessages";
import type { ConnectWindowFrame } from "./windowFrame";

// Electrobun 版の窓の状態。全画面かどうかは bun が窓の大きさが変わるたびに知らせる。
// macOS の帯が上端を隠す高さは Electrobun からは分からないので、常に 0 とする
export function connectElectrobunWindow(subscribe: SubscribeMessages): ConnectWindowFrame {
  return (onChange) => subscribe("windowFrame", ({ fullscreen }) => onChange({ fullscreen, covered: 0 }));
}
