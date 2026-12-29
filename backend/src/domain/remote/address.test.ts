import { expect, test } from "bun:test";
import { ValidationError } from "../errors";
import * as remote from "./remote";

test("IP アドレスと PC の名前を、前後の空白を除いて受け付ける", () => {
  expect<string>(remote.newAddress(" 192.168.1.10 ")).toBe("192.168.1.10");
  expect<string>(remote.newAddress("my-pc.local")).toBe("my-pc.local");
});

test("URL、ポートつき、IPv6、空白を含む入力を断る", () => {
  for (const raw of ["", "http://x", "a b", "1.2.3.4:80", "::1"]) {
    expect(() => remote.newAddress(raw)).toThrow(ValidationError);
    expect(() => remote.newAddress(raw)).toThrow(
      "入力が正しくありません: アドレスには、IP アドレスか PC の名前だけを入れてください",
    );
  }
});
