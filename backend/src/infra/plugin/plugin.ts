// 同梱の Claude Code プラグイン(スキルだけ)を置き場所にコピーする(Go の internal/infra/plugin に当たる)。
// Go が同梱していたフックの hooks/hooks.json と MCP の .mcp.json は無くなった(フックと道具はアプリの中で動く)。
// 中身は Bun の text の import でビルドに入れる。名前は置き場所の中の相対パス(区切りは /)。
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type * as fspath from "../../domain/fspath/fspath";
import { message } from "../proc/proc";
import pluginJSON from "./files/.claude-plugin/plugin.json" with { type: "text" };
import agentRules from "./files/skills/agent-rules/SKILL.md" with { type: "text" };
import orchestrator from "./files/skills/orchestrator/SKILL.md" with { type: "text" };

const filePerm = 0o600;
const dirPerm = 0o750;

// 同梱のファイル。files/ の中身と同じ(Go の internal/infra/plugin/files/ からフックと MCP の JSON を除いたもの)。
const bundled: Readonly<Record<string, string>> = {
  // JSON として読ませず、書いてあるとおりの文字列で持つ
  ".claude-plugin/plugin.json": pluginJSON as unknown as string,
  "skills/agent-rules/SKILL.md": agentRules,
  "skills/orchestrator/SKILL.md": orchestrator,
};

// install は同梱のプラグインを dst に置く(Go の Install)。
// manifest は前回このアプリが書いた各ファイルの sha256 で、利用者が書き換えたファイルを上書きしないために使う。
export function install(dst: fspath.Abs, manifest: fspath.Abs): void {
  installFiles(bundled, dst, manifest);
}

// installFiles は files を dst に置く(Go の install。テストから中身を差し替えて呼ぶ)。
// manifest に記録があって files に無いもの(同梱をやめたファイル。Go 版の .mcp.json と hooks/hooks.json)は、
// 前回書いた中身のままなら消して記録も外す。利用者が書き換えていれば、ファイルも記録も残す。
export function installFiles(files: Readonly<Record<string, string>>, dst: fspath.Abs, manifest: fspath.Abs): void {
  const prev = readManifest(manifest);
  const next: Record<string, string> = { ...prev };
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text, "utf8");
    const target = path.join(dst.toString(), ...name.split("/"));
    const { write, record } = decide(target, body, prev[name] ?? "");
    if (write) writeAtomic(target, body);
    // 利用者が書き換えたファイルは前回の記録を残す
    if (record) next[name] = sum(body);
  }
  for (const [name, recorded] of Object.entries(prev)) {
    if (Object.hasOwn(files, name)) continue;
    // manifest は書き換えられうるので、置き場所の外を指す名前では何も消さない(記録もそのまま残す)
    if (!isInside(dst, name)) continue;
    const target = path.join(dst.toString(), ...name.split("/"));
    const cur = readIfExists(target);
    if (cur === undefined) {
      delete next[name];
    } else if (sum(cur) === recorded) {
      unlinkSync(target);
      delete next[name];
    }
  }
  writeManifest(manifest, next);
}

// isInside は name が dst の中のファイルを指す相対パスか(絶対パス・ドライブ・".." の段・空の段を拒む)。
function isInside(dst: fspath.Abs, name: string): boolean {
  if (name === "" || path.isAbsolute(name) || path.win32.isAbsolute(name) || /^[A-Za-z]:/.test(name)) return false;
  const parts = name.split(/[\\/]/);
  if (parts.some((p) => p === "" || p === "." || p === "..")) return false;
  const root = path.resolve(dst.toString());
  const target = path.resolve(root, ...parts);
  return target.startsWith(root + path.sep);
}

// decide は target に新しい中身を書くか(write)、manifest に新しい中身の sha256 を記録するか(record)を返す。
// 無ければ書く。すでに同じ中身なら書かずに記録する。前回書いた中身のままなら上書きする。それ以外は利用者の編集とみなして残す。
function decide(target: string, body: Buffer, recorded: string): { write: boolean; record: boolean } {
  const cur = readIfExists(target);
  if (cur === undefined) return { write: true, record: true };
  const got = sum(cur);
  if (got === sum(body)) return { write: false, record: true };
  if (recorded !== "" && got === recorded) return { write: true, record: true };
  return { write: false, record: false };
}

// readIfExists は p の中身を返す。無ければ undefined(ほかの読めない理由は投げる)。
function readIfExists(p: string): Buffer | undefined {
  try {
    return readFileSync(p);
  } catch (e) {
    if (isNotExist(e)) return undefined;
    throw new Error(`プラグインのファイルを読めません: ${message(e)}`, { cause: e });
  }
}

function sum(b: Buffer): string {
  return createHash("sha256").update(b).digest("hex");
}

function readManifest(manifest: fspath.Abs): Record<string, string> {
  let raw: string;
  try {
    raw = readFileSync(manifest.toString(), "utf8");
  } catch (e) {
    if (isNotExist(e)) return {};
    throw new Error(`manifest を読めません: ${message(e)}`, { cause: e });
  }
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch (e) {
    throw new Error(`manifest が壊れています: ${message(e)}`, { cause: e });
  }
  if (typeof v !== "object" || v === null || Array.isArray(v) || !Object.values(v).every((s) => typeof s === "string")) {
    throw new Error("manifest が壊れています: 名前と sha256 の組ではありません");
  }
  return { ...(v as Record<string, string>) };
}

function writeManifest(manifest: fspath.Abs, m: Record<string, string>): void {
  writeAtomic(manifest.toString(), Buffer.from(JSON.stringify(m, null, 2), "utf8"));
}

// writeAtomic は一時ファイルに書いてから rename で置き換える。
function writeAtomic(target: string, body: Buffer): void {
  try {
    mkdirSync(path.dirname(target), { recursive: true, mode: dirPerm });
  } catch (e) {
    throw new Error(`ディレクトリを作れません: ${message(e)}`, { cause: e });
  }
  const tmp = `${target}.tmp`;
  try {
    writeFileSync(tmp, body, { mode: filePerm });
  } catch (e) {
    throw new Error(`${path.basename(target)} を書けません: ${message(e)}`, { cause: e });
  }
  try {
    renameSync(tmp, target);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw new Error(`${path.basename(target)} を置き換えられません: ${message(e)}`, { cause: e });
  }
}

function isNotExist(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === "ENOENT";
}
