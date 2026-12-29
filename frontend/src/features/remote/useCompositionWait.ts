import { useEffect, useState } from "react";

// 変換を待つのは長くて 10 秒。これを過ぎたら、変換中でも出す
const limit = 10_000;
// 変換中の欄が残っているかを見る間隔。欄が消えると、変換の終わりが届かないことがある
const watchInterval = 200;

// 日本語の変換中に割り込まないための待ち。pending は、出したいものがあるか。
// waiting の間は出さない。holdFocus は、出していても変換中の欄にフォーカスを残すとき。
// 始まっていた変換を見落とさないよう、出すものが無いうちから聞いておく
export function useCompositionWait(pending: boolean): { waiting: boolean; holdFocus: boolean } {
  // 変換中の欄。変換中でなければ null
  const [field, setField] = useState<EventTarget | null>(null);
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = (e: CompositionEvent) => {
      clearTimeout(timer);
      setField(e.target);
    };
    // 終わりの合図の中でフォーカスを動かすと、確定した文字が入らないことがあるので、次の番に回す
    const end = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setField(null), 0);
    };
    window.addEventListener("compositionstart", start, true);
    window.addEventListener("compositionend", end, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("compositionstart", start, true);
      window.removeEventListener("compositionend", end, true);
    };
  }, []);

  // 欄が消えたか、フォーカスがその欄から外れたら、終わったとみなす
  useEffect(() => {
    if (!pending || !field) return;
    const check = () => {
      if (document.activeElement !== field) setField(null);
    };
    check();
    const timer = setInterval(check, watchInterval);
    return () => clearInterval(timer);
  }, [pending, field]);

  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setExpired(true), limit);
    return () => {
      clearTimeout(timer);
      setExpired(false);
    };
  }, [pending]);

  return { waiting: field !== null && !expired, holdFocus: field !== null };
}
