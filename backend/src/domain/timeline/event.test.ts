import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as timelinetest from "../../timelinetest/timelinetest";
import * as attachment from "../attachment/attachment";
import * as timeline from "./timeline";

describe("TestPrompt", () => {
  const msg = { kind: "message", role: "user" } as const;
  const tests: { name: string; ev: timeline.MessageEvent; want: string }[] = [
    { name: "利用者の発言", ev: timelinetest.event({ ...msg, text: "直して" }), want: "直して" },
    {
      name: "送り手あり",
      ev: timelinetest.event({ ...msg, from: "aurora", text: "終わりました" }),
      want: "［aurora より］終わりました",
    },
    {
      name: "アプリからの知らせ",
      ev: timelinetest.event({ ...msg, from: timeline.fromApp, text: "x" }),
      want: "［tsumugi アプリより］x",
    },
    {
      name: "宛先あり",
      ev: timelinetest.event({ ...msg, to: "aurora", text: "止めて" }),
      want: "［利用者 → aurora］止めて",
    },
    {
      name: "別の PC から届いた文の写し。PC の名前は入れない",
      ev: timelinetest.event({ ...msg, to: "aurora", via: "居間の PC", text: "止めて" }),
      want: "［別の PC の利用者 → aurora］止めて",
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
    const ev = timelinetest.event({ ...msg, text: "見て", attachments: [file] });
    const want = `見て\n\n添付ファイル:\n- a.txt: ${fspathtest.path("/att/a.txt")}`;
    expect(timeline.prompt(ev)).toBe(want);
    // 会話の始め直しの要約にも、場所を残す
    expect(timeline.recap([ev], "lead")).toBe(`【利用者】\n${want}`);
    expect(timelinetest.open(timeline.build([ev], () => false))[0]?.attachments).toEqual([file]);
  });
  for (const tt of tests) {
    test(tt.name, () => {
      expect(timeline.prompt(tt.ev)).toBe(tt.want);
    });
  }
});

test("別の PC から届いた文は、自分の発言のまま、本文だけを流す", () => {
  const ev: timeline.MessageEvent = {
    kind: "message",
    at: new Date(0),
    role: "user",
    text: "やあ",
    via: "居間の PC",
  };
  expect(timeline.isOwn(ev)).toBe(true);
  expect(timeline.prompt(ev)).toBe("やあ");
});
