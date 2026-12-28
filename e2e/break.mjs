// 試し。名前の壊し方を 1 つ当てる。当てる所が見つからなければ落とす
import { readFileSync, writeFileSync } from "node:fs";
const root = new URL("../", import.meta.url);
const breaks = {
  "no-message": ["backend/src/main/publisher.ts", "      send(name, payload);", "      void payload;"],
  "no-permission-answer": ["backend/src/infra/agent/claude/process.ts", /(async respondPermission\([^)]*\): Promise<void> \{)/, "$1\n    if (Date.now() > 0) return;"],
  "lose-state": ["e2e/webkit/backend.ts", "fspath.newAbs(support)", "fspath.newAbs(support + crypto.randomUUID())"],
  "keep-folder": ["backend/src/infra/workspacedir/workspacedir.ts", /(async removeAll\([^)]*\): Promise<void> \{)/, "$1\n    if (Date.now() > 0) return;"],
  "silent-claude": ["e2e/fake-claude.ts", "        reply(`受け取りました: ${text}`);", ""],
  "no-handlers": ["backend/src/main/index.ts", "requests: app.handlers", "requests: {}"],
  "never-quit": ["backend/src/main/shutdown.ts", "        quit();", ""],
};
const [file, from, to] = breaks[process.argv[2]];
const before = readFileSync(new URL(file, root), "utf8");
const after = before.replace(from, to);
if (after === before) throw new Error("壊す所が見つからない");
writeFileSync(new URL(file, root), after);
