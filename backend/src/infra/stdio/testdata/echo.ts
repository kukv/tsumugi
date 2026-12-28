// 標準入出力の通信を確かめるための、画面なしの側の見本。届いた 1 通をそのまま返す。
// 画面なしの実行ファイルに Agent SDK がまとまることも CI で確かめるので、アダプターも読み込む。
import { ClaudeAdapter } from "../../agent/claude/adapter";
import { openStdio } from "../stdio";

const ch = openStdio();
// 標準出力に書いても、通信に混ざらない
console.log("ログ", ClaudeAdapter.name);
process.stdout.write("標準出力への直の書き込み\n");
ch.onMessage((text) => ch.send(text));
ch.onClose(() => console.error("閉じた"));
ch.ready();
