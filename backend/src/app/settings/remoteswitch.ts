// 別の PC とつなぐ機能のオンとオフ。実装は app/remote。
export interface RemoteSwitch {
  start(): void;
  stop(): void;
  // いまオンか。
  isOn(): boolean;
}
