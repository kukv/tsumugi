/* oxlint-disable */
// 試し。名前の壊し方を 1 つ当てる。当てる所が見つからなければ落とす
import { readFileSync, writeFileSync } from "node:fs";
const root = new URL("../", import.meta.url);
const breaks = {
  "no-message": ["backend/src/main/publisher.ts", "      send(name, payload);", "      void payload;"],
  "no-permission-answer": ["backend/src/infra/agent/claude/process.ts", /(async respondPermission\([^)]*\): Promise<void> \{)/, "$1\n    if (Date.now() > 0) return;"],
  "lose-state": ["backend/src/main/compose.ts", "appSupportDir: () => config.appSupportDir()", "appSupportDir: () => config.appSupportDir().join(crypto.randomUUID())"],
  "keep-folder": ["backend/src/infra/workspacedir/workspacedir.ts", /(async removeAll\([^)]*\): Promise<void> \{)/, "$1\n    if (Date.now() > 0) return;"],
  "silent-claude": ["e2e/fakes/claude.ts", /\} else \{\n        reply\(`受け取りました: \$\{text\}`\);/, "} else {"],
  "no-handlers": ["backend/src/main/index.ts", "requests: app.handlers", "requests: {}"],
  "never-quit": ["backend/src/main/shutdown.ts", "        quit();", ""],
  // 壊すのではなく、起動のたびに(許可を調べるときに)ポインタを窓の外へ出す
  "pointer-outside": ["e2e/app/ax.swift", 'if args == ["trusted"] {', `if args == ["trusted"] {
  CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: 1, y: 760), mouseButton: .left)?.post(tap: .cghidEventTap)
  Thread.sleep(forTimeInterval: 0.2)`],
};
const [file, from, to] = breaks[process.argv[2]];
const before = readFileSync(new URL(file, root), "utf8");
const after = before.replace(from, to);
if (after === before) throw new Error("壊す所が見つからない");
writeFileSync(new URL(file, root), after);
