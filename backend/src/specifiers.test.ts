// import の指す先を取り出す補助。domain/boundary.test.ts と layers.test.ts が使う。テストは置かない
// (テストのファイルからテストのファイルを import すると、bun がその中のテストを import した側で流すことがあるため)。
// .test.ts にするのは、本体とみなされて境界のテストにかからないようにするため。

// import と export ... from の指す先を取り出す。複数行にまたがる import、
// 副作用だけの import "x"、import("x")、require("x") も拾う。
const specifierPatterns = [
  /\b(?:import|export)\s[^"';]*?\bfrom\s*["']([^"']+)["']/g,
  /\bimport\s*["']([^"']+)["']/g,
  /\b(?:import|require)\s*\(\s*["']([^"']+)["']/g,
];

// typeOnly は文の全体が型だけのもの(import type / export type)。{ type A } のように名前ごとに付けたものは含めない。
export function specifiers(src: string): { spec: string; line: number; typeOnly: boolean }[] {
  const found: { spec: string; line: number; typeOnly: boolean }[] = [];
  for (const pattern of specifierPatterns) {
    for (const m of src.matchAll(pattern)) {
      const at = m.index + m[0].length;
      found.push({
        spec: m[1] ?? "",
        line: src.slice(0, at).split("\n").length,
        typeOnly: /^(?:import|export)\s+type\s/.test(m[0]),
      });
    }
  }
  return found;
}
