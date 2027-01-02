// plan の job の入口。PR の本文と変わったファイルを見て、判定と、次の job で流すテストを決める。PR のコードは動かさない。
// 使い方(リポの先頭で): bun plan.ts <書き出す plan.json>
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { changedFiles, git } from "./git";
import { makePlan } from "./judge";

const event = z.object({
  pull_request: z.object({
    body: z.string().nullable(),
    user: z.object({ login: z.string(), type: z.string() }),
    head: z.object({ repo: z.object({ full_name: z.string() }).nullable() }),
    base: z.object({ repo: z.object({ full_name: z.string() }) }),
  }),
});

const show = (commit: string, path: string): string | undefined => {
  try {
    return execFileSync("git", ["show", `${commit}:${path}`], {
      encoding: "utf8",
      maxBuffer: 1 << 28,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
};

const [out = "plan.json"] = process.argv.slice(2);
// GitHub が作る merge コミットの 1 つ目の親が base。違うものを読んでいたら、ここで落とす
git("rev-parse", "--verify", "--quiet", "HEAD^2");
const { pull_request: pr } = event.parse(JSON.parse(readFileSync(process.env["GITHUB_EVENT_PATH"] ?? "", "utf8")));
const plan = makePlan(
  {
    body: pr.body ?? "",
    author: pr.user.login,
    authorType: pr.user.type,
    fromFork: pr.head.repo?.full_name !== pr.base.repo.full_name,
  },
  changedFiles(),
  { base: (path) => show("HEAD~1", path), head: (path) => show("HEAD", path) },
);
writeFileSync(out, JSON.stringify(plan, null, 2));
appendFileSync(process.env["GITHUB_OUTPUT"] ?? "/dev/null", `tests=${plan.files.length > 0}\n`);
