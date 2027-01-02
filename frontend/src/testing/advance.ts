import { act } from "@testing-library/react";
import { vi } from "vitest";

// 偽の時計(vi.useFakeTimers)を ms だけ進め、その間のタイマーと描き直しを流し切る。
// 実際の時間で待つと、遅い環境では何も起きないうちに確かめてしまう
export const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
