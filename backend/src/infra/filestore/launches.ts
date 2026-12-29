// 利用者が起動を許可したコマンド(launches.json)の保存。
import { readFile } from "node:fs/promises";
import type { z } from "zod";
import type * as applaunch from "../../app/launch/service";
import { errorText } from "../../domain/errors";
import * as launch from "../../domain/launch/launch";
import * as repo from "../../domain/repo/repo";
import { code, replaceFile, wrap } from "./files";
import * as schema from "./schema";
import type { Store } from "./store";

// launches.json の配列の 1 件。
const approvalRow = schema.row({
  repo: schema.text,
  command: schema.text,
});
type ApprovalRow = z.infer<typeof approvalRow>;

const approvalRows = schema.list(approvalRow);

// LaunchesRepository は app/launch の Approvals の実装。
export class LaunchesRepository implements applaunch.Approvals {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  private path(): string {
    return this.store.dir.join("launches.json").toString();
  }

  // list は許可したものを返す。ファイルがなければ空。
  list(): Promise<launch.Approval[]> {
    return this.store.locked(() => this.read());
  }

  // add は許可を足す。もうあれば何もしない。読んでから書くまで store の列を持ち続ける。
  add(a: launch.Approval): Promise<void> {
    return this.store.locked(async () => {
      const all = await this.read();
      if (launch.isApproved(all, a)) return;
      const rows = [...all, a].map((x): ApprovalRow => ({ repo: x.repo.toString(), command: x.command.toString() }));
      await replaceFile(this.store.io, this.path(), JSON.stringify(rows), "launches.json");
    });
  }

  private async read(): Promise<launch.Approval[]> {
    let text: string;
    try {
      text = await readFile(this.path(), "utf8");
    } catch (e) {
      if (code(e) === "ENOENT") return [];
      throw wrap("launches.json を読めません", e);
    }
    try {
      return schema
        .parse(approvalRows, JSON.parse(text))
        .map((r) => ({ repo: repo.newPath(r.repo), command: launch.newCommand(r.command) }));
    } catch (e) {
      throw new Error(`launches.json が壊れています: ${errorText(e)}`, { cause: e });
    }
  }
}
