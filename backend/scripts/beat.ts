// CLI を強制で止めたあとに、動かしていたコマンドが残らないかを見るための部品(codex-guard-smoke.ts と claude-guard-smoke.ts)。
import { existsSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

// SIGTERM を無視して 60 秒ほど印を書き足し、自分から終わる。
const script = `trap '' TERM HUP INT
for i in $(seq 240); do echo $i >> beat.txt; sleep 0.25; done
`;

// モデルに呼ばせるコマンド。Git Bash の pid は Windows のものと違うので、生死は印のファイルが伸びるかで見る。
export const beatCommand = "bash beat.sh";

// plantBeat は dir(コマンドの作業場所)に beat.sh を置き、コマンドが動いているかを見る関数を返す。
export function plantBeat(dir: string): {
  readonly started: () => Promise<boolean>;
  readonly isAlive: () => Promise<boolean>;
} {
  writeFileSync(path.join(dir, "beat.sh"), script);
  const file = path.join(dir, "beat.txt");
  const size = () => (existsSync(file) ? statSync(file).size : 0);
  const isAlive = async () => {
    const before = size();
    await Bun.sleep(2000);
    return size() > before;
  };
  return {
    isAlive,
    started: async () => {
      for (const end = Date.now() + 45_000; size() === 0 && Date.now() < end;) await Bun.sleep(100);
      return isAlive();
    },
  };
}
