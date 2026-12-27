import { describe, expect, test } from "bun:test";
import type * as attachment from "../../domain/attachment/attachment";
import { readPicture } from "./image";

const bytes = (...parts: (string | number[])[]): Uint8Array =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));

const png = bytes([0x89], "PNG\r\n\x1a\n", [0, 0, 0, 13], "IHDR", [0, 0, 1, 44, 0, 0, 0, 200]);
const jpegHead = [0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc4, 0, 3, 9];

describe("readPicture", () => {
  const cases: [string, Uint8Array, attachment.Media, number, number][] = [
    ["PNG", png, "image/png", 300, 200],
    ["GIF", bytes("GIF89a", [44, 1, 200, 0]), "image/gif", 300, 200],
    [
      "JPEG(ほかの区切りと詰めものを飛ばす)",
      bytes(jpegHead, [0xff, 0xff, 0xc2, 0, 17, 8, 0, 200, 1, 44]),
      "image/jpeg",
      300,
      200,
    ],
    [
      "WebP(VP8)",
      bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 ", [0, 0, 0, 0, 0, 0, 0, 0x9d, 1, 0x2a, 44, 1, 200, 0]),
      "image/webp",
      300,
      200,
    ],
    [
      "WebP(VP8L)",
      // 幅 - 1 = 299、高さ - 1 = 199 を 14 ビットずつ
      bytes("RIFF", [0, 0, 0, 0], "WEBPVP8L", [0, 0, 0, 0, 0x2f, 0x2b, 0xc1, 0x31, 0x00]),
      "image/webp",
      300,
      200,
    ],
    [
      "WebP(VP8X)",
      bytes("RIFF", [0, 0, 0, 0], "WEBPVP8X", [10, 0, 0, 0, 0, 0, 0, 0, 43, 1, 0, 199, 0, 0]),
      "image/webp",
      300,
      200,
    ],
  ];
  test.each(cases)("%s", (_, b, media, width, height) => {
    expect(readPicture(b)).toEqual({ ok: true, value: { media, width, height } });
  });

  test("画像でないもの、途中で切れたもの、大きさが 0 のものは ok が false", () => {
    for (const b of [
      bytes(),
      bytes("hello"),
      bytes("<svg/>"),
      png.slice(0, 20),
      bytes(jpegHead),
      bytes("GIF89a", [0, 0, 0, 0]),
    ]) {
      expect(readPicture(b)).toEqual({ ok: false });
    }
  });
});
