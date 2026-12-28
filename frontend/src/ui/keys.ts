type Key = { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean };

// 日本語の変換中のキーか(Safari は、変換を確定する Enter で isComposing が偽で keyCode 229)。React のイベントでは nativeEvent を渡す
export function isComposing(e: { isComposing: boolean; keyCode: number }): boolean {
  return e.isComposing || e.keyCode === 229;
}

// 修飾キーの無い Enter か。修飾キーの付いた Enter(Shift+Enter の改行など)は既定の動きに任せる
export function isPlainEnter(e: Key): boolean {
  return e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
}
