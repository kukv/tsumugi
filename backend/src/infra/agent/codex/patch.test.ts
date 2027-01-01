import { describe, expect, test } from "bun:test";
import { patchPaths } from "./patch";

const wrap = (...lines: string[]) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");

describe("TestPatchPaths", () => {
  const rows: [name: string, patch: string, want: string[] | undefined][] = [
    [
      "足す・消す・書き換える・移す先を全部返す",
      wrap(
        "*** Add File: a.txt",
        "+x",
        "*** Delete File: b.txt",
        "*** Update File: c.txt",
        "*** Move to: ../d.txt",
        "@@",
        "-x",
        "+y",
      ),
      ["a.txt", "b.txt", "c.txt", "../d.txt"],
    ],
    ["前後の空白と包みを外す", `\n<<'EOF'\n${wrap("*** Add File: a.txt", "+x")}\nEOF\n`, ["a.txt"]],
    ["行末の CR を外す", wrap("*** Add File: a.txt", "+x").replaceAll("\n", "\r\n"), ["a.txt"]],
    ["見出しの前の空白を許す", wrap("  *** Add File: a.txt  ", "+x", " *** Delete File: b.txt"), ["a.txt", "b.txt"]],
    [
      "書き換えの中の、空白で始まる見出しは元の行",
      wrap("*** Update File: a.txt", "@@", " *** Delete File: b.txt", "-x"),
      ["a.txt"],
    ],
    ["足す中身の見出しに見える行", wrap("*** Add File: a.txt", "+*** Delete File: b.txt"), ["a.txt"]],
    ["ファイルの終わりの印", wrap("*** Update File: a.txt", "@@", "+x", "*** End of File"), ["a.txt"]],
    ["別の環境を指す", wrap("*** Environment ID: remote", "*** Add File: a.txt", "+x"), undefined],
    ["知らない見出し", wrap("*** Update File: a.txt", "*** Copy to: b.txt"), undefined],
    ["消す見出しのあとの中身", wrap("*** Delete File: a.txt", "+x"), undefined],
    ["足す中身に + が無い", wrap("*** Add File: a.txt", "x"), undefined],
    ["途中の終わり", wrap("*** Add File: a.txt", "+x", "*** End Patch", "*** Add File: b.txt", "+x"), undefined],
    ["ファイルが無い", wrap(), undefined],
    ["始まりが無い", "*** Add File: a.txt\n+x\n*** End Patch", undefined],
    ["空", "", undefined],
  ];
  test.each(rows)("%s", (_, patch, want) => expect(patchPaths(patch)).toEqual(want));
});
