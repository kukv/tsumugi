// つないでいる相手(ほかの PC と WSL)の一覧。
import { Connector } from "../../app/remote/connector";
import type { Clock, Greeting } from "../../app/remote/deps";
import { NotFoundError } from "../../domain/errors";
import type { LinkState } from "../../domain/remote/remote";
import type { MachineView } from "../../rpc/remote";
import type { Machines, MachineSpec } from "./ports";

export type ListDeps = {
  readonly clock: Clock;
  readonly greeting: Greeting;
  readonly newID: () => string;
  // 相手が増えた・減った・状態が変わった。つながっていなければ online は false。投げないこと
  readonly onChange: (id: string, online: boolean) => void;
  // 相手から届いたメッセージ。中身の形は確かめていない。投げないこと
  readonly onPush: (from: { readonly id: string; readonly name: string }, name: string, payload: unknown) => void;
};

type Entry = { readonly spec: MachineSpec; readonly connector: Connector; state: LinkState; version: string };

export class MachineList implements Machines {
  private readonly entries = new Map<string, Entry>();
  private closed = false;

  constructor(private readonly d: ListDeps) {}

  // 同じ ID のものがあれば置き換える(ペアリングをやり直して名前が変わったとき)。閉じたあとは何もしない。
  add(spec: MachineSpec): () => void {
    if (this.closed) return () => {};
    this.entries.get(spec.id)?.connector.close();
    const { clock, greeting, newID, onChange, onPush } = this.d;
    const entry: Entry = {
      spec,
      state: "connecting",
      version: "",
      connector: new Connector({
        dialer: spec.dialer,
        authenticate: spec.authenticate,
        dialLimitMs: spec.dialLimitMs,
        restricted: spec.restricted,
        clock,
        greeting,
        newID,
        label: spec.id,
        onState: (state, version) => {
          entry.state = state;
          entry.version = version;
          onChange(spec.id, state === "online");
        },
        onPush: (name, payload) => onPush(spec, name, payload),
      }),
    };
    this.entries.set(spec.id, entry);
    entry.connector.start();
    return () => {
      // 同じ ID で置き換えたあとなら、新しいほうは外さない
      if (this.entries.get(spec.id) === entry) this.remove(spec.id);
    };
  }

  // remove は相手を外し、つながりを切る。無ければ何もしない。
  remove(id: string): void {
    const entry = this.entries.get(id);
    if (entry === undefined) return;
    this.entries.delete(id);
    entry.connector.close();
    this.d.onChange(id, false);
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  // 足した順。中継はまだ無いので、via はいつも ""。
  views(): MachineView[] {
    return [...this.entries.values()].map(({ spec, state, version }) => ({
      id: spec.id,
      kind: spec.kind,
      name: spec.name,
      via: "",
      state,
      version,
    }));
  }

  // call は相手に要求を送り、相手が返したものをそのまま返す。
  async call(id: string, method: string, params: unknown): Promise<unknown> {
    const entry = this.entries.get(id);
    if (entry === undefined) throw new NotFoundError("つなぐ PC");
    return entry.connector.call(method, params);
  }

  // 窓が前に来たときに、切れている相手へ待たずにつなぎ直す。
  retryNow(): void {
    for (const e of this.entries.values()) e.connector.retryNow();
  }

  close(): void {
    this.closed = true;
    for (const e of this.entries.values()) e.connector.close();
    this.entries.clear();
  }
}
