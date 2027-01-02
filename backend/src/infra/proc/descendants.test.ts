import { describe, expect, test } from "bun:test";
import { gitBashTargets, posixTargets } from "./descendants";

describe("posixTargets", () => {
  test("別のグループの子孫だけを選ぶ。長が子孫のグループは負の値、そうでないものは 1 つだけ", () => {
    const list = `
  300   200   300
  200   100   200
  101   100   100
  100    50   100
   50     1    50
  301   300   300
  400   100   999
  500    50   500
  501   500   501
  600     1   600
`;
    // 300 は親の 200 より先に並ぶ。500 と 501 は別の CLI、600 は親の居なくなったもの
    expect(posixTargets(list, 100)).toEqual([-300, -200, 301, 400]);
  });

  test("読めない一覧からは、何も選ばない", () => {
    expect(posixTargets("?\n-1 -1 -1\n1 2\n", 100)).toEqual([]);
  });
});

// CI の Windows で、本物の Codex を止めたときの記録から、関係する行を写したもの(pid もそのまま)。
const psList = `      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND
     1295       1    1295       5944  ?         197108 00:21:18 /usr/bin/ps
     1200       1    1200       4884  ?         197108 00:21:06 /usr/bin/bash
     1206       1    1206       8880  ?         197108 00:21:07 /usr/bin/bash
     1210    1206    1206       4728  ?         197108 00:21:07 /usr/bin/bash
     1204    1200    1200       1180  ?         197108 00:21:07 /usr/bin/bash
`;
const english = Buffer.from(
  `SUCCESS: The process with PID 4884 (child process of PID 5764) has been terminated.\r
SUCCESS: The process with PID 5764 (child process of PID 3524) has been terminated.\r
SUCCESS: The process with PID 3524 (child process of PID 5220) has been terminated.\r
SUCCESS: The process with PID 5220 (child process of PID 6164) has been terminated.\r
`,
);
// 日本語の Windows の文(CP932)。本物の記録ではなく、文の形を推して組んだもの:
// 「成功: PID 4884 (PID 5764 の子プロセス) のプロセスは強制終了されました。」など 3 行
const japanese = Buffer.from(
  "kKyM9zogUElEIDQ4ODQgKFBJRCA1NzY0IILMjnGDdoONg1qDWCkggsyDdoONg1qDWILNi62Qp49Jl7mCs4LqgtyCtYK9gUINCpCsjPc6IFBJRCA1NzY0IChQSUQgNTIyMCCCzI5xg3aDjYNag1gpIILMg3aDjYNag1iCzYutkKePSZe5grOC6oLcgrWCvYFCDQqQrIz3OiBQSUQgNTIyMCAoUElEIDYxNjQggsyOcYN2g42DWoNYKSCCzIN2g42DWoNYgs2LrZCnj0mXuYKzguqC3IK1gr2BQg0K",
  "base64",
);
const root = 5220;
const tsumugi = 6164;

describe("gitBashTargets", () => {
  for (const [name, killed] of [
    ["英語", english],
    ["日本語(CP932)", japanese],
  ] as const) {
    test(`${name}の taskkill の出力から、Git Bash の中だけでたどれる子孫を選び、別の CLI のものは選ばない`, () => {
      expect(gitBashTargets(psList, killed, root, tsumugi)).toEqual([1180]);
    });
  }

  test("root の番号が無い出力は、読めないものとして undefined", () => {
    expect(gitBashTargets(psList, Buffer.from("PID 4884"), root, tsumugi)).toBeUndefined();
    expect(gitBashTargets(psList, Buffer.alloc(0), root, tsumugi)).toBeUndefined();
  });

  // tsumugi を Git Bash から起こすと、tsumugi も Git Bash の一覧に載る。出力には、root の親として tsumugi の番号が出る
  test("tsumugi 自身は選ばず、そこを通る枝(別の CLI など)にも入らない", () => {
    const list = `${psList}
     1000       1    1000       7000  pty0      197108 00:20:00 /usr/bin/bash
     1001    1000    1001       6164  pty0      197108 00:20:01 /c/tsumugi/bun
S    1003    1001    1003       7003  pty0      197108 00:20:03 /usr/bin/bash
     1004    1003    1003       7004  pty0      197108 00:20:03 /usr/bin/sleep
`;
    expect(gitBashTargets(list, english, root, tsumugi)).toEqual([1180]);
    // 一覧の上で tsumugi が CLI の子孫に見えても、選ばず、その先にも入らない
    const below = list.replace("1001    1000    1001", "1001    1200    1001");
    expect(gitBashTargets(below, english, root, tsumugi)).toEqual([1180]);
  });
});
