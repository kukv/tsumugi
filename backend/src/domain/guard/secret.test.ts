import { describe, expect, test } from "bun:test";
import { mentionsSecret } from "./secret";

const mac = "/Users/me/Library/Application Support/dev.kukv.tsumugi/remote";
const win = String.raw`C:\Users\me\AppData\Roaming\dev.kukv.tsumugi\remote`;

describe("mentionsSecret", () => {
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
    ["関係の無いコマンド", "git push origin HEAD"],
  ])("指さない: %s", (_, text) => {
    expect(mentionsSecret(text, mac)).toBe(false);
    expect(mentionsSecret(text, win)).toBe(false);
  });
});
