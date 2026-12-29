// サンドボックスの中から鍵を使えない PC(WSL の画面なし版)で、署名と push と取得を代わりにする部品を組む。
import { realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import type { Place } from "../app/task/publish";
import type { Repository } from "../app/task/repository";
import * as agent from "../domain/agent/agent";
import type * as fspath from "../domain/fspath/fspath";
import * as task from "../domain/task/task";
import { toolCacheDir } from "../infra/config/config";
import { HostGit } from "../infra/git/hostgit";
import { readSettings, type Settings } from "../infra/git/hostplace";
import { type SettingsOf, Signing } from "../infra/signing/signing";

// composeHostGit の置き場は、エージェントが書ける専用のキャッシュの下ではなく、アプリの状態の下に置く。
export function composeHostGit(
  support: fspath.Abs,
  tasks: Pick<Repository, "list" | "findByAgent">,
): { git: HostGit; signing: Signing } {
  const writable = hostWritable(support);
  const git = new HostGit(support.join("host-git"), writable);
  return { git, signing: new Signing(support.join("signing"), settingsOf(tasks, git, writable)) };
}

// hostWritable は、エージェントが worktree のほかに書ける場所。.npm/_logs と debug は、claude が既定で開ける。
// ここから来た git の設定と object は使わない。
export function hostWritable(support: fspath.Abs): string[] {
  return [
    "/tmp",
    tmpdir(),
    toolCacheDir().toString(),
    support.join("signing").toString(),
    path.join(homedir(), ".npm", "_logs"),
    path.join(process.env["CLAUDE_CONFIG_DIR"] ?? path.join(homedir(), ".claude"), "debug"),
  ];
}

// settingsOf は、署名する人の持ち場で効く設定の引き方。リードの持ち場がいくつもあるときは、cwd を含むものを選ぶ。
export function settingsOf(
  tasks: Pick<Repository, "list" | "findByAgent">,
  git: Pick<HostGit, "settings">,
  writable: readonly string[],
): SettingsOf {
  return async (id, cwd, signal): Promise<Settings> => {
    const t = await tasks.findByAgent(agent.parseID(id), signal);
    const untrusted = (await tasks.list(signal)).map((x) => x.dir);
    const places = placesOf(t, agent.parseID(id)).map((c) => ({ ...c, untrusted }));
    const p = await pick(places, cwd);
    if (p !== undefined) return git.settings(p, signal);
    // リポをまだ持たないリード
    return readSettings(undefined, [...untrusted.map((d) => d.toString()), ...writable], signal);
  };
}

function placesOf(t: task.Task, id: agent.ID): readonly Pick<Place, "repoDir" | "worktree">[] {
  const own = t.isLead(id) ? task.leadCheckouts(t) : t.agents.filter((a) => a.id.equals(id));
  return own.map(({ repoDir, worktree }) => ({ repoDir, worktree }));
}

// pick は cwd を含む持ち場を返す。無ければ最初のもの。
async function pick(places: readonly Place[], cwd: string): Promise<Place | undefined> {
  for (const p of places) {
    const dir = await realpath(p.worktree.toString()).catch(() => p.worktree.toString());
    if (cwd === dir || cwd.startsWith(dir + path.sep)) return p;
  }
  return places[0];
}
