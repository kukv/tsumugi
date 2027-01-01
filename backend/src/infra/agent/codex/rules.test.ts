import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { mergeEnv } from "../../proc/proc";
import { cleanup, tempDir, timeout } from "../helpers.test";
import { rulesDenial, rulesDirs, splitCommands } from "./rules";

afterEach(cleanup);

describe("TestSplitCommands", () => {
  const rows: [command: string, want: string[][]][] = [
    ["git push", [["git", "push"]]],
    ["ls && git push; a | b & c\nd", [["ls"], ["git", "push"], ["a"], ["b"], ["c"], ["d"]]],
    [`git "push" 'a b' c\\ d ""`, [["git", "push", "a b", "c d", ""]]],
    [`echo "a; b" 'c && d'`, [["echo", "a; b", "c && d"]]],
    ["git \\\n push", [["git", "push"]]],
    [
      'echo "x $(git push) y" z',
      [
        ["git", "push"],
        ["echo", "x  y", "z"],
      ],
    ],
    [
      "echo `git push`",
      [
        ["git", "push"],
        ["echo", ""],
      ],
    ],
    [
      "(cd a && git push)",
      [
        ["cd", "a"],
        ["git", "push"],
      ],
    ],
    ["A=1 B= git push", [["git", "push"]]],
    ["if true; then git push; fi", [["true"], ["git", "push"], ["fi"]]],
    [
      "sudo -E git push",
      [
        ["sudo", "-E", "git", "push"],
        ["git", "push"],
      ],
    ],
    ["ls # git push\npwd", [["ls"], ["pwd"]]],
    ["a; a", [["a"]]],
    [
      "echo $(git push",
      [
        ["git", "push"],
        ["echo", ""],
      ],
    ],
    ["A=1", []],
    ["", []],
  ];
  test.each(rows)("%j", (command, want) => expect(splitCommands(command)).toEqual(want));
});

test("TestRulesDirs", () => {
  const env = { codex_home: path.join("/c"), PROGRAMDATA: path.join("/p") };
  expect(rulesDirs(env, true)).toEqual([path.join("/p", "OpenAI", "Codex", "rules"), path.join("/c", "rules")]);
  expect(rulesDirs(env, false)).toEqual([path.join("/etc", "codex", "rules"), path.join("/c", "rules")]);
});

describe("TestRulesDenial", () => {
  let restore = () => {};
  beforeEach(() => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    restore = () => warn.mockRestore();
  });
  afterEach(() => restore());

  const unread =
    "tsumugi: Codex の rules と照らせないため、コマンドを止めました。利用者に rules のファイルを確かめてもらってください。";
  const setup = (rules: string | undefined, name = "default.rules") => {
    const dir = tempDir();
    if (rules !== undefined) writeFileSync(path.join(dir, name), rules);
    // codex は起こせないので、起こしたときだけ失敗になる
    return { bin: path.join(dir, "none.exe"), dirs: [dir, path.join(dir, "missing")], cwd: dir, env: mergeEnv({}) };
  };

  test.each([
    ["ファイルが無い", undefined, "default.rules"],
    ["許可だけ", 'prefix_rule(pattern=["git"], decision="allow")', "default.rules"],
    ["拡張子が違う", 'prefix_rule(pattern=["git"], decision="forbidden")', "x.txt"],
  ])("%s なら codex を起こさずに通す", async (_, rules, name) => {
    expect(await rulesDenial(setup(rules, name), "git push")).toBeUndefined();
  });

  test("codex を起こせなければ断る", async () => {
    expect(await rulesDenial(setup('decision="forbidden"'), "git push")).toBe(unread);
  });

  // Windows では、ファイルを指したフォルダは無いものとして返る
  test.skipIf(process.platform === "win32")("rules のフォルダを読めなければ断る", async () => {
    const o = setup(undefined);
    const file = path.join(o.cwd, "file");
    writeFileSync(file, "");
    expect(await rulesDenial({ ...o, dirs: [file] }, "git push")).toBe(unread);
  });

  test("コマンドが多すぎれば断る", async () => {
    const many = Array.from({ length: 51 }, (_, i) => `echo ${i}`).join(";");
    expect(await rulesDenial(setup('decision="forbidden"'), many)).toBe(
      "tsumugi: 1 度に流すコマンドが多すぎて、Codex の rules と照らせません。分けて実行してください。",
    );
  });

  // 偽の codex。最後の語で答えを変える。bun は 1 つ目の引数をファイルとして動かすので、作業フォルダに execpolicy を置く
  const fake = (answer: string) => {
    const o = setup('decision="forbidden"');
    writeFileSync(path.join(o.cwd, "execpolicy"), answer);
    return { ...o, bin: process.execPath };
  };
  const match = (decision: string, justification?: string) =>
    `console.log(process.argv.at(-1) === "push" ? ${JSON.stringify(
      JSON.stringify({ matchedRules: [{ prefixRuleMatch: { decision, justification } }], decision }),
    )} : '{"matchedRules":[]}')`;

  test.each([
    [
      "forbidden",
      match("forbidden", "人がする"),
      "tsumugi: Codex の rules で禁止されているコマンドです。理由: 人がする",
    ],
    [
      "prompt",
      match("prompt"),
      "tsumugi: Codex の rules で確認が要るコマンドです。ここでは確認を出せないので、利用者に頼んでください。",
    ],
    ["allow", match("allow"), undefined],
    ["読めない答え", "console.log('{}')", unread],
    ["失敗", "process.exit(1)", unread],
  ])(
    "つないだコマンドの 1 つが %s",
    async (_, answer, want) => expect(await rulesDenial(fake(answer), "ls && git push")).toBe(want),
    timeout,
  );
});
