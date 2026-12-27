import { useEffect } from "react";

// 入力欄の外に落としたファイルを捨てる。既定の動きでは、画面がそのファイルに切り替わってしまう
export function useBlockFileDrop(): void {
  useEffect(() => {
    const block = (e: DragEvent) => {
      // 入力欄が受け取ったもの
      if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);
}
