// 本物のバックエンドの組み立て。偽物は Electrobun の所と claude コマンドだけ。
// Node は本体の Markdown の import を読めないので、bun build で dist/backend.mjs に束ね、app.ts がそれを読む。
import * as fspath from "../../backend/src/domain/fspath/fspath";
import { ClaudeAdapter } from "../../backend/src/infra/agent/claude/adapter";
import { type Composed, compose, type Host } from "../../backend/src/main/compose";

// support は状態の置き場所。claude は偽の claude コマンドの絶対パス(名前だけだと、PATH から本物を起こしてしまう)
type Options = { support: string; claude: string } & Pick<Host, "send" | "pickFolder">;
export type StartBackend = (options: Options) => Promise<Composed>;

export const startBackend: StartBackend = async ({ support, claude, send, pickFolder }) => {
  const backend = await compose(
    {
      notifications: { showNotification: (o) => o.id, onNotificationClick: () => () => {} },
      dock: { setBadge: () => true },
      focused: () => true,
      bringToFront: () => {},
      send,
      pickFolder,
      openExternal: () => true,
      openPath: () => true,
    },
    {
      startLog: () => {},
      importEnv: async () => {},
      appSupportDir: () => fspath.newAbs(support),
      ghqRoot: async () => fspath.zeroAbs,
      cli: new ClaudeAdapter(claude),
      checkVersion: async () => ({ warning: "" }),
    },
  );
  backend.start();
  return backend;
};
