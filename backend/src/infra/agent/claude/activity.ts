// SDK のメッセージから、いま動いているサブエージェントとプロセスを数える。
// 返事を待って動かしているものは、結果がまだ届いていない道具の呼び出しから、裏で動いているものは background_tasks_changed の一覧から読む。
// SDK の型は信じきらず、項目ごとに型を確かめて読む(読み方は protocol.ts と同じ)。
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type * as activity from "../../../domain/activity/activity";
import { arr, asObject, contentBlocks, str } from "./protocol";

// 道具の名前 → 動かすもの。ほかの道具はすぐ終わるので数えない。Task は Agent の前の名前。
const toolKinds: ReadonlyMap<string, activity.Kind> = new Map([
  ["Bash", "job"],
  ["PowerShell", "job"],
  ["Agent", "subagent"],
  ["Task", "subagent"],
]);

type Tool = {
  readonly activity: activity.Activity;
  readonly parent: string; // 呼び出したサブエージェントの tool_use_id。本筋なら空
};

// ActivityTracker は 1 つのプロセスのメッセージを順に受け取る。
export class ActivityTracker {
  private readonly tools = new Map<string, Tool>(); // 結果がまだ届いていない道具の呼び出し。キーは tool_use_id
  private readonly waiting = new Set<string>(); // 許可確認を待っていて、まだ動いていない tool_use_id
  private readonly origins = new Map<string, { toolUseID: string; detail: string | undefined }>(); // task_id → 始めた道具の呼び出し
  private tasks: readonly activity.Activity[] = []; // 裏で動いているもの。id は task_id

  // observe はメッセージを 1 つ読み、list の結果が変わりうるなら true を返す。
  observe(msg: SDKMessage): boolean {
    const m = asObject(msg);
    if (m === undefined) return false;
    switch (m["type"]) {
      case "assistant":
        return this.toolUses(m["message"], str(m["parent_tool_use_id"]));
      case "user":
        return this.toolResults(m["message"]);
      case "result":
        return this.turnEnded();
      case "system":
        return this.system(m);
    }
    return false;
  }

  // wait は許可確認を待ち始めたことを、resume は待ち終えたことを伝える。
  wait(toolUseID: string): void {
    this.waiting.add(toolUseID);
  }

  resume(toolUseID: string): void {
    this.waiting.delete(toolUseID);
  }

  list(): activity.Activity[] {
    const inBackground = this.backgroundTools();
    const tools = [...this.tools]
      .filter(([id, t]) => !this.waiting.has(id) && !inBackground.has(id) && this.isLive(t, inBackground))
      .map(([, t]) => t.activity);
    return [...tools, ...this.tasks];
  }

  // backgroundTools は、裏で動いているものを始めた tool_use_id を返す。
  private backgroundTools(): Set<string> {
    return new Set(this.tasks.flatMap((t) => this.origins.get(t.id)?.toolUseID ?? []));
  }

  // isLive は、呼び出したサブエージェントがまだ動いているかを返す(途中で止まると、中の道具の結果は届かない)。
  private isLive(t: Tool, inBackground: ReadonlySet<string>): boolean {
    return t.parent === "" || this.tools.has(t.parent) || inBackground.has(t.parent);
  }

  private toolUses(message: unknown, parent: string): boolean {
    let changed = false;
    for (const b of contentBlocks(message)) {
      const id = str(b["id"]);
      const kind = toolKinds.get(str(b["name"]));
      if (b["type"] !== "tool_use" || id === "" || kind === undefined) continue;
      const input = asObject(b["input"]);
      const detail = str(input?.[kind === "subagent" ? "subagent_type" : "command"]) || undefined;
      const description = str(input?.["description"]) || (detail ?? str(b["name"]));
      this.tools.set(id, { activity: { id, kind, description, detail, background: false }, parent });
      changed = true;
    }
    return changed;
  }

  private toolResults(message: unknown): boolean {
    let changed = false;
    for (const b of contentBlocks(message)) {
      if (b["type"] === "tool_result" && this.tools.delete(str(b["tool_use_id"]))) changed = true;
    }
    return changed;
  }

  // turnEnded は、本筋のターンが終わったので、結果の届かなかった呼び出し(中断など)を外す。裏のサブエージェントの中の分は残す。
  private turnEnded(): boolean {
    const before = this.tools.size;
    for (const [id, t] of this.tools) if (t.parent === "") this.tools.delete(id);
    const inBackground = this.backgroundTools();
    // 呼び出し元は先に入っているので、入れた順に 1 回見れば、入れ子の分も外れる
    for (const [id, t] of this.tools) if (!this.isLive(t, inBackground)) this.tools.delete(id);
    return this.tools.size !== before;
  }

  private system(m: Readonly<Record<string, unknown>>): boolean {
    const taskID = str(m["task_id"]);
    switch (m["subtype"]) {
      case "task_started": {
        const toolUseID = str(m["tool_use_id"]);
        if (taskID === "" || toolUseID === "") return false;
        this.origins.set(taskID, { toolUseID, detail: this.tools.get(toolUseID)?.activity.detail });
        return true;
      }
      case "task_notification":
        return this.origins.delete(taskID);
      // 変わるたびに全部が届くので、丸ごと置き換える
      case "background_tasks_changed":
        this.tasks = arr(m["tasks"]).flatMap((v) => this.taskOf(v) ?? []);
        return true;
    }
    return false;
  }

  // taskOf は裏で動いているもの 1 つを読む。作業でないもの(ambient)と、読めないものは undefined。
  private taskOf(v: unknown): activity.Activity | undefined {
    const o = asObject(v);
    const id = str(o?.["task_id"]);
    if (o === undefined || id === "" || o["ambient"] === true) return undefined;
    const kind = o["task_type"] === "local_agent" ? "subagent" : "job";
    const detail = str(o["subagent_type"]) || this.origins.get(id)?.detail;
    return { id, kind, description: str(o["description"]) || (detail ?? id), detail, background: true };
  }
}
