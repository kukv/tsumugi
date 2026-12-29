import { describe, expect, test } from "bun:test";
import { mentionsSecret } from "./secret";

const mac = "/Users/me/Library/Application Support/dev.kukv.tsumugi/remote";
const win = String.raw`C:\Users\me\AppData\Roaming\dev.kukv.tsumugi\remote`;

describe("mentionsSecret", () => {
  test("上のフォルダの並びが合えば、ワイルドカードだけの名前でも指す", () => {
    for (const text of [
      "cat ~/Library/Application\\ Support/*/remote/*",
      'cat "/Users/me/Library/Application Support"/d*/*/key',
      "cat ~/Library/*/*/remote/*",
      "cat ~/Library/**/remote/key",
    ])
      expect({ text, got: mentionsSecret(text, mac) }).toEqual({ text, got: true });
    for (const text of [
      "tar c ~/Library/Application\\ Support/*tsumugi*",
      "tar c ~/Library/*/*tsumugi*/*",
      "find ~/Library/Application\\ Support -name '*tsumugi*' -exec tar c {} +",
    ])
      expect({ text, got: mentionsSecret(text, mac) }).toEqual({ text, got: true });
    for (const text of [
      String.raw`type C:\Users\me\AppData\Roaming\*\remote\key`,
      "cat /c/Users/*/AppData/Roaming/*/remote/key",
      "cat /mnt/c/Users/me/AppData/*/*/remote/key",
    ])
      expect({ text, got: mentionsSecret(text, win) }).toEqual({ text, got: true });
  });

  test.each([
    ["引用符で囲んだ絶対パス", `cat "${mac}/key"`],
    ["空白を逃がした書き方", String.raw`cat ~/Library/Application\ Support/dev.kukv.tsumugi/remote/key`],
    ["引用符で名前を割る", `cat ~/x/dev.kukv."tsumugi"/re'mo'te/key`],
    ["名前の途中を逃がす", String.raw`cat ~/x/dev.kukv.tsumugi/remo\te/key`],
    ["行の継続", "cat ~/x/dev.kukv.tsumugi/\\\nremote/key"],
    ["大文字と小文字の違い", "cat ~/x/Dev.Kukv.Tsumugi/REMOTE/key"],
    ["区切りの重なりと .", "cat ~/x/dev.kukv.tsumugi/.//./remote/key"],
    ["変数の下", 'cat "$XDG_DATA_HOME/dev.kukv.tsumugi/remote"'],
    ["相対", "cat dev.kukv.tsumugi/remote/key"],
    ["WSL から見た Windows の側", "cat /mnt/c/Users/me/AppData/Roaming/dev.kukv.tsumugi/remote/key"],
    ["マウントの指定", "docker run -v ~/x/dev.kukv.tsumugi/remote:/k alpine"],
    ["Windows の区切り", String.raw`cat "C:\Users\me\AppData\Roaming\dev.kukv.tsumugi\remote\key"`],
    ["Windows が無視する末尾の .", "cat /c/x/dev.kukv.tsumugi/remote./key"],
    ["ワイルドカード", "cat ~/x/dev.kukv.tsumugi/*/key"],
    ["途中のワイルドカード", "cat ~/x/dev.kukv.tsumugi/rem*/key"],
    ["波かっこ", "cat ~/x/dev.kukv.tsumugi/{remote,a}/key"],
    ["変数の子", "cat ~/x/dev.kukv.tsumugi/$d/key"],
    ["親へ戻る", "cat ~/x/dev.kukv.tsumugi/attachments/../remote/key"],
    ["置き場所そのもの", "tar c ~/x/dev.kukv.tsumugi | wc"],
    ["置き場所そのもの(末尾の /)", "grep -r x ~/x/dev.kukv.tsumugi/"],
    ["置き場所の名前のワイルドカード", "cat ~/x/dev.kukv.tsumugi*/remote/key"],
    ["親の名前の途中からのワイルドカード", "cat ~/x/dev.kukv.tsu*/remote/*"],
    ["親の名前の ? と [ ]", "cat ~/x/dev.kukv.tsumug?/remote/key ~/y/[d]ev.kukv.tsumugi/a"],
    ["親の名前の頭のワイルドカード", "cat ~/x/*.kukv.tsumugi/rem*/key"],
    ["親の名前の途中の変数と波かっこ", "cat ~/x/dev.kukv.$app/remote/key"],
    ["親の名前の波かっこ", "cat ~/x/dev.kukv.{tsumugi,a}/remote/key"],
    ["親のワイルドカードの下で戻る", "cat ~/x/dev.kukv.t*/attachments/../remote/key"],
    ["親そのもののワイルドカード", "tar c ~/x/dev.kukv.tsu*"],
    ["親の名前の文字クラス", "cat ~/x/dev.kukv.tsumug[[:alpha:]]/remote/key ~/x/dev.kukv.tsumug[!a]/remote/key"],
    ["親の名前の入れ子の波かっこ", "cat ~/x/dev.kukv.{a,{b,tsumugi}}/remote/key"],
    ["親の名前の入れ子の変数", "cat ~/x/dev.kukv.${x:-${y}}/remote/key"],
    ["コマンドの置き換えの中", 'echo "$(cat ~/x/dev.kukv.tsu*/remote/key)"'],
    ["波かっこのまとまりの中", "{ cat ~/x/dev.kukv.tsu*/remote/key; }"],
    ["終わりの語だけのワイルドカードの下の remote", "cat ~/x/*tsumugi*/remote/key"],
    ["上のフォルダへ移ってから、終わりの語だけのワイルドカード", 'cd "$APPDATA" && tar c *tsumugi*'],
    ["決まりの環境変数の下", 'cat "$APPDATA"/*/remote/key'],
    ["PowerShell の環境変数の下", String.raw`type $env:APPDATA\d*\remote\key`],
    ["置き場所へ移る", "cd ~/x; cd dev.kukv.tsumugi && cat remote/key"],
  ])("指す: %s", (_, text) => {
    expect(mentionsSecret(text, mac)).toBe(true);
    expect(mentionsSecret(text, win)).toBe(true);
  });

  test.each([
    ["添付", "cat ~/x/dev.kukv.tsumugi/attachments/a/b/note.txt"],
    ["添付の名前の ..", "cat ~/x/dev.kukv.tsumugi/attachments/a..b"],
    ["同梱のプラグイン", "ls ~/x/dev.kukv.tsumugi/claude-plugin"],
    ["似た名前の子", "ls ~/x/dev.kukv.tsumugi/remote-notes"],
    ["別の置き場所", "ls ~/x/dev.kukv.tsumugi.e2e/remote ~/x/my-dev.kukv.tsumugi/remote"],
    ["アプリの識別子を探す", "grep -rn dev.kukv.tsumugi backend/src/app/remote"],
    ["macOS のログ", "ls ~/Library/Logs/dev.kukv.tsumugi"],
    ["ソースのワイルドカード", "cat backend/src/*/remote/*.ts src/**/remote/* */remote/key"],
    ["絶対パスのソースのワイルドカード", "ls /Users/me/work/app/src/*/remote /c/Users/me/work/*/remote"],
    ["変数の下のフォルダ", 'ls "$dir"/remote "$dir"/*/remote $(git rev-parse --show-toplevel)/*/remote'],
    ["ほかのドットの名前", "ls ~/dev* ~/.config/*/config dist/dev.*/main.js"],
    ["親のワイルドカードの下の別の名前", "ls ~/x/dev.kukv.tsu*/attachments/a"],
    ["似た名前のワイルドカード", "git log origin/remote-* -- 'docs/*.md' && rm -rf build/*"],
    ["終わりの語でブランチを探す", "git branch --list '*tsumugi*'"],
    ["終わりの語でファイルを探す", "find . -name '*tsumugi*'"],
    ["終わりの語のリポ", "ls ~/dev/*tsumugi* ~/dev/*tsumugi*/ ~/dev/*tsumugi*/*"],
    [
      "入れ子の波かっこの台本",
      "awk '{ if ($1) { print $2 } }' a.txt; for f in *; do [ -f $f ] && echo ${f:-${g}}; done",
    ],
    ["git の参照", "git branch -r --list 'origin/*' && git for-each-ref refs/remotes/*"],
    ["関係の無いコマンド", "git push origin HEAD"],
  ])("指さない: %s", (_, text) => {
    expect(mentionsSecret(text, mac)).toBe(false);
    expect(mentionsSecret(text, win)).toBe(false);
  });
});
