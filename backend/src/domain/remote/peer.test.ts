import { expect, test } from "bun:test";
import * as remote from "./remote";

const fingerprint = remote.newFingerprint("ab".repeat(32));
const first = remote.newAddress("192.0.2.10");
const second = remote.newAddress("192.0.2.11");

test("コードを出して許した役を足しても、つなぎに行くアドレスは残る", () => {
  const joined = remote.withAddress(undefined, fingerprint, "前の名前", first);
  expect(joined).toEqual({ fingerprint, name: "前の名前", issued: false, address: first, acceptsSend: false });
  expect(remote.withIssued(joined, fingerprint, "新しい名前")).toEqual({
    fingerprint,
    name: "新しい名前",
    issued: true,
    address: first,
    acceptsSend: false,
  });
});

test("コードを入れた役を足しても、待ち受ける役は残り、アドレスは新しくする", () => {
  const issued = remote.withIssued(undefined, fingerprint, "前の名前");
  expect(issued).toEqual({ fingerprint, name: "前の名前", issued: true, address: undefined, acceptsSend: false });
  const both = remote.withAddress(issued, fingerprint, "新しい名前", first);
  expect(both).toEqual({ fingerprint, name: "新しい名前", issued: true, address: first, acceptsSend: false });
  expect(remote.withAddress(both, fingerprint, "新しい名前", second).address).toBe(second);
});

test.each([true, false])("アドレスだけを直しても、待ち受ける役と名前は変わらない(issued が %s)", (issued) => {
  const joined = remote.withAddress(undefined, fingerprint, "名前", first);
  const old = issued ? remote.withIssued(joined, fingerprint, "名前") : joined;
  expect(remote.changeAddress(old, second)).toEqual({
    fingerprint,
    name: "名前",
    issued,
    address: second,
    acceptsSend: false,
  });
});

test.each([true, false])("役を足してもアドレスを直しても、送信の許可(%s)は変わらない", (allow) => {
  const old = remote.allowSend(remote.withAddress(undefined, fingerprint, "名前", first), allow);
  expect(old).toEqual({ fingerprint, name: "名前", issued: false, address: first, acceptsSend: allow });
  const issued = remote.withIssued(old, fingerprint, "名前");
  expect(issued.acceptsSend).toBe(allow);
  expect(remote.withAddress(old, fingerprint, "名前", second).acceptsSend).toBe(allow);
  expect(remote.withAddress(issued, fingerprint, "名前", second).acceptsSend).toBe(allow);
  expect(remote.changeAddress(old, second).acceptsSend).toBe(allow);
});
