import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import { ConflictError, ValidationError } from "../errors";
import * as attachment from "./attachment";

const file = (name: string, media: attachment.Media = "") =>
  new attachment.Attachment({
    id: attachment.newID(),
    name: attachment.newName(name),
    path: fspathtest.abs(`/att/${name}`),
    size: 3,
    media,
    inline: false,
  });

function caught(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error("投げなかった");
}

describe("newName", () => {
  test.each([
    ["画面 1.png", "画面 1.png"],
    ["/etc/passwd", "passwd"],
    ["C:\\Users\\a\\log.txt", "log.txt"],
    ["../..", "file"],
    ["", "file"],
    ['a<b>:"|?*.txt', "ab.txt"],
    ["a\nb\u202e.txt", "ab.txt"],
    ["末尾. . ", "末尾"],
    [".env", ".env"],
    ["CON", "_CON"],
    ["nul.txt", "_nul.txt"],
    ["console.txt", "console.txt"],
  ])("%j は %j になる", (raw, want) => {
    expect(attachment.newName(raw).toString()).toBe(want);
  });

  test("長い名前は、拡張子を残して 60 文字にする", () => {
    const got = attachment.newName("😀".repeat(100) + ".png").toString();
    expect(got).toBe("😀".repeat(56) + ".png");
    expect([...attachment.newName("a".repeat(30) + "." + "b".repeat(60)).toString()].length).toBe(60);
  });
});

test("parseID は UUID でない値(パスなど)を断る", () => {
  const e = caught(() => attachment.parseID("../x"));
  expect(e).toBeInstanceOf(ValidationError);
  expect((e as Error).message).toBe('入力が正しくありません: 添付の ID "../x" が正しくありません');
});

test("parseMedia は知らない種類を断る", () => {
  expect(attachment.parseMedia("image/png")).toBe("image/png");
  expect((caught(() => attachment.parseMedia("image/svg+xml")) as Error).message).toBe(
    '入力が正しくありません: 添付の種類 "image/svg+xml" が正しくありません',
  );
});

describe("canInline", () => {
  const png = (width: number, height: number): attachment.Picture => ({ media: "image/png", width, height });
  const limit = (5 * 1024 * 1024 * 3) / 4;
  test("base64 で 5MB、縦横 8000 ピクセルまで", () => {
    expect(attachment.canInline(png(8000, 8000), limit)).toBe(true);
    expect(attachment.canInline(png(1, 1), limit + 1)).toBe(false);
    expect(attachment.canInline(png(8001, 1), 1)).toBe(false);
    expect(attachment.canInline(png(1, 8001), 1)).toBe(false);
    expect(attachment.canInline({ media: "", width: 1, height: 1 }, 1)).toBe(false);
  });
});

test("画像そのものを渡すのは、base64 の合計が 20MB に収まる分だけ", () => {
  const image = (size: number, inline = true) =>
    new attachment.Attachment({ ...file("a.png", "image/png"), size, inline });
  const big = (5 * 1024 * 1024 * 3) / 4;
  const four = [image(big), image(big), image(big), image(big)];
  expect(attachment.inlined([image(1, false), ...four])).toEqual(four);
  expect(attachment.inlined([...four, image(1)])).toEqual(four);
});

describe("上限", () => {
  test("1 つ 20MB まで", () => {
    const name = attachment.newName("a.zip");
    attachment.requireSize(name, 20 * 1024 * 1024);
    const e = caught(() => attachment.requireSize(name, 20 * 1024 * 1024 + 1));
    expect(e).toBeInstanceOf(ValidationError);
    expect((e as Error).message).toBe(
      '入力が正しくありません: "a.zip" は大きすぎます。添付できるのは 1 つ 20MB までです',
    );
  });

  test("1 回に 10 個まで", () => {
    const ids = Array.from({ length: 11 }, () => attachment.newID());
    attachment.requireCount(ids.slice(1));
    const e = caught(() => attachment.requireCount(ids));
    expect(e).toBeInstanceOf(ConflictError);
    expect((e as Error).message).toBe("いまの状態ではできません: 添付できるのは 10 個までです");
  });
});

test("文に添付の一覧を足す。文が空なら一覧だけ、添付が無ければ文のまま", () => {
  const files = [file("a.png", "image/png"), file("b.txt")];
  const list = `添付ファイル:\n- a.png: ${fspathtest.path("/att/a.png")}\n- b.txt: ${fspathtest.path("/att/b.txt")}`;
  expect(attachment.withPaths("見て", files)).toBe(`見て\n\n${list}`);
  expect(attachment.withPaths("", files)).toBe(list);
  expect(attachment.withPaths("見て", [])).toBe("見て");
  expect(attachment.withNames("見て", files)).toBe("見て\n\n添付ファイル: a.png、b.txt");
  expect(attachment.withNames("", files)).toBe("添付ファイル: a.png、b.txt");
});
