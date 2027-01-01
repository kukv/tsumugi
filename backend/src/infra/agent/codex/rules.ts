// 利用者の Codex の rules(決まったコマンドを禁じるか、確認させる設定)を、Codex が自分で照らせないところでも効かせる。
// 使うのは、アプリが動かすコマンド(ws_exec)と、Windows のシェル。
// Windows ではコマンドを Git Bash 用に包み直すので、Codex が自分で照らすのは包んだあとの形になり、rules に当たらない。
// 包む前のコマンドを 1 つずつに分けて、codex execpolicy check で照らす。
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { errorText } from "../../../domain/errors";
import { toLower } from "../../../domain/strings";
import { exitStatus, run } from "../../proc/proc";

// 1 度に照らすコマンドの数の上限。1 つごとに codex を起こすので、多すぎると判定の時間に収まらない。
const maxCommands = 50;

const reasonUnread =
  "tsumugi: Codex の rules と照らせないため、コマンドを止めました。利用者に rules のファイルを確かめてもらってください。";
const reasonTooMany = "tsumugi: 1 度に流すコマンドが多すぎて、Codex の rules と照らせません。分けて実行してください。";

// rulesDirs は Codex が rules を読むフォルダ。env はプロセスの環境変数の全部。
// 作業フォルダの .codex は、信頼しない設定で起こすので Codex も読まない。配られた必須の rules(requirements)はファイルに無く、見られない。
export function rulesDirs(
  env: Readonly<Record<string, string>>,
  windows: boolean = process.platform === "win32",
): string[] {
  const get = (name: string) => Object.entries(env).find(([k]) => toLower(k) === toLower(name))?.[1] ?? "";
  const home = get("CODEX_HOME") || path.join(homedir(), ".codex");
  const shared = windows ? path.join(get("ProgramData") || "C:\\ProgramData", "OpenAI", "Codex") : "/etc/codex";
  return [shared, home].map((d) => path.join(d, "rules"));
}

// rulesDenial は、bash のコマンド command が dirs の rules に止められるなら、拒否の理由を返す。
// rules が無いか、禁止も確認も書かれていなければ、codex を起こさずに undefined。照らせなければ拒否する。
export async function rulesDenial(
  o: {
    readonly bin: string;
    readonly dirs: readonly string[];
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
  },
  command: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  try {
    const files = (await Promise.all(o.dirs.map(rulesIn))).flat();
    const texts = await Promise.all(files.map((f) => readFile(f, { encoding: "utf8", signal })));
    if (!texts.some((t) => /forbidden|prompt/.test(t))) return undefined;
    const commands = splitCommands(command);
    if (commands.length > maxCommands) return reasonTooMany;
    for (const words of commands) {
      const args = ["execpolicy", "check", "--resolve-host-executables", ...files.flatMap((f) => ["--rules", f])];
      const r = await run(o.bin, [...args, "--", ...words], { cwd: o.cwd, env: o.env, signal });
      if (r.code !== 0) throw new Error(`codex execpolicy check: ${exitStatus(r.code)}: ${r.stderr}`);
      const reason = denial(JSON.parse(r.stdout));
      if (reason !== undefined) return reason;
    }
    return undefined;
  } catch (e) {
    console.warn("Codex の rules と照らせませんでした", { err: errorText(e) });
    return reasonUnread;
  }
}

type Checked = {
  readonly decision?: unknown;
  readonly matchedRules?: readonly {
    readonly prefixRuleMatch?: { readonly decision?: unknown; readonly justification?: unknown };
  }[];
};

