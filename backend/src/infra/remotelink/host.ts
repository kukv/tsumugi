import os from "node:os";

// 相手の画面に出す、この PC の名前。
export function pcName(): string {
  return os.hostname().replace(/\.local$/, "");
}
