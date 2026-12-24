import { describe, expect, test } from "bun:test";
import * as event from "./event";

describe("TestPrompt", () => {
  const msg = { kind: event.kindMessage, role: event.roleUser } as const;
  const tests: { name: string; ev: event.Event; want: string }[] = [
    { name: "利用者の発言", ev: new event.Event({ ...msg, text: "直して" }), want: "直して" },
    {
      name: "送り手あり",
      ev: new event.Event({ ...msg, from: "br-cluster", text: "終わりました" }),
      want: "［br-cluster より］終わりました",
    },
    {
      name: "アプリからの知らせ",
      ev: new event.Event({ ...msg, from: event.fromApp, text: "x" }),
      want: "［tsumugi アプリより］x",
    },
    {
      name: "宛先あり",
      ev: new event.Event({ ...msg, to: "br-cluster", text: "止めて" }),
      want: "［利用者 → br-cluster］止めて",
    },
  ];
  for (const tt of tests) {
    test(tt.name, () => {
      expect(tt.ev.prompt()).toBe(tt.want);
    });
  }
});
