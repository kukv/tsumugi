package claude

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain/command"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

var _ session.Adapter = (*Adapter)(nil)

// collect は readLines を最後まで流し、届いたイベントを返す。
func collect(t *testing.T, input string) []timeline.Event {
	t.Helper()
	out := make(chan timeline.Event, 16)
	var raw bytes.Buffer
	readLines(strings.NewReader(input), out, make(chan []command.Command, 1), &raw)
	close(out)
	var evs []timeline.Event
	for ev := range out {
		evs = append(evs, ev)
	}
	return evs
}

func TestReadLinesLongLine(t *testing.T) {
	text := strings.Repeat("あ", 1<<20/3+1) // 1MB を超える
	body, err := json.Marshal(map[string]any{
		"type":    "assistant",
		"message": map[string]any{"content": []map[string]any{{"type": "text", "text": text}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	input := string(body) + "\n" + `{"type":"result","subtype":"success","result":"ok","session_id":"s1"}` + "\n"
	evs := collect(t, input)
	if len(evs) != 2 {
		t.Fatalf("2 イベントのはず: %d", len(evs))
	}
	if !evs[0].Kind.IsMessage() || evs[0].Text != text {
		t.Fatalf("長い行の Text が欠けている: kind=%s len=%d", evs[0].Kind, len(evs[0].Text))
	}
	if !evs[1].Kind.IsTurnEnd() {
		t.Fatalf("evs[1] = %+v", evs[1])
	}
}

func TestReadLinesBrokenLineContinues(t *testing.T) {
	// 壊れた行、空行、末尾に改行のない最後の行
	input := `{"type":` + "\n\n" + `{"type":"result","subtype":"success","result":"ok","session_id":"s1"}`
	evs := collect(t, input)
	if len(evs) != 2 || !evs[0].Kind.IsError() || !evs[1].Kind.IsTurnEnd() {
		t.Fatalf("壊れた行はエラーにして読み続けるはず: %+v", evs)
	}
}

func startOpts(t *testing.T) session.StartOptions {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cwd, err := fspath.NewAbs(dir)
	if err != nil {
		t.Fatal(err)
	}
	return session.StartOptions{Cwd: cwd, Env: []string{"TSUMUGI_FAKE=env-ok"}}
}
