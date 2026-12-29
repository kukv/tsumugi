// エージェントに読ませない場所(リモート接続の鍵)を、コマンドやパスの字面が指すかを見る。
// リンクや別の書き方で同じ場所を指すかは、fs に触れる infra のガードが見る。
import { toLower } from "../strings";

export const reasonSecret = "tsumugi: リモート接続の鍵の置き場所は読めません。";

// 名前の途中とみなす文字。dev.kukv.tsumugi.x や x-dev.kukv.tsumugi は別の名前。
const nameChar = /[\p{L}\p{N}_.-]/u;
// パスの要素の終わり。: , = は `-v <パス>:/app` や `source=<パス>,target=…` の区切り。
const elementEnd = /[/\s;|&()<>:,=]/;
const pathEnd = /[\s;|&()<>:,=]/;
// シェルが別の名前に置き換えうる文字(ワイルドカード、波かっこ、変数、コマンドの置き換え)。
const expands = /[*?[{$`]/;

// text が secret を指すかを返す。secret は読ませない場所の絶対パス。
// 親と自分の名前(dev.kukv.tsumugi と remote)だけで見るので、前がどう書かれていてもよい
// (~、変数、相対、WSL から見た /mnt/c の下)。大文字と小文字は区別しない。
// 親そのものを指すものと、親の下をワイルドカード・変数・.. で指すものも、secret に届きうるので指すとみなす。
// 親の下の別の名前をはっきり書いたもの(attachments/ など)は指さない。
// 親の名前をワイルドカードで書いたものは、当たりうる形なら指すとみなす(mayExpandTo)。
// シェルの構文解析はしない(最善努力)。スクリプトや変数で組み立てたパスと、もっと上のフォルダからの再帰は見つけられない。
export function mentionsSecret(text: string, secret: string): boolean {
  const elems = toLower(secret)
    .split(/[/\\]/)
    .filter((e) => e !== "");
  const name = elems.at(-1) ?? "";
  const parent = elems.at(-2) ?? "";
  if (name === "" || parent === "") return true;
  const plain = toLower(text.replaceAll("\\\n", "").replaceAll(/['"]/g, ""));
  // \ は、シェルの逃がしなら消え、Windows のパスなら区切りになる。どちらかは決めずに両方で見る
  return [plain.replaceAll("\\", ""), plain.replaceAll("\\", "/")].some((t) => {
    const path = t.replaceAll(/\/(?:\.?\/)+/g, "/");
    return mentions(path, parent, name) || mayExpandTo(path, elems);
  });
}

function mentions(text: string, parent: string, name: string): boolean {
  for (let at = text.indexOf(parent); at >= 0; at = text.indexOf(parent, at + 1)) {
    if (at > 0 && nameChar.test(text.charAt(at - 1))) continue;
    const rest = text.slice(at + parent.length);
    if (rest.startsWith("/")) {
      const path = until(rest.slice(1), pathEnd);
      const child = until(path, elementEnd);
      // Windows は名前の末尾の . を無視する。.. と . もここで空になる
      if (["", name].includes(child.replace(/\.+$/, ""))) return true;
      if (expands.test(child) || /\/\.\.(?:\/|$)/.test(path)) return true;
      continue;
    }
    if (rest !== "" && nameChar.test(rest.charAt(0))) continue;
    // 親そのもの。パスの形(前が /)か、そこへ移るときだけ。ただの語(アプリの識別子)と macOS のログの置き場所は通す
    const before = text.slice(0, at);
    if (expands.test(rest.charAt(0))) return true;
    if (before.endsWith("/") ? !before.endsWith("/logs/") : /(?:^|[\s;|&()])(?:cd|pushd)\s+$/.test(before)) return true;
  }
  return false;
}

// 決まりのとおりなら、鍵の置き場所の親のあるフォルダを指す環境変数。
const supportVar = /\$(?:env:)?\{?(?:appdata|xdg_(?:data|config|state)_home)\b\}?|%appdata%/g;
// 何にでも展開されうるもの(ほかの変数、コマンドの置き換え、波かっこ)。ワイルドカードの * とみなす。
const anything = /\$\([^()]*\)|`[^`]*`|\$\{[^{}]*\}|\$\w+|\{[^{}]*\}/g;
const wildcards = /[*?]/g;
// かっこの中の 1 文字([abc]、[!a]、[[:alpha:]])。読み違えて通さないよう、どの 1 文字にも当たる ? とみなす。
const bracket = /\[[!^]?\]?(?:\[[:.=][^\s/\]]*\]|[^\s/\]])*\]/g;

// mayExpandTo は、親の名前をワイルドカードで書いたパスが secret(elems はその要素)に当たりうるかを返す。
// 親の名前の文字がほとんど無いもの(*/remote など)はふだんの書き方と見分けられないので、上のフォルダの並びも合うときだけ当たるとみなす。
// 親の名前の終わりの語(tsumugi)だけを挟んだもの(*tsumugi*)は、ブランチやリポの名前を探すふだんの書き方なので、
// その下の名前を書いていなければ、鍵の置き場所の上のフォルダも出てくるときだけ当たるとみなす。
function mayExpandTo(text: string, elems: readonly string[]): boolean {
  const name = elems.at(-1) ?? "";
  const parent = elems.at(-2) ?? "";
  const above = elems.slice(0, -2).map((e) => e.replace(/:$/, ""));
  const folder = above.at(-1) ?? "";
  const lastWord = parent.split(".").at(-1) ?? "";
  const plain = text.replaceAll(supportVar, () => folder).replaceAll(bracket, "?");
  const words = ` ${plain.split(elementEnd).join(" ")} `;
  const inFolder = folder !== "" && words.includes(` ${folder} `);
  return stages(plain).some((stage) =>
    stage.split(pathEnd).some((word) => {
      const path = word.split("/");
      return path.some((e, i) => {
        if (e.search(wildcards) < 0 || !globMatches(e, parent)) return false;
        const rest = path.slice(i + 1);
        const child = (rest[0] ?? "").replace(/\.+$/, "");
        if (child !== "" && !globMatches(child, name) && !rest.includes("..")) return false;
        const upper = under(path.slice(0, e === "**" ? i + 1 : i), above);
        const vague = lastWord.includes(e.replaceAll(wildcards, "")) && literals(child) === 0 && !rest.includes("..");
        return upper || (literals(e) >= 5 && (!vague || inFolder));
      });
    }),
  );
}

// stages は、変数や波かっこを内側から順に * に置き換えていった、それぞれの段の文を返す。
// 置き換えると中に書いてあるパスが消えるので、置き換える前の文も見る。
function stages(text: string): string[] {
  const all = [text];
  for (let t = text.replaceAll(anything, "*"); t !== all.at(-1); t = t.replaceAll(anything, "*")) all.push(t);
  return all;
}

// under は、パスの前の側の要素が、above の後ろの側と順に合うかを返す。名前の書いてある要素が 1 つは要る。
// 空白のある名前は途中で切れているので、先頭の要素は後ろが合えばよい。~ と先頭の / より上は分からないので見ない。
function under(path: readonly string[], above: readonly string[]): boolean {
  let named = false;
  for (let k = 1; k <= path.length && k <= above.length; k++) {
    const e = path.at(-k) ?? "";
    const want = above.at(-k) ?? "";
    if (e === "" || e === "~") break;
    // ** は何段でもよいので、その上に合う名前があればよい
    if (e === "**") return above.includes(path.at(-k - 1) ?? "");
    if (!globMatches(e, want) && !(k === path.length && want.endsWith(` ${e}`))) return false;
    named ||= literals(e) > 0;
  }
  return named;
}

function literals(glob: string): number {
  return glob.replaceAll(wildcards, "").length;
}

function globMatches(glob: string, name: string): boolean {
  const source = glob
    .replaceAll(/\*+/g, "*")
    .split(/([*?])/)
    .map((part) => {
      if (part === "*") return ".*";
      if (part === "?") return ".";
      return part.replaceAll(/[.+^${}()|[\]\\]/g, "\\$&");
    });
  return new RegExp(`^${source.join("")}$`, "u").test(name);
}

// s の、end に当たる最初の文字より前を返す。
function until(s: string, end: RegExp): string {
  const i = s.search(end);
  return i < 0 ? s : s.slice(0, i);
}
