// 流れを "\n" だけで行に分けて、1 行ずつ渡す。node:readline は U+2028 と U+2029 でも分けるので、それを含む JSON が壊れる。
// 画面の側は backend の値を読めないので、frontend/e2e/fixture.ts に同じものがある。
export function onLines(stream: NodeJS.ReadableStream, onLine: (line: string) => void): void {
  let rest = "";
  // 塊の境目で割れた文字は、setEncoding が次の塊までためる
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) onLine(line);
  });
}
