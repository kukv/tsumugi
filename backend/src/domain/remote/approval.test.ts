import { describe, expect, test } from "bun:test";
import * as remote from "./remote";

const fingerprint = (head: string) => remote.newFingerprint(head.padEnd(64, "0"));

test("確認番号は、指紋の先頭 20 桁を 4 桁ずつ区切る", () => {
  expect(remote.confirmationNumber(fingerprint("a1b2c3d4e5f6a7b8c9d0ffff"))).toBe("a1b2 c3d4 e5f6 a7b8 c9d0");
});

describe("Request", () => {
  const request = new remote.Request({
    id: "1",
    name: "pc",
    fingerprint: fingerprint("ab"),
    receivedAt: new Date(0),
  });

  test("90 秒ちょうどは、切れている", () => {
    expect(request.expired(new Date(89_999))).toBe(false);
    expect(request.expired(new Date(90_000))).toBe(true);
  });

  test("確認番号は、入れた側の指紋から作る", () => {
    expect(request.number).toBe("ab00 0000 0000 0000 0000");
  });
});

describe("replaces", () => {
  const small = fingerprint("1");
  const large = fingerprint("2");

  // 引数は、今の接続と新しい接続の、それぞれコードを出した側
  test("指紋の小さい PC が出した接続を残し、同じ向きなら新しいほうを残す", () => {
    expect(remote.replaces(large, small, 0)).toBe(true);
    expect(remote.replaces(small, large, 0)).toBe(false);
    expect(remote.replaces(small, small, 0)).toBe(true);
    expect(remote.replaces(large, large, 0)).toBe(true);
  });

  test("今の接続がつながってから 30 秒を超えていれば、向きに関わらず新しいほうに替える", () => {
    expect(remote.replaces(small, large, 30_000)).toBe(false);
    expect(remote.replaces(small, large, 30_001)).toBe(true);
  });
});
