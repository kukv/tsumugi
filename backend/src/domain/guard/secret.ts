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
// シェルの構文解析はしない(最善努力)。スクリプトや変数で組み立てたパスと、もっと上のフォルダからの再帰は見つけられない。
export function mentionsSecret(text: string, secret: string): boolean {
  const elems = secret.split(/[/\\]/).filter((e) => e !== "");
  const name = toLower(elems.at(-1) ?? "");
  const parent = toLower(elems.at(-2) ?? "");
  if (name === "" || parent === "") return true;
  const plain = toLower(text.replaceAll("\\\n", "").replaceAll(/['"]/g, ""));
  // \ は、シェルの逃がしなら消え、Windows のパスなら区切りになる。どちらかは決めずに両方で見る
  return [plain.replaceAll("\\", ""), plain.replaceAll("\\", "/")].some((t) =>
    mentions(t.replaceAll(/\/(?:\.?\/)+/g, "/"), parent, name),
  );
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

// s の、end に当たる最初の文字より前を返す。
function until(s: string, end: RegExp): string {
  const i = s.search(end);
  return i < 0 ? s : s.slice(0, i);
}
