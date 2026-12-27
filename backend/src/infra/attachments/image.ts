// 画像の種類と縦横のピクセル数を、中身の先頭から読む。
import * as attachment from "../../domain/attachment/attachment";
import type { Maybe } from "../../domain/maybe";

// readPicture は PNG・JPEG・GIF・WebP の種類と大きさを返す。ほかの種類か、大きさまで読めなければ ok が false。
// 名前の拡張子は見ない(中身と食い違う種類で渡すと、API が断る)。
export function readPicture(b: Uint8Array): Maybe<attachment.Picture> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  try {
    if (ascii(b, 1, 3) === "PNG" && b[0] === 0x89 && ascii(b, 12, 4) === "IHDR") {
      return found(attachment.mediaPNG, v.getUint32(16), v.getUint32(20));
    }
    if (ascii(b, 0, 4) === "GIF8") {
      return found(attachment.mediaGIF, v.getUint16(6, true), v.getUint16(8, true));
    }
    if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return webp(b, v);
    if (b[0] === 0xff && b[1] === 0xd8) return jpeg(b, v);
  } catch (e) {
    // 途中で切れた画像(DataView が範囲の外を読むと RangeError)
    if (!(e instanceof RangeError)) throw e;
  }
  return { ok: false };
}

function found(media: attachment.Media, width: number, height: number): Maybe<attachment.Picture> {
  if (width === 0 || height === 0) return { ok: false };
  return { ok: true, value: { media, width, height } };
}

function ascii(b: Uint8Array, at: number, n: number): string {
  return String.fromCharCode(...b.subarray(at, at + n));
}

// webp は 3 つの形式(VP8・VP8L・VP8X)の、最初のチャンクから大きさを読む。
function webp(b: Uint8Array, v: DataView): Maybe<attachment.Picture> {
  switch (ascii(b, 12, 4)) {
    case "VP8 ":
      return found(attachment.mediaWebP, v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff);
    case "VP8L": {
      const bits = v.getUint32(21, true);
      return found(attachment.mediaWebP, (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    case "VP8X": {
      const uint24 = (at: number) => v.getUint16(at, true) | (v.getUint8(at + 2) << 16);
      return found(attachment.mediaWebP, uint24(24) + 1, uint24(27) + 1);
    }
  }
  return { ok: false };
}

// jpeg は区切り(marker)を順にたどり、大きさを持つ SOF を探す。
function jpeg(b: Uint8Array, v: DataView): Maybe<attachment.Picture> {
  let at = 2;
  while (at < b.length) {
    if (v.getUint8(at) !== 0xff) return { ok: false };
    const marker = v.getUint8(at + 1);
    if (marker === 0xff) {
      // 詰めもの
      at++;
      continue;
    }
    // SOF0〜SOF15。C4(ハフマン表)・C8(予約)・CC(算術符号の条件)は SOF ではない
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return found(attachment.mediaJPEG, v.getUint16(at + 7), v.getUint16(at + 5));
    }
    at += 2 + v.getUint16(at + 2);
  }
  return { ok: false };
}