// 照らした結果から拒否の理由を作る。rules の確認(prompt)の扱いを決めるのはここだけ。
// フックからは利用者に確認を出せず(Codex が permissionDecision の ask を受けない)、ws_exec は確認を出さない決まりなので、確認も断る。
function denial(v: unknown): string | undefined {
  const r = v as Checked;
  // 当たらなければ decision が無い。形が変わったのを、当たらなかったものと取り違えない
  if (r.matchedRules === undefined) throw new Error("codex execpolicy check の答えが読めません");
  if (r.decision === undefined || r.decision === "allow") return undefined;
  const hit = r.matchedRules.find((m) => m.prefixRuleMatch?.decision === r.decision)?.prefixRuleMatch?.justification;
  const why = typeof hit === "string" && hit !== "" ? `理由: ${hit}` : "";
  return r.decision === "forbidden"
    ? `tsumugi: Codex の rules で禁止されているコマンドです。${why}`
    : `tsumugi: Codex の rules で確認が要るコマンドです。ここでは確認を出せないので、利用者に頼んでください。${why}`;
}

async function rulesIn(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isFile() && e.name.endsWith(".rules")).map((e) => path.join(dir, e.name));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

// 後ろにコマンドが続く、シェルの決まった語。
const keywords: readonly string[] = ["!", "{", "if", "then", "elif", "else", "while", "until", "do"];
// 後ろのコマンドをそのまま動かすコマンド。
const wrappers: readonly string[] = ["env", "command", "exec", "nohup", "time", "sudo"];

// splitCommands は bash のコマンドを、動くコマンドごとの語の列に分ける(ベストエフォート)。
// ; & | 改行 ( ) と、コマンドの置き換え($( ) と ` `)で分け、引用符を外す。変数は開かない。
// bash -c の中、関数、ファイルに書いたスクリプトの中は見ない。ヒアドキュメントの中身は、コマンドとして見る。
export function splitCommands(command: string): string[][] {
  const found: string[][] = [];
  let words: string[] = [];
  let word: string | undefined;
  const endWord = () => {
    if (word !== undefined) words.push(word);
    word = undefined;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) found.push(words);
    words = [];
  };
  // コマンドの置き換えに入る前の続き。close で閉じたら、ここから読み直す
  const outer: { words: string[]; word: string; quoted: boolean; close: string }[] = [];
  let quoted = false;
  for (let i = 0; i < command.length; i++) {
    const c = command.charAt(i);
    const top = outer.at(-1);
    if (!quoted && top !== undefined && c === top.close) {
      endCommand();
      ({ words, word, quoted } = top);
      outer.pop();
    } else if (c === "\\") {
      i++;
      // 行の継続は消える
      if (command.charAt(i) !== "\n") word = (word ?? "") + command.charAt(i);
    } else if (c === "`" || (c === "$" && command.charAt(i + 1) === "(")) {
      if (c === "$") i++;
      outer.push({ words, word: word ?? "", quoted, close: c === "`" ? "`" : ")" });
      words = [];
      word = undefined;
      quoted = false;
    } else if (c === '"') {
      quoted = !quoted;
      word ??= "";
    } else if (quoted) {
      word = (word ?? "") + c;
    } else if (c === "'") {
      const end = command.indexOf("'", i + 1);
      word = (word ?? "") + command.slice(i + 1, end < 0 ? undefined : end);
      i = end < 0 ? command.length : end;
    } else if (c === " " || c === "\t") {
      endWord();
    } else if (";&|()\n\r".includes(c)) {
      endCommand();
    } else if (c === "#" && word === undefined) {
      const end = command.indexOf("\n", i);
      i = end < 0 ? command.length : end - 1;
    } else {
      word = (word ?? "") + c;
    }
  }
  endCommand();
  // 閉じていない置き換えの外側も落とさない
  for (const o of outer) found.push([...o.words, o.word]);

  const out = new Map<string, string[]>();
  for (const all of found) {
    let rest = all;
    for (;;) {
      const start = rest.findIndex((w) => !keywords.includes(w) && !/^[A-Za-z_]\w*\+?=/.test(w));
      if (start < 0) break;
      rest = rest.slice(start);
      out.set(JSON.stringify(rest), rest);
      if (!wrappers.includes(rest[0] ?? "")) break;
      // sudo -E git push なども、後ろのコマンドで照らす
      const next = rest.findIndex((w, i) => i > 0 && !w.startsWith("-"));
      if (next < 0) break;
      rest = rest.slice(next);
    }
  }
  return [...out.values()];
}
