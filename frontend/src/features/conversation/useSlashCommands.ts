import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useState } from "react";
import type { CommandView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";
import { isPlainEnter } from "../../ui/keys";
import { matchCommands, slashQuery } from "./slashCommands";

// コマンドの候補。/ で始めてコマンド名を打っているあいだ出す。Esc で閉じたら、文が変わるまで出さない。
// onPick には、選んだコマンドを入れた文を渡す
export function useSlashCommands(agentId: string, text: string, onPick: (text: string) => void) {
  const { api } = useApp();
  const query = slashQuery(text);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const open = query !== null && dismissed !== text;
  // 開くたびに取り直す。取得中・失敗のときは何も出さない
  const commands = useQuery({
    queryKey: queryKeys.commands(agentId),
    queryFn: () => api.commands(agentId),
    enabled: open,
    staleTime: 0,
  });
  const matches = open && query !== null && commands.data ? matchCommands(commands.data, query) : [];
  const showing = matches.length > 0;
  // 選択中の位置。絞り込みが変わったら先頭に戻す
  const [cursor, setCursor] = useState({ query, index: 0 });
  const selected = cursor.query === query ? Math.min(cursor.index, matches.length - 1) : 0;
  const move = (by: number) => setCursor({ query, index: Math.max(0, Math.min(matches.length - 1, selected + by)) });
  // 名前の後ろに空白を入れるので、候補は閉じる
  const pick = (command: CommandView) => {
    onPick(`/${command.name} `);
    setDismissed(null);
  };

  // 候補の操作に使ったキーなら true。変換中のキーは渡さない
  const handleKey = (e: KeyboardEvent): boolean => {
    if (!showing) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      move(e.key === "ArrowDown" ? 1 : -1);
    } else if (isPlainEnter(e) || (e.key === "Tab" && !e.shiftKey)) {
      // 候補が出ているあいだの Enter は送らずに候補を選ぶ。Shift+Tab はフォーカスを戻すのに残す
      pick(matches[selected]);
    } else if (e.key === "Escape") {
      setDismissed(text);
    } else {
      return false;
    }
    e.preventDefault();
    return true;
  };

  return {
    matches,
    showing,
    selected,
    pick,
    handleKey,
    // 文を打ち変えたら呼ぶ。Esc で閉じたことを忘れる
    onTextChange: () => setDismissed(null),
  };
}
