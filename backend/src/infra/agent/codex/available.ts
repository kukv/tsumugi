// unavailable は、この OS で Codex を使えない理由を返す。使えるなら undefined。画面では「Codex を使う」の下にそのまま出す。
// Windows では、守りを本物の Codex で確かめ終えるまで使わせない。外すときは、ここを消し、呼ぶ所(adapter.ts の prepare、
// main/compose.ts の realSystem)と、画面に渡す SettingsView.codexUnavailable も一緒に消す。
export function unavailable(platform: NodeJS.Platform = process.platform): string | undefined {
  return platform === "win32" ? "Windows ではまだ使えません" : undefined;
}
