// apply_patch のパッチから、触るファイルのパスを取り出す。
// Codex(0.180.0 の apply-patch/src/streaming_parser.rs)の読み方に合わせる。ずれると、判定していないファイルが書き換わる。
// 迷う所は、パスを多く拾うか読めないとする側に倒す。
import { trimSpace } from "../../../domain/strings";

const headers = ["*** Add File: ", "*** Delete File: ", "*** Update File: "] as const;
const move = "*** Move to: ";
const heredocs: readonly string[] = ["<<EOF", "<<'EOF'", '<<"EOF"'];

// patchPaths は、足す・消す・書き換える・移す先のパスを全部返す。読めなければ undefined(呼ぶ側は拒否する)。
// Environment ID の付いたパッチは、別の環境のファイルを指すので読めないとする。
export function patchPaths(patch: string): string[] | undefined {
  const lines = body(patch);
  if (lines === undefined) return undefined;
  const paths: string[] = [];
  let mode: "start" | "add" | "delete" | "update" = "start";
  for (const line of lines) {
    // 中身を書き換える所では、行の頭の空白は元の行の一部
    const header = headers.find((h) => (mode === "update" ? trimEnd(line) : trimSpace(line)).startsWith(h));
    if (header !== undefined) {
      paths.push(trimSpace(line).slice(header.length));
      mode = header === headers[0] ? "add" : header === headers[1] ? "delete" : "update";
      continue;
    }
    switch (mode) {
      case "start":
      case "delete":
        return undefined;
      case "add":
        if (!line.startsWith("+")) return undefined;
        break;
      case "update": {
        const t = trimEnd(line);
        if (t.startsWith(move)) paths.push(t.slice(move.length));
        else if (t !== "" && !/^[ +\-@]/.test(line) && t !== "*** End of File") return undefined;
        break;
      }
      default:
        mode satisfies never;
    }
  }
  return paths.length === 0 ? undefined : paths;
}

// Begin Patch と End Patch のあいだの行を返す。ヒアドキュメントの包みは外す。
function body(patch: string): string[] | undefined {
  let lines = trimSpace(patch)
    .split("\n")
    .map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  if (lines.length >= 4 && heredocs.includes(lines[0] ?? "") && lines.at(-1)?.endsWith("EOF")) {
    lines = trimSpace(lines.slice(1, -1).join("\n")).split("\n");
  }
  if (trimSpace(lines[0] ?? "") !== "*** Begin Patch" || trimSpace(lines.at(-1) ?? "") !== "*** End Patch") {
    return undefined;
  }
  const inner = lines.slice(1, -1);
  // 途中で終わるパッチは、そこから後ろの読み方が分からない
  return inner.some((l) => trimEnd(l) === "*** End Patch") ? undefined : inner;
}

// 後ろの空白だけを除く。空白の範囲は trimSpace と同じ(JS の trimEnd とは違う)。
function trimEnd(s: string): string {
  return trimSpace(`|${s}`).slice(1);
}
