import { expect, test } from "bun:test";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { createIdentity, fingerprint } from "./certificate";

test("作った証明書は、自分の鍵で署名した CN が tsumugi の証明書で、毎回違う", () => {
  const a = createIdentity();
  const b = createIdentity();
  const x = new X509Certificate(a.cert);

  expect(x.verify(x.publicKey)).toBe(true);
  expect(x.checkPrivateKey(createPrivateKey(a.key))).toBe(true);
  expect(x.subject).toBe("CN=tsumugi");
  expect(new Date(x.validFrom).toISOString()).toBe("2020-01-01T00:00:00.000Z");
  expect(new Date(x.validTo).toISOString()).toBe("9999-12-31T23:59:59.000Z");
  expect<string>(fingerprint(a)).toBe(x.fingerprint256.replaceAll(":", "").toLowerCase());
  expect(fingerprint(a)).not.toBe(fingerprint(b));
});
