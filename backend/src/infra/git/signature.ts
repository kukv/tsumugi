// コミットとタグの署名が、利用者の鍵で中身に正しく付いているかを確かめる。計算は ssh-keygen に任せる。
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ConflictError } from "../../domain/errors";
import * as proc from "../proc/proc";
import { withTimeout } from "../proc/proc";
import { expandHome, type Settings } from "./hostplace";

// 署名の有無と、利用者の鍵で正しく付いているか。
export type Signed = "good" | "none" | "foreign";

const checkTimeout = 10_000;
// 並べて流す ssh-keygen の数。
const parallel = 8;
const begin = "-----BEGIN SSH SIGNATURE-----\n";

// 署名の対象と、付いている署名(無ければ undefined)。どちらも latin1。
type Split = { readonly payload: string; readonly signature: string | undefined };

// splitCommit は、コミットを git と同じ形で、署名の対象と署名に分ける。対象からは、もう片方のハッシュの署名も除く。
export function splitCommit(body: string, sha256: boolean): Split {
  const own = sha256 ? "gpgsig-sha256 " : "gpgsig ";
  const end = body.indexOf("\n\n");
  const head = end < 0 ? body : body.slice(0, end);
  const keep: string[] = [];
  const sig: string[] = [];
  let into: string[] | undefined;
  for (const l of head.split("\n")) {
    if (l.startsWith(" ") && into !== undefined) {
      into.push(l.slice(1));
    } else if (l.startsWith("gpgsig ") || l.startsWith("gpgsig-sha256 ")) {
      into = l.startsWith(own) ? sig : [];
      into.push(l.slice(l.indexOf(" ") + 1));
    } else {
      into = undefined;
      keep.push(l);
    }
  }
  const payload = keep.join("\n") + (end < 0 ? "" : body.slice(end));
  return { payload, signature: sig.length === 0 ? undefined : `${sig.join("\n")}\n` };
}

// splitTag は、タグを署名の対象と、末尾に付いた署名に分ける。
export function splitTag(body: string): Split {
  const at = body.lastIndexOf(`\n${begin}`);
  if (at >= 0) return { payload: body.slice(0, at + 1), signature: body.slice(at + 1) };
  // ssh のほかの署名も、付いてはいる
  const other = body.lastIndexOf("\n-----BEGIN PGP ");
  return other < 0
    ? { payload: body, signature: undefined }
    : { payload: body.slice(0, other + 1), signature: body.slice(other + 1) };
}

// checkAll は items の署名を順に確かめる。dir は署名を書く、エージェントの触れない一時フォルダ。
export async function checkAll(
  items: readonly Split[],
  settings: Settings,
  dir: string,
  signal?: AbortSignal,
): Promise<Signed[]> {
  if (items.every((x) => x.signature === undefined)) return items.map(() => "none");
  const want = await fingerprint(settings);
  const out: Signed[] = [];
  let next = 0;
  const worker = async (n: number) => {
    const file = path.join(dir, `signature-${n}`);
    for (let i = next++; i < items.length; i = next++) {
      const item = items[i];
      if (item === undefined) return;
      out[i] = await check(item, want, file, signal);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, items.length) }, (_, n) => worker(n)));
  return out;
}

async function check(item: Split, want: string, file: string, signal?: AbortSignal): Promise<Signed> {
  if (item.signature === undefined) return "none";
  if (!item.signature.startsWith(begin)) return "foreign";
  await writeFile(file, item.signature, "latin1");
  const r = await proc.run("ssh-keygen", ["-Y", "check-novalidate", "-n", "git", "-s", file], {
    stdin: Buffer.from(item.payload, "latin1"),
    signal: withTimeout(signal, checkTimeout),
  });
  // Good "git" signature with ED25519 key SHA256:…
  const key = /^Good "git" signature with \S+ key (SHA256:[A-Za-z0-9+/]+)\n?$/.exec(r.stdout)?.[1];
  return r.code === 0 && key === want ? "good" : "foreign";
}

// literalKey は、user.signingkey に公開鍵そのものが書いてあればそれを返す。ファイルのパスなら undefined。
export function literalKey(key: string): string | undefined {
  if (key.startsWith("key::")) return key.slice("key::".length);
  return key.startsWith("ssh-") ? key : undefined;
}

// fingerprint は、利用者の署名の鍵の指紋(ssh-keygen と同じ形)。
async function fingerprint(settings: Settings): Promise<string> {
  const key = settings.get("user.signingkey") ?? "";
  const blob = publicBlob(literalKey(key) ?? (await publicKeyFile(expandHome(key))));
  if (blob === undefined) {
    throw new ConflictError("署名を確かめるための公開鍵（user.signingkey）を読めません");
  }
  const hash = new Bun.CryptoHasher("sha256").update(Buffer.from(blob, "base64")).digest("base64");
  return `SHA256:${hash.replace(/=+$/, "")}`;
}

// publicKeyFile は、公開鍵のファイルの中身。file が秘密鍵なら、隣の .pub を読む(秘密鍵は読まない)。
async function publicKeyFile(file: string): Promise<string> {
  for (const f of file.endsWith(".pub") ? [file] : [`${file}.pub`, file]) {
    try {
      const text = await readFile(f, "utf8");
      if (publicBlob(text) !== undefined) return text;
    } catch {
      // 次を見る
    }
  }
  return "";
}

// publicBlob は「種類 base64 コメント」の base64。その形でなければ undefined。
function publicBlob(text: string): string | undefined {
  return /^(?:ssh|ecdsa|sk)-\S+ ([A-Za-z0-9+/]+=*)(?:\s|$)/.exec(text)?.[1];
}
