// origin の置き場所と、PR の有無(Go の internal/domain/outcome/remote.go に当たる)。
import { quote, ValidationError } from "../errors";
import { isSpace } from "../isspace";

let create: (host: string, owner: string, name: string, github: boolean) => Remote;

// リポジトリの origin の置き場所と、それが GitHub のリポジトリか。
export class Remote {
  private readonly host: string;
  private readonly owner: string;
  private readonly name: string;
  private readonly github: boolean;

  private constructor(host: string, owner: string, name: string, github: boolean) {
    this.host = host;
    this.owner = owner;
    this.name = name;
    this.github = github;
  }

  static {
    create = (host, owner, name, github) => new Remote(host, owner, name, github);
  }

  // gh で PR を扱えるリポジトリかを返す。
  isGitHub(): boolean {
    return this.github;
  }

  // gh の -R に渡す host/owner/name。
  slug(): string {
    return `${this.host}/${this.owner}/${this.name}`;
  }
}

export function newRemote(host: string, owner: string, name: string, github: boolean): Remote {
  return create(host, owner, name, github);
}

// origin の URL(https://host/owner/name(.git)、git@host:owner/name(.git)、
// ssh://git@host/owner/name(.git))から host と owner、name を取る。
// GitLab のサブグループは owner に入れる(group/sub)。形が分からなければ ValidationError。
export function parseOriginURL(origin: string): { host: string; owner: string; name: string } {
  const raw = trimSpace(origin);
  let host = "";
  let path = "";
  if (raw.includes("://")) {
    const u = parseURL(raw);
    if (!u.ok) throw new ValidationError(`origin の URL を読めません: ${quote(raw)}`);
    ({ host, path } = u);
  } else {
    // scp 風の [user@]host:path
    const colon = raw.indexOf(":");
    const h = raw.slice(0, colon);
    if (colon >= 0 && !h.includes("/")) {
      host = h.slice(h.lastIndexOf("@") + 1);
      path = raw.slice(colon + 1);
    }
  }
  const parts = path.replace(/^\/+|\/+$/g, "").split("/");
  const last = parts.length - 1;
  const name = (parts[last] ?? "").replace(/\.git$/, "");
  if (host === "" || last < 1 || name === "" || path.includes("//")) {
    throw new ValidationError(`origin の URL の形が分かりません: ${quote(raw)}`);
  }
  return { host, owner: parts.slice(0, last).join("/"), name };
}

// Go の strings.TrimSpace。空白はどれも UTF-16 の 1 単位なので、単位ごとに見てよい。
function trimSpace(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && isSpace(s.charAt(start))) start++;
  while (end > start && isSpace(s.charAt(end - 1))) end--;
  return s.slice(start, end);
}

// ここから下は、Go の net/url.Parse のうち host と path を決める部分を移したもの。
// JS の URL はホストを小文字にし、".." を畳むなど結果が Go と違うので使わない。

type Location = { readonly ok: true; readonly host: string; readonly path: string } | { readonly ok: false };

const badEscape = /%(?![0-9a-fA-F]{2})/;

// %XX を戻す。バイトの並びは UTF-8 として読む。% の形は呼ぶ前に確かめておく。
function unescape(s: string): string {
  return s.replace(/(?:%[0-9a-fA-F]{2})+/g, (run) =>
    new TextDecoder().decode(Uint8Array.from(run.slice(1).split("%"), (h) => Number.parseInt(h, 16))),
  );
}

// ホストに書ける文字。ASCII の %XX は書けない("%25" を除く)。
function validHost(s: string): boolean {
  return /^(?:[A-Za-z0-9!$&'()*+,;=:[\]<>"_.~-]|%25|%[89a-fA-F][0-9a-fA-F]|[^\x00-\x7f])*$/.test(s);
}

// authority([userinfo@]host[:port])から、ポートと [] を除いたホスト名を取る。
function parseAuthority(scheme: string, authority: string): { ok: true; value: string } | { ok: false } {
  const at = authority.lastIndexOf("@");
  if (at >= 0) {
    const userinfo = authority.slice(0, at);
    if (!/^[A-Za-z0-9\-._:~!$&'()*+,;=%@]*$/.test(userinfo) || badEscape.test(userinfo)) return { ok: false };
  }
  const hostport = authority.slice(at + 1);
  const port = /^(?::[0-9]*)?$/;
  const bracket = hostport.lastIndexOf("[");
  if (bracket > 0) return { ok: false };
  if (bracket === 0) {
    const close = hostport.lastIndexOf("]");
    if (close < 0 || !port.test(hostport.slice(close + 1))) return { ok: false };
    const literal = hostport.slice(1, close);
    const zone = literal.indexOf("%25");
    const address = zone < 0 ? literal : literal.slice(0, zone);
    // [] に書けるのは IPv6 のアドレスだけ
    if (!address.includes(":") || !URL.canParse(`http://[${address}]`)) return { ok: false };
    if (badEscape.test(literal) || (zone >= 0 && literal.length === zone + 3)) return { ok: false };
    return { ok: true, value: unescape(literal) };
  }
  let colon = hostport.indexOf(":");
  // http と https はコロンを 1 つだけ認める。ほかは最後のコロンの後ろをポートとみなす
  if (scheme !== "http" && scheme !== "https") colon = hostport.lastIndexOf(":");
  if (colon >= 0 && !port.test(hostport.slice(colon))) return { ok: false };
  if (!validHost(hostport)) return { ok: false };
  return { ok: true, value: unescape(hostport).replace(/:[0-9]*$/, "") };
}

function parseURL(raw: string): Location {
  const hash = raw.indexOf("#");
  const u = hash < 0 ? raw : raw.slice(0, hash);
  if (hash >= 0 && badEscape.test(raw.slice(hash + 1))) return { ok: false };
  if (/[\x00-\x1f\x7f]/.test(u)) return { ok: false };
  if (u.startsWith(":")) return { ok: false };
  const prefix = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(u);
  const scheme = (prefix?.[1] ?? "").toLowerCase();
  let rest = u.slice(prefix?.[0].length ?? 0);
  const query = rest.indexOf("?");
  if (query >= 0) rest = rest.slice(0, query);
  if (!rest.startsWith("/")) {
    // スキームの後が "/" で始まらないものは、host も path も持たない
    if (scheme !== "") return { ok: true, host: "", path: "" };
    if ((rest.split("/")[0] ?? "").includes(":")) return { ok: false };
  }
  let host = "";
  if ((scheme !== "" || !rest.startsWith("///")) && rest.startsWith("//")) {
    const slash = rest.indexOf("/", 2);
    const authority = rest.slice(2, slash < 0 ? rest.length : slash);
    rest = slash < 0 ? "" : rest.slice(slash);
    const parsed = parseAuthority(scheme, authority);
    if (!parsed.ok) return { ok: false };
    host = parsed.value;
  }
  if (badEscape.test(rest)) return { ok: false };
  return { ok: true, host, path: unescape(rest) };
}

// エージェントのブランチの PR の有無。GitHub のリポジトリでなければ not_hosted。
export type Presence = "absent" | "present" | "not_hosted";

export const presenceAbsent: Presence = "absent";
export const presencePresent: Presence = "present";
export const presenceNotHosted: Presence = "not_hosted";

export function isAbsent(p: Presence): boolean {
  return p === presenceAbsent;
}
export function isPresent(p: Presence): boolean {
  return p === presencePresent;
}
export function isNotHosted(p: Presence): boolean {
  return p === presenceNotHosted;
}
