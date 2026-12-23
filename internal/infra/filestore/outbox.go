package filestore

import (
	"context"
	"slices"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

var _ session.Outbox = (*OutboxRepository)(nil)

// OutboxRepository は宛先のエージェントにまだ流していないメッセージを state.json の outbox に溜める。
type OutboxRepository struct {
	store *Store
}

// Push は id の溜め置きの末尾に ev を積む。
func (r *OutboxRepository) Push(_ context.Context, id agent.ID, ev timeline.Event) error {
	row := newEventRow(ev)
	return r.store.update(func(st *stateRow) {
		if st.Outbox == nil {
			st.Outbox = map[string][]eventRow{}
		}
		st.Outbox[id.String()] = append(st.Outbox[id.String()], row)
	})
}

// Prepend は id の溜め置きの先頭に、evs を並びのまま積む。
func (r *OutboxRepository) Prepend(_ context.Context, id agent.ID, evs []timeline.Event) error {
	rows := make([]eventRow, 0, len(evs))
	for _, ev := range evs {
		rows = append(rows, newEventRow(ev))
	}
	return r.store.update(func(st *stateRow) {
		if st.Outbox == nil {
			st.Outbox = map[string][]eventRow{}
		}
		st.Outbox[id.String()] = slices.Concat(rows, st.Outbox[id.String()])
	})
}

// List は id の溜め置きを古い順に返す。無ければ空。
func (r *OutboxRepository) List(_ context.Context, id agent.ID) ([]timeline.Event, error) {
	out := []timeline.Event{}
	err := r.store.view(func(st stateRow) error {
		for _, row := range st.Outbox[id.String()] {
			ev, err := row.toDomain()
			if err != nil {
				return corrupt("溜め置き "+id.String(), err)
			}
			out = append(out, ev)
		}
		return nil
	})
	return out, err
}

// Drop は id の溜め置きを先頭から n 件消す。溜まっている数より多ければ全部消す。
func (r *OutboxRepository) Drop(_ context.Context, id agent.ID, n int) error {
	return r.store.update(func(st *stateRow) {
		rows := st.Outbox[id.String()]
		if n >= len(rows) {
			delete(st.Outbox, id.String())
			return
		}
		// 元の状態と配列を共有したまま並べ替えないよう、切り出すだけにする(保存に失敗したら元に戻すため)。
		st.Outbox[id.String()] = rows[max(n, 0):]
	})
}

// Delete は id の溜め置きを全部消す。無くてもエラーにしない。
func (r *OutboxRepository) Delete(_ context.Context, id agent.ID) error {
	return r.store.update(func(st *stateRow) { delete(st.Outbox, id.String()) })
}
