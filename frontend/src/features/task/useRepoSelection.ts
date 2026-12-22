import { useState } from "react";
import type { BaseChoice } from "./RepoPicker";

// 選んだリポと、need_base で聞かれたリポごとのブランチを持つ。onChange は選び直したときに呼ぶ(前の失敗を捨てるのに使う)
export function useRepoSelection(onChange: () => void) {
  // 選んだリポ。選んだ順に並べ、この順で送る
  const [selected, setSelected] = useState<string[]>([]);
  // 次の失敗やほかのリポを選び直しても、選んだままのリポの分は残す
  const [bases, setBases] = useState<Record<string, BaseChoice>>({});

  // 選んだリポが変わったら、前の失敗は使えない。外したリポのブランチも消す
  const select = (next: string[]) => {
    setSelected(next);
    setBases((prev) => Object.fromEntries(Object.entries(prev).filter(([repo]) => next.includes(repo))));
    onChange();
  };
  // options の中で選び直した結果を、ほかのリポを残したまま選んだ一覧に写す。新しく選んだものは後ろに足す
  const selectWithin = (options: string[], next: string[]) => {
    const kept = selected.filter((r) => !options.includes(r) || next.includes(r));
    select([...kept, ...next.filter((r) => !selected.includes(r))]);
  };
  const remove = (repo: string) => select(selected.filter((r) => r !== repo));
  const chooseBase = (repo: string, base: string) =>
    setBases((prev) => ({ ...prev, [repo]: { ...prev[repo], base } }));
  // need_base で聞かれたリポの候補を入れる。すでに選んだブランチは残す
  const askBase = (repo: string, candidates: string[]) =>
    setBases((prev) => ({ ...prev, [repo]: { candidates, base: prev[repo]?.base ?? "" } }));
  // 聞かれたリポは、ブランチが決まるまで作れない
  const basesReady = (repos: string[]) => repos.every((r) => bases[r] === undefined || bases[r].base.trim() !== "");

  return { selected, bases, select, selectWithin, remove, chooseBase, askBase, basesReady };
}
