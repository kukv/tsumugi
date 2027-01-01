// app-server の知らせから、いま動いているサブエージェント(別の会話)とコマンドを数える。
import type * as activity from "../../../domain/activity/activity";
import { type Obj, str } from "./json";
import { commandOf } from "./protocol";

type Job = {
  readonly activity: activity.Activity;
  readonly threadID: string; // コマンドを流した会話
};

// ActivityTracker は 1 つの会話と、その会話から始まったサブエージェントの知らせを順に受け取る。
export class ActivityTracker {
  readonly #jobs = new Map<string, Job>(); // 終わりがまだ届いていないコマンド。キーは作業(item)の ID
  readonly #waiting = new Set<string>(); // 許可確認を待っていて、まだ動いていない作業の ID
  readonly #agents = new Set<string>(); // ターンが動いているサブエージェントの会話の ID
  readonly #names = new Map<string, string>(); // サブエージェントの会話の ID → 名前

  // started と completed は作業の始まりと終わりを、turnStarted と turnEnded はターンの始まりと終わりを伝える。
  started(threadID: string, item: Obj): void {
    this.#name(item);
    const id = str(item["id"]);
    if (item["type"] !== "commandExecution" || id === "") return;
    const command = commandOf(item["command"]);
    this.#jobs.set(id, {
      activity: { id, kind: "job", description: command, detail: command, background: false },
      threadID,
    });
  }

  completed(item: Obj): void {
    this.#name(item);
    this.#jobs.delete(str(item["id"]));
  }

  turnStarted(threadID: string, isMain: boolean): void {
    if (!isMain) this.#agents.add(threadID);
  }

  // 本筋のターンが終わっても終わりが届かないコマンドは、裏で動いているものとみなす(keepOnly で確かめる)。
  turnEnded(threadID: string, isMain: boolean): void {
    this.#agents.delete(threadID);
    for (const [id, j] of this.#jobs) {
      if (j.threadID !== threadID) continue;
      if (isMain) this.#jobs.set(id, { ...j, activity: { ...j.activity, background: true } });
      else this.#jobs.delete(id);
    }
  }

  // keepOnly は、裏で動いているもののうち、ids に無いものを外す。
  keepOnly(ids: ReadonlySet<string>): void {
    for (const [id, j] of this.#jobs) if (j.activity.background && !ids.has(id)) this.#jobs.delete(id);
  }

  // wait は許可確認を待ち始めたことを、resume は待ち終えたことを伝える。
  wait(itemID: string): void {
    this.#waiting.add(itemID);
  }

  resume(itemID: string): void {
    this.#waiting.delete(itemID);
  }

  clear(): void {
    this.#jobs.clear();
    this.#waiting.clear();
    this.#agents.clear();
  }

  hasBackground(): boolean {
    return [...this.#jobs.values()].some((j) => j.activity.background);
  }

  list(): activity.Activity[] {
    const agents = [...this.#agents].map((id): activity.Activity => {
      const name = this.#names.get(id);
      return { id, kind: "subagent", description: name ?? "サブエージェント", detail: name, background: false };
    });
    const jobs = [...this.#jobs].filter(([id]) => !this.#waiting.has(id)).map(([, j]) => j.activity);
    return [...agents, ...jobs];
  }

  #name(item: Obj): void {
    if (item["type"] !== "subAgentActivity") return;
    const name = str(item["agentPath"]).split("/").at(-1) ?? "";
    if (name !== "") this.#names.set(str(item["agentThreadId"]), name);
  }
}
