import { describe, expect, test } from "bun:test";
import * as timeline from "./timeline";

describe("TestPrompt", () => {
  const msg = { kind: timeline.kindMessage, role: timeline.roleUser } as const;
  const tests: { name: string; ev: timeline.Event; want: string }[] = [
    { name: "利用者の発言", ev: new timeline.Event({ ...msg, text: "直して" }), want: "直して" },
    {
      name: "送り手あり",
      ev: new timeline.Event({ ...msg, from: "br-cluster", text: "終わりました" }),
      want: "［br-cluster より］終わりました",
    },
    {
      name: "アプリからの知らせ",
      ev: new timeline.Event({ ...msg, from: timeline.fromApp, text: "x" }),
      want: "［tsumugi アプリより］x",
    },
    {
      name: "宛先あり",
      ev: new timeline.Event({ ...msg, to: "br-cluster", text: "止めて" }),
      want: "［利用者 → br-cluster］止めて",
    },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      expect(tt.ev.prompt()).toBe(tt.want);
    });
  }
});
