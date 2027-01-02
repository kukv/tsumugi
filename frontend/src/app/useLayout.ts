import { useEffect, useState } from "react";
import { fitLayout } from "./layout";

export type Column = "list" | "panel";

// 一覧と右のパネルの出し方。窓に入らなければたたみ、広げたら利用者の選択に戻す。
// 狭いまま開いたものは、会話の上に重ねて出す(peek)
export function useLayout() {
  const [width, setWidth] = useState(() => window.innerWidth);
  const [want, setWant] = useState({ list: true, panel: true });
  const [peek, setPeek] = useState<Column | null>(null);
  useEffect(() => {
    const onResize = () => {
      setWidth(window.innerWidth);
      setPeek(null);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const docked = fitLayout(width, want);
  const shown = { list: docked.list || peek === "list", panel: docked.panel || peek === "panel" };

  const open = (column: Column) => {
    if (shown[column]) return;
    const next = { ...want, [column]: true };
    if (fitLayout(width, next)[column]) {
      setWant(next);
      setPeek(null);
    } else setPeek(column);
  };
  const close = (column: Column) => {
    if (peek === column) setPeek(null);
    else setWant({ ...want, [column]: false });
  };
  const toggle = (column: Column) => (shown[column] ? close(column) : open(column));
  return { docked, shown, peek, open, toggle, closePeek: () => setPeek(null) };
}
