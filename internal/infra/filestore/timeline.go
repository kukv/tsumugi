package filestore

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

var _ session.TimelineRepository = (*TimelineRepository)(nil)

// eventRow は events/<agent>.jsonl の 1 行。
type eventRow struct {
	Kind      string            `json:"kind"`
	At        time.Time         `json:"at"`
	Role      string            `json:"role,omitempty"`
	Text      string            `json:"text,omitempty"`
	From      string            `json:"from,omitempty"`
	To        string            `json:"to,omitempty"`
	SessionID string            `json:"sessionId,omitempty"`
	ToolUseID string            `json:"toolUseId,omitempty"`
	ToolName  string            `json:"toolName,omitempty"`
	Input     json.RawMessage   `json:"input,omitempty"`
	Output    string            `json:"output,omitempty"`
	IsError   bool              `json:"isError,omitempty"`
	RequestID string            `json:"requestId,omitempty"`
	Outcome   string            `json:"outcome,omitempty"`
	Answers   map[string]string `json:"answers,omitempty"`
}

func newEventRow(ev timeline.Event) eventRow {
	return eventRow{
		Kind:      string(ev.Kind),
		At:        ev.At,
		Role:      string(ev.Role),
		Text:      ev.Text,
		From:      ev.From,
		To:        ev.To,
		SessionID: ev.SessionID,
		ToolUseID: ev.ToolUseID,
		ToolName:  ev.ToolName,
		Input:     ev.Input,
		Output:    ev.Output,
		IsError:   ev.IsError,
		RequestID: ev.RequestID,
		Outcome:   string(ev.Outcome),
		Answers:   ev.Answers,
	}
}

// toDomain は Role と Outcome が空のときは空のまま戻す(message / permission_resolved 以外では使わない)。
func (r eventRow) toDomain() (timeline.Event, error) {
	kind, err := timeline.ParseKind(r.Kind)
	if err != nil {
		return timeline.Event{}, err
	}
	ev := timeline.Event{
		Kind:      kind,
		At:        r.At,
		Text:      r.Text,
		From:      r.From,
		To:        r.To,
		SessionID: r.SessionID,
		ToolUseID: r.ToolUseID,
		ToolName:  r.ToolName,
		Input:     r.Input,
		Output:    r.Output,
		IsError:   r.IsError,
		RequestID: r.RequestID,
		Answers:   r.Answers,
	}
	if r.Role != "" {
		if ev.Role, err = timeline.ParseRole(r.Role); err != nil {
			return timeline.Event{}, err
		}
	}
	if r.Outcome != "" {
		if ev.Outcome, err = timeline.ParseOutcome(r.Outcome); err != nil {
			return timeline.Event{}, err
		}
	}
	return ev, nil
}

// TimelineRepository は app/session.TimelineRepository の実装。
type TimelineRepository struct {
	store *Store
}

func (r *TimelineRepository) path(id agent.ID) string {
	return r.store.dir.Join("events", id.String()+".jsonl").String()
}

func (r *TimelineRepository) Append(_ context.Context, id agent.ID, ev timeline.Event) error {
	b, err := json.Marshal(newEventRow(ev))
	if err != nil {
		return err
	}
	r.store.mu.Lock()
	defer r.store.mu.Unlock()
	if err := os.MkdirAll(r.store.dir.Join("events").String(), dirPerm); err != nil {
		return fmt.Errorf("events を作れません: %w", err)
	}
	f, err := os.OpenFile(r.path(id), os.O_APPEND|os.O_CREATE|os.O_RDWR, filePerm)
	if err != nil {
		return fmt.Errorf("記録を開けません: %w", err)
	}
	// 途中で切れた最終行(末尾が改行でない)の後ろに続けて書くと、新しい行まで壊れる。
	if fi, err := f.Stat(); err == nil && fi.Size() > 0 {
		last := make([]byte, 1)
		if _, err := f.ReadAt(last, fi.Size()-1); err == nil && last[0] != '\n' {
			b = append([]byte{'\n'}, b...)
		}
	}
	if _, err := f.Write(append(b, '\n')); err != nil {
		_ = f.Close()
		return fmt.Errorf("記録を書けません: %w", err)
	}
	return f.Close()
}

// List は記録を古い順に返す。JSON として読めない行(途中で切れた最終行など)は読み飛ばす。
// JSON として読めても検証に通らない行はエラーにする。
func (r *TimelineRepository) List(_ context.Context, id agent.ID) ([]timeline.Event, error) {
	r.store.mu.Lock()
	defer r.store.mu.Unlock()
	f, err := os.Open(r.path(id))
	if errors.Is(err, os.ErrNotExist) {
		return []timeline.Event{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("記録を開けません: %w", err)
	}
	defer func() { _ = f.Close() }()
	out := []timeline.Event{}
	rd := bufio.NewReader(f)
	for {
		line, readErr := rd.ReadBytes('\n')
		if len(line) > 0 {
			var row eventRow
			if json.Unmarshal(line, &row) == nil {
				ev, err := row.toDomain()
				if err != nil {
					return nil, fmt.Errorf("記録 %s が壊れています: %v", id, err)
				}
				out = append(out, ev)
			}
		}
		if readErr != nil {
			break
		}
	}
	return out, nil
}

func (r *TimelineRepository) Delete(_ context.Context, id agent.ID) error {
	r.store.mu.Lock()
	defer r.store.mu.Unlock()
	if err := os.Remove(r.path(id)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("記録を消せません: %w", err)
	}
	return nil
}
