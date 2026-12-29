import { describe, expect, test } from "bun:test";
import { ValidationError } from "../errors";
import * as remote from "./remote";

const fingerprint = remote.newFingerprint("00ff".repeat(16));
const code = remote.newCode(fingerprint, new Uint8Array([251, 255, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]));
const text = remote.formatCode(code);

const invalid = "入力が正しくありません: 接続コードが正しくありません";

function thrown(f: () => unknown): unknown {
  try {
    f();
  } catch (e) {
    return e;
  }
  return undefined;
}

test("指紋は小文字の 16 進 64 文字だけ", () => {
  for (const raw of ["", "0".repeat(63), "0".repeat(65), "A".repeat(64), "g".repeat(64)]) {
    const e = thrown(() => remote.newFingerprint(raw));
    expect(e).toBeInstanceOf(ValidationError);
    expect((e as Error).message).toBe("入力が正しくありません: 指紋の形が正しくありません");
  }
});

test("合言葉の乱数は 16 バイトだけ", () => {
  for (const n of [0, 15, 17]) {
    expect(() => remote.newCode(fingerprint, new Uint8Array(n))).toThrow(
      "入力が正しくありません: 接続コードの乱数は 16 バイトにしてください",
    );
  }
});

describe("接続コード", () => {
  test("書き出した形から元に戻る", () => {
    expect(text).toMatch(/^tsumugi-1-[A-Za-z0-9_-]{64}$/);
    expect(code.secret).toHaveLength(22);
    expect(remote.parseCode(text)).toEqual(code);
  });

  test("貼り付けたときの空白と改行を除く", () => {
    const pasted = ` ${text.slice(0, 20)}\r\n${text.slice(20, 40)} \t\u3000${text.slice(40)}\n`;
    expect(remote.parseCode(pasted)).toEqual(code);
  });

  test("形の違うコードを断り、文に中身を含めない", () => {
    for (const raw of ["", "abc", text.slice(0, -1), `${text}A`, `${text.slice(0, -1)}+`, `x${text}`]) {
      const e = thrown(() => remote.parseCode(raw));
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as Error).message).toBe(invalid);
      expect((e as Error).cause).toBeUndefined();
    }
  });

  test("知らない形の番号は、この PC の更新を求める", () => {
    expect(() => remote.parseCode("tsumugi-2-xxxx")).toThrow(
      "入力が正しくありません: この tsumugi では読めない形の接続コードです。この PC の tsumugi を更新してください",
    );
  });
});

test("出したコードは、合う合言葉を期限の手前まで受け付ける", () => {
  const expiresAt = new Date(Date.UTC(2026, 0, 1, 0, 10));
  const offer = new remote.Offer({ code, expiresAt });
  const before = new Date(expiresAt.getTime() - 1);
  const flip = (s: string, i: number) => s.slice(0, i) + (s[i] === "A" ? "B" : "A") + s.slice(i + 1);

  expect(offer.code).toEqual(code);
  expect(offer.accepts(code.secret, before)).toBe(true);
  expect(offer.accepts(code.secret, expiresAt)).toBe(false);
  expect(offer.expired(before)).toBe(false);
  expect(offer.expired(expiresAt)).toBe(true);
  for (const wrong of [flip(code.secret, 0), flip(code.secret, 21), "", code.secret.slice(0, -1), `${code.secret}A`]) {
    expect(offer.accepts(wrong, before)).toBe(false);
  }
});
