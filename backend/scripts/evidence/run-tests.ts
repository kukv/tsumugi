// changed-tests の job の入口。変わったテストを PR のコードで 3 回、修正前のコードで 1 回流す。
// 種類はラベルで決まり、あとから変わるので、修正前の回は種類を見ずにいつも流す。その回が失敗しても、この job は成功で終わる。
// 生の結果を残すだけで、合否は evidence.ts が決める。checkout を書き換えるので、手元のリポでは流さない。
// 使い方(リポの先頭で): bun run-tests.ts <facts.json> <結果のディレクトリ>
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { changedFiles, git } from "./git";
import type { Facts } from "./judge";
import { isTestSide } from "./paths";

const [factsPath = "", outDir = ""] = process.argv.slice(2);
// 同じ run の plan の job が書いたもの
const facts = JSON.parse(readFileSync(factsPath, "utf8")) as Facts;
const out = path.resolve(outDir);
mkdirSync(out, { recursive: true });

// 途中で止められたときは終了コードが無いので、-1 にする
const bun = (cwd: string, timeout: number | undefined, ...args: string[]): number =>
  spawnSync(process.execPath, args, { cwd, stdio: "inherit", timeout }).status ?? -1;

const runTests = (name: string, timeout?: number): void => {
  const inPackage = (dir: string): string[] =>
    facts.files.filter((file) => file.startsWith(`${dir}/`)).map((file) => `./${file.slice(dir.length + 1)}`);
  const backend = inPackage("backend");
  const frontend = inPackage("frontend").map((file) => file.slice(2));
  const exits: Record<string, number> = {};
  if (backend.length > 0) {
    exits["backend"] = bun(
      "backend",
      timeout,
      "test",
      "--reporter=junit",
      `--reporter-outfile=${path.join(out, `${name}.xml`)}`,
      ...backend,
    );
  }
  if (frontend.length > 0) {
    exits["frontend"] = bun(
      "frontend",
      timeout,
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

// 新しいテストは、修正前のコードでは終わらないことがある。job の時間切れに当たる前に止める
const beforeTimeout = 5 * 60_000;
try {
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
    bun(".", beforeTimeout, "install", "--frozen-lockfile");
  }
  runTests("before", beforeTimeout);
} catch (error) {
  // 結果が無ければ、証拠が無いことになる
  console.log(`修正前の回を流せなかった: ${String(error)}`);
}
