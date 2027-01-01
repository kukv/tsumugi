import { describe, expect, test } from "bun:test";
import { ConflictError } from "../../domain/errors";
import { findGitBash } from "./gitbash";

describe("TestFindGitBash", () => {
  // 探し方は path.win32 の文字列の操作だけなので、どの OS でも流す
  const programFiles = String.raw`C:\Program Files\Git\bin\bash.exe`;
  const programX86 = String.raw`C:\Program Files (x86)\Git\bin\bash.exe`;
  const custom = String.raw`D:\tools\git\bin\bash.exe`;
  const fromPath = String.raw`D:\apps\git\bin\bash.exe`;
  const rows: [name: string, env: string, git: string, exists: string[], want: string][] = [
    ["環境変数", custom, String.raw`D:\apps\git\cmd\git.exe`, [custom, programFiles, fromPath], custom],
    [
      "環境変数が git-bash.exe なら使わない",
      String.raw`D:\tools\git\git-bash.exe`,
      "",
      [String.raw`D:\tools\git\git-bash.exe`, programFiles],
      programFiles,
    ],
    ["環境変数のファイルが無ければ使わない", custom, "", [programFiles], programFiles],
    ["既定の場所", "", String.raw`D:\apps\git\cmd\git.exe`, [programFiles, programX86, fromPath], programFiles],
    ["既定の 2 つ目", "", String.raw`D:\apps\git\cmd\git.exe`, [programX86, fromPath], programX86],
    ["PATH の git", "", String.raw`D:\apps\git\cmd\git.exe`, [fromPath], fromPath],
    ["PATH の git が mingw64 の下", "", String.raw`D:\apps\git\mingw64\bin\git.exe`, [fromPath], fromPath],
    [
      "node_modules の下の git は使わない",
      "",
      String.raw`D:\w\node_modules\git\cmd\git.exe`,
      [String.raw`D:\w\node_modules\git\bin\bash.exe`],
      "",
    ],
    ["どこにも無い", "", String.raw`D:\apps\git\cmd\git.exe`, [], ""],
    ["git も無い", "", "", [], ""],
  ];
  for (const [name, env, git, exists, want] of rows) {
    test(name, () => {
      const getenv = (k: string) => (k === "CLAUDE_CODE_GIT_BASH_PATH" ? env : "");
      const lookPath = () => {
        if (git === "") throw new Error("executable file not found in %PATH%");
        return git;
      };
      const has = (p: string) => exists.some((e) => e.toLowerCase() === p.toLowerCase());
      if (want === "") {
        let err: unknown;
        try {
          findGitBash(getenv, lookPath, has);
        } catch (e) {
          err = e;
        }
        expect(err).toBeInstanceOf(ConflictError);
        expect((err as Error).message).toBe(
          "いまの状態ではできません: Git Bash が見つからないため、エージェントを起動できません。Git for Windows をインストールするか、環境変数 CLAUDE_CODE_GIT_BASH_PATH に bash.exe のパスを設定して、tsumugi を再起動してください。Scoop で入れた Git なら、パスは %USERPROFILE%\\scoop\\apps\\git\\current\\bin\\bash.exe です。",
        );
        return;
      }
      expect(findGitBash(getenv, lookPath, has)).toBe(want);
    });
  }
});
