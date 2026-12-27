// 次の版のタグを origin/main の先頭に打って push する(mise run release)。push すると release.yml が流れる。
// 版は yyyy.MM.dd.NNN(日本時間の日付と、日ごとに 001 から始める 3 桁の連番)。
import { execFileSync } from "node:child_process";

const maxSerial = 999;

// nextVersion は、今あるタグ(v2026.12.27.001 の形)から次の版を決める。形の違うタグは数えない。
export function nextVersion(tags: readonly string[], now: Date): string {
  // sv-SE の日付は yyyy-MM-dd になる
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(now).replaceAll("-", ".");
  const prefix = `v${date}.`;
  const serials = tags
    .filter((tag) => tag.startsWith(prefix))
    .map((tag) => tag.slice(prefix.length))
    .filter((serial) => /^\d{3}$/.test(serial))
    .map(Number);
  const next = Math.max(0, ...serials) + 1;
  if (next > maxSerial) {
    throw new Error(`${date} の連番を使い切りました(${maxSerial} まで)`);
  }
  return `${date}.${String(next).padStart(3, "0")}`;
}

// release は dir のリポで次の版のタグを打って push する。confirm で断られたら、何もせずに false を返す。
export function release(dir: string, now: Date, confirm: (message: string) => boolean): boolean {
  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();

  // 手元のタグは古いことがあるので、origin のタグだけを見る
  const tags = git("ls-remote", "--tags", "--refs", "origin")
    .split("\n")
    .map((line) => line.replace(/^.*refs\/tags\//, ""));
  const tag = `v${nextVersion(tags, now)}`;

  git("fetch", "--quiet", "origin", "main");
  const commit = git("rev-parse", "FETCH_HEAD");
  const summary = git("log", "-1", "--format=%h %s", commit);
  if (!confirm(`${tag} を ${summary} に打って push します。リリースが始まります。よいですか?`)) {
    return false;
  }

  // 署名は利用者の tag.gpgsign に任せる(リポジトリの ruleset が署名を求める)
  // origin に無いことは確かめたので、止めた流しが手元に残したタグは上書きしてよい
  git("tag", "-f", "-a", tag, "-m", tag, commit);
  try {
    git("push", "origin", `refs/tags/${tag}`);
  } catch (e) {
    // 流し直したときに、同じ番号で打てるようにする
    git("tag", "-d", tag);
    throw e;
  }
  return true;
}

if (import.meta.main && !release(process.cwd(), new Date(), confirm)) {
  console.log("やめました");
}
