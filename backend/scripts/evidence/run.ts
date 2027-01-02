// changed-tests の job の入口。変わったテストを PR のコードで 3 回流し、修正の PR なら、修正前のコードでも 1 回流す。
// 生の結果を残すだけで、合否は verdict.ts が決める。checkout を書き換えるので、手元のリポでは流さない。
// 使い方(リポの先頭で): bun run.ts <plan.json> <結果のディレクトリ>
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { changedFiles, git } from "./git";
import type { Plan } from "./judge";
import { isTestSide } from "./paths";

const [planPath = "", outDir = ""] = process.argv.slice(2);
// 同じ run の plan の job が書いたもの
const plan = JSON.parse(readFileSync(planPath, "utf8")) as Plan;
const out = path.resolve(outDir);
mkdirSync(out, { recursive: true });

// 途中で止められたときは終了コードが無いので、-1 にする
const bun = (cwd: string, ...args: string[]): number =>
  spawnSync(process.execPath, args, { cwd, stdio: "inherit" }).status ?? -1;

const runTests = (name: string): void => {
  const inPackage = (dir: string): string[] =>
    plan.files.filter((file) => file.startsWith(`${dir}/`)).map((file) => `./${file.slice(dir.length + 1)}`);
  const backend = inPackage("backend");
  const frontend = inPackage("frontend").map((file) => file.slice(2));
  const exits: Record<string, number> = {};
  if (backend.length > 0) {
    exits["backend"] = bun(
      "backend",
      "test",
      "--reporter=junit",
      `--reporter-outfile=${path.join(out, `${name}.xml`)}`,
      ...backend,
    );
  }
  if (frontend.length > 0) {
    exits["frontend"] = bun(
      "frontend",
      "x",
      "vitest",
      "run",
      "--reporter=json",
      `--outputFile=${path.join(out, `${name}.json`)}`,
      ...frontend,
    );
  }
  // 1 件ずつは通っていても、テストの外の失敗は終了コードにだけ出る
  writeFileSync(path.join(out, `${name}-exits.json`), JSON.stringify(exits));
  console.log(`終了コード: ${JSON.stringify(exits)}`);
};

for (const i of [1, 2, 3]) {
  console.log(`--- PR のコードで ${i} 回目`);
  runTests(`after-${i}`);
}

if (plan.proof !== "none") {
  console.log("--- テスト以外を修正前に戻して流す");
  const source = changedFiles(".").filter((change) => !isTestSide(change.path));
  for (const { path: file, status } of source) {
    if (status === "A") {
      rmSync(file, { force: true });
    } else {
      git(".", "checkout", "--quiet", "HEAD~1", "--", file);
    }
  }
  if (source.some(({ path: file }) => file === "bun.lock") && existsSync("bun.lock")) {
    bun(".", "install", "--frozen-lockfile");
  }
  runTests("before");
}
