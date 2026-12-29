// Linux のサンドボックスは、書かせないファイルのうち無いものに、中身の無い身代わりを置く。git にはそれが未追跡のファイルに見え、
// git add -A が「普通のファイルでない」と失敗する。そこで、利用者の無視の一覧に身代わりの名前を足したものを、中の git に使わせる。
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { expandHome, type Settings } from "./hostplace";

// 身代わりが置かれる名前(claude 2.1.358 の Linux で確かめたもの。scripts/git-relay.ts が見る)。
export const standIns: readonly string[] = [
  ".bash_profile",
  ".bashrc",
  ".claude/agents",
  ".claude/commands",
  ".claude/hooks",
  ".claude/launch.json",
  ".claude/loop.md",
  ".claude/output-styles",
  ".claude/routines",
  ".claude/scheduled_tasks.json",
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".claude/skills",
  ".claude/workflows",
  ".gitconfig",
  ".gitmodules",
  ".idea",
  ".mcp.json",
  ".profile",
  ".ripgreprc",
  ".vscode",
  ".zprofile",
  ".zshrc",
];

// excludesText は、利用者の無視の一覧の写しの後ろに、身代わりの名前を足した一覧の中身。
// core.excludesFile は 1 つしか効かないので、利用者のものを写して残す。
export async function excludesText(settings: Settings): Promise<string> {
  const xdg = process.env["XDG_CONFIG_HOME"] ?? "";
  const file = expandHome(
    settings.get("core.excludesfile") ?? path.join(xdg === "" ? "~/.config" : xdg, "git", "ignore"),
  );
  let user = "";
  try {
    user = await readFile(file, "utf8");
  } catch {
    // 無ければ git も何も無視しない
  }
  if (user !== "" && !user.endsWith("\n")) user += "\n";
  return `${user}${standIns.map((n) => `/${n}\n`).join("")}`;
}

// replaceFile は file の中身を text にする。同じなら触らない。動いている git や sh が途中の中身を読まないよう、別の名前で書いてから置き換える。
export async function replaceFile(file: string, text: string, mode: number): Promise<void> {
  if ((await readFile(file, "utf8").catch(() => undefined)) === text) return;
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}`;
  try {
    await writeFile(tmp, text, { mode });
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}
