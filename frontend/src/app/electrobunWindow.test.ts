import { describe, expect, it, vi } from "vitest";
import { createMessageHub } from "./electrobunMessages";
import { connectElectrobunWindow } from "./electrobunWindow";

describe("connectElectrobunWindow", () => {
  it("全画面かどうかを伝え、隠れる高さは常に 0 にする", () => {
    const hub = createMessageHub();
    const onChange = vi.fn();
    const disconnect = connectElectrobunWindow(hub.subscribe)(onChange);

    hub.messages.windowFrame({ fullscreen: true });
    expect(onChange).toHaveBeenLastCalledWith({ fullscreen: true, covered: 0 });
    hub.messages.windowFrame({ fullscreen: false });
    expect(onChange).toHaveBeenLastCalledWith({ fullscreen: false, covered: 0 });

    disconnect();
    hub.messages.windowFrame({ fullscreen: true });
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
