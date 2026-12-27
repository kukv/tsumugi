// アプリのメニュー。動きはすべて role(OS の標準の動き)に任せる。
// label を省くと英語の既定の名前が出るので、全項目に付ける。
export type MenuItem = { type: "separator" } | { label: string; role: string; accelerator?: string };
export type Menu = { label: string; submenu: MenuItem[] };

// 登録するメニュー。windows は Windows で動いているか(config.isWindows())。
// Windows では登録すると窓にメニューバーが出るので、空にする。
export function applicationMenu(windows: boolean): Menu[] {
  if (windows) return [];
  return [
    {
      // macOS では左端がアプリ名のメニューになるので、「編集」だけでなくこれも要る
      label: "tsumugi",
      submenu: [
        // Electrobun が既定のキーを付けるのは編集の role だけで、hide と quit には付かない。
        // 修飾キーの無い 1 字は ⌘ 付きになる
        { label: "tsumugi を隠す", role: "hide", accelerator: "h" },
        { type: "separator" },
        { label: "tsumugi を終了", role: "quit", accelerator: "q" },
      ],
    },
    {
      label: "編集",
      submenu: [
        { label: "取り消す", role: "undo" },
        { label: "やり直す", role: "redo" },
        { type: "separator" },
        { label: "カット", role: "cut" },
        { label: "コピー", role: "copy" },
        { label: "ペースト", role: "paste" },
        { label: "すべてを選択", role: "selectAll" },
      ],
    },
  ];
}
