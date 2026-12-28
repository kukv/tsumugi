// つなぐ相手の Tailscale の名前。
import { ValidationError } from "../errors";
import { toLower, trimSpace } from "../strings";

const label = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const fullName = new RegExp(`^${label}\\.${label}\\.ts\\.net$`);
const shortName = new RegExp(`^${label}$`);

// HostName は利用者が入れた名前。full は証明書の効く長い名前(<PC>.<tailnet>.ts.net)、short は PC の名前だけ。
export type HostName = { readonly kind: "full" | "short"; readonly name: string };

// parseHostName は名前を読む。tailnet の外につながないよう、URL やポートの付いたものも、ほかのドメインも受けない。
export function parseHostName(raw: string): HostName {
  const name = toLower(trimSpace(raw)).replace(/\.$/, "");
  if (fullName.test(name)) return { kind: "full", name };
  if (shortName.test(name)) return { kind: "short", name };
  throw new ValidationError("PC の名前は、Tailscale の名前(例: win-desktop.xxxx.ts.net)で入れてください");
}
