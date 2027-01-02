// PR の merge コミットを checkout したリポで、変更を読む。依存を入れない run.ts も使うので、npm のパッケージを読まない。
import { execFileSync } from "node:child_process";
import type { Change } from "./judge";

export function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "inherit"],
  });
}

// changedFiles は base(1 つ目の親)との差。改名は、消したものと足したものに分ける。
export function changedFiles(dir: string): Change[] {
  const fields = git(dir, "diff", "--name-status", "--no-renames", "-z", "HEAD~1", "HEAD").split("\0");
  const changes: Change[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const status = fields[i];
    changes.push({ path: fields[i + 1] ?? "", status: status === "A" || status === "D" ? status : "M" });
  }
  return changes;
}
