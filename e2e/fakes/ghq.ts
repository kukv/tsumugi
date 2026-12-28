// 偽の ghq コマンド。ghq root に、一時的なホームのリポの置き場所を答える。
// 初回の設定に「候補」として出るので、OS のダイアログを使わずに選べる。
import path from "node:path";

console.log(path.join(process.env["USERPROFILE"] ?? "", "repos"));
