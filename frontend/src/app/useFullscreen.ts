import { useEffect, useState } from "react";
import { useApp } from "./AppProviders";

// 窓が全画面か。全画面では macOS の信号ボタンが隠れる
export function useFullscreen(): boolean {
  const { fullscreen: connect } = useApp();
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => connect(setFullscreen), [connect]);
  return fullscreen;
}
