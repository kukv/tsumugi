// つなぐ相手のアドレス。
import { ValidationError } from "../errors";
import { trimSpace } from "../strings";

// IPv4 のアドレスか PC の名前。
export type Address = string & { readonly __brand: "remote.Address" };

// ポートは固定、待ち受けは IPv4 なので、URL、ポートつき、IPv6 は断る。
export function newAddress(text: string): Address {
  const s = trimSpace(text);
  if (!/^[A-Za-z0-9._-]+$/.test(s)) {
    throw new ValidationError(
      "アドレスには、相手の PC の画面に出ている IP アドレス(例: 192.168.1.10)を入れてください。PC の名前で使えるのは、英数字、ハイフン、ピリオド、下線だけです",
    );
  }
  return s as Address;
}
