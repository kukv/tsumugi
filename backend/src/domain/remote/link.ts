// つなぐ側から見た、相手とのつながりの状態。

export type LinkState = "connecting" | "online" | "offline" | "incompatible" | "denied";

// lost はつながっていたものが切れた、failed はつなげなかった(相手の答えは無い)。
export type LinkEvent = "online" | "lost" | "failed" | "incompatible" | "denied";

// 出来事のあとの状態。
// つなぎ直しを試すたびに表示が揺れないよう、試し始めても状態は変えない。
// 相手の答え(denied と incompatible)は、次の答えが来るまで残す。
export function nextState(state: LinkState, event: LinkEvent): LinkState {
  switch (event) {
    case "lost":
      return "connecting";
    case "failed":
      return state === "connecting" ? "offline" : state;
    case "online":
    case "incompatible":
    case "denied":
      return event;
    default:
      event satisfies never;
      return state;
  }
}

const maxRetryMs = 30_000;

// 続けて failures 回つなげなかったあと、次に試すまでの間隔。切れた直後は 0 回。
export function retryDelayMs(failures: number): number {
  return Math.min(1000 * 2 ** failures, maxRetryMs);
}
