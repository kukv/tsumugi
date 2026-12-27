import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as attachment from "../attachment/attachment";
import * as timeline from "./timeline";

describe("TestPrompt", () => {
  const msg = { kind: timeline.kindMessage, role: timeline.roleUser } as const;
  const tests: { name: string; ev: timeline.Event; want: string }[] = [
    { name: "利用者の発言", ev: new timeline.Event({ ...msg, text: "直して" }), want: "直して" },
    {
      name: "送り手あり",
      ev: new timeline.Event({ ...msg, from: "aurora", text: "終わりました" }),
      want: "［aurora より］終わりました",
    },
    {
      name: "アプリからの知らせ",
      ev: new timeline.Event({ ...msg, from: timeline.fromApp, text: "x" }),
      want: "［tsumugi アプリより］x",
    },
    {
      name: "宛先あり",
      ev: new timeline.Event({ ...msg, to: "aurora", text: "止めて" }),
      want: "［利用者 → aurora］止めて",
    },
  ];
  test("添付は、名前とコピーの場所を本文の後ろに書く", () => {
    const file = new attachment.Attachment({
      id: attachment.newID(),
      name: attachment.newName("a.txt"),
      path: fspathtest.abs("/att/a.txt"),
      size: 1,
      media: "",
      inline: false,
    });
    const ev = new timeline.Event({ ...msg, text: "見て", attachments: [file] });
    const want = `見て\n\n添付ファイル:\n- a.txt: ${fspathtest.path("/att/a.txt")}`;
    expect(ev.prompt()).toBe(want);
    // 会話の始め直しの要約にも、場所を残す
    expect(timeline.recap([ev], "lead")).toBe(`【利用者】\n${want}`);
    expect(timeline.build([ev], () => false)[0]?.attachments).toEqual([file]);
  });
  for (const tt of tests) {
    test(tt.name, () => {
      expect(tt.ev.prompt()).toBe(tt.want);
    });
  }
});
