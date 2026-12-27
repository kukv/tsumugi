// まだ流していないメッセージの溜め置き。
import type * as appsession from "../../app/session/repository";
import type * as apptask from "../../app/task/service";
import type * as agent from "../../domain/agent/agent";
import type * as timeline from "../../domain/timeline/timeline";
import type { Store } from "./store";
import { eventToDomain, newEventRow } from "./timeline";
import { corrupt } from "./workspace";

// OutboxRepository は宛先のエージェントにまだ流していないメッセージを state.json の outbox に溜める。
export class OutboxRepository implements appsession.Outbox, apptask.OutboxDeleter {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  // push は id の溜め置きの末尾に ev を積む。
  push(id: agent.ID, ev: timeline.Event, _signal?: AbortSignal): Promise<void> {
    const row = newEventRow(ev);
    return this.store.update((st) => {
      st.outbox.set(id.toString(), [...(st.outbox.get(id.toString()) ?? []), row]);
    });
  }

  // prepend は id の溜め置きの先頭に、evs を並びのまま積む。
  prepend(id: agent.ID, evs: readonly timeline.Event[], _signal?: AbortSignal): Promise<void> {
    const rows = evs.map(newEventRow);
    return this.store.update((st) => {
      st.outbox.set(id.toString(), [...rows, ...(st.outbox.get(id.toString()) ?? [])]);
    });
  }

  // list は id の溜め置きを古い順に返す。無ければ空。
  list(id: agent.ID, _signal?: AbortSignal): Promise<timeline.Event[]> {
    return this.store.view((st) =>
      (st.outbox.get(id.toString()) ?? []).map((row) => {
        try {
          return eventToDomain(row);
        } catch (e) {
          throw corrupt(`溜め置き ${id.toString()}`, e);
        }
      }),
    );
  }

  // drop は id の溜め置きを先頭から n 件消す。溜まっている数より多ければ全部消す。
  drop(id: agent.ID, n: number, _signal?: AbortSignal): Promise<void> {
    return this.store.update((st) => {
      const rows = st.outbox.get(id.toString()) ?? [];
      if (n >= rows.length) {
        st.outbox.delete(id.toString());
        return;
      }
      st.outbox.set(id.toString(), rows.slice(Math.max(n, 0)));
    });
  }

  // replace は id の溜め置きを evs に置き換える。
  replace(id: agent.ID, evs: readonly timeline.Event[], _signal?: AbortSignal): Promise<void> {
    const rows = evs.map(newEventRow);
    return this.store.update((st) => {
      if (rows.length === 0) st.outbox.delete(id.toString());
      else st.outbox.set(id.toString(), rows);
    });
  }

  // delete は id の溜め置きを全部消す。無くても投げない。
  delete(id: agent.ID, _signal?: AbortSignal): Promise<void> {
    return this.store.update((st) => {
      st.outbox.delete(id.toString());
    });
  }
}
