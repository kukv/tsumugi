package claude

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// 録画(testdata/*.jsonl)は record_test.go で本物の claude から録ったもの。
// 録画を作るときにも同じ check* で確かめてから保存する。

func loadFixture(t *testing.T, name string) []timeline.Event {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", name+".jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	return parseAll(t, raw)
}

// parseAll は全行を ParseLine し、どの行もエラーにならないことを確かめる。
func parseAll(t *testing.T, raw []byte) []timeline.Event {
	t.Helper()
	var evs []timeline.Event
	for i, line := range bytes.Split(raw, []byte("\n")) {
		if len(bytes.TrimSpace(line)) == 0 {
			continue
		}
		got, err := ParseLine(line)
		if err != nil {
			t.Fatalf("%d 行目: %v", i+1, err)
		}
		evs = append(evs, got...)
	}
	return evs
}

func count(evs []timeline.Event, match func(timeline.Event) bool) int {
	n := 0
	for _, ev := range evs {
		if match(ev) {
			n++
		}
	}
	return n
}

func isTurnEnd(ev timeline.Event) bool { return ev.Kind.IsTurnEnd() }

func checkChat(t *testing.T, evs []timeline.Event) {
	t.Helper()
	if n := count(evs, func(ev timeline.Event) bool { return ev.Kind.IsSession() }); n < 1 {
		t.Errorf("KindSession が無い")
	}
	if n := count(evs, isTurnEnd); n != 2 {
		t.Errorf("KindTurnEnd = %d, want 2", n)
	}
	if n := count(evs, func(ev timeline.Event) bool { return ev.Kind.IsToolUse() && ev.ToolName == "Bash" }); n < 1 {
		t.Errorf("Bash の tool_use が無い")
	}
}

func checkPermission(t *testing.T, evs []timeline.Event) {
	t.Helper()
	var perms []int
	for i, ev := range evs {
		if ev.Kind.IsPermission() {
			perms = append(perms, i)
		}
	}
	if len(perms) != 2 {
		t.Fatalf("KindPermission = %d, want 2", len(perms))
	}
	// 1 回目(許可)と 2 回目(拒否)のあいだに成功した結果、2 回目のあとに失敗した結果がある
	between := evs[perms[0]:perms[1]]
	if count(between, func(ev timeline.Event) bool { return ev.Kind.IsToolResult() && !ev.IsError }) < 1 {
		t.Errorf("許可のあとに IsError でない tool_result が無い")
	}
	if count(evs[perms[1]:], func(ev timeline.Event) bool { return ev.Kind.IsToolResult() && ev.IsError }) < 1 {
		t.Errorf("拒否のあとに IsError の tool_result が無い")
	}
}

func checkInterrupt(t *testing.T, evs []timeline.Event) {
	t.Helper()
	var ends []timeline.Event
	for _, ev := range evs {
		if ev.Kind.IsTurnEnd() {
			ends = append(ends, ev)
		}
	}
	if len(ends) != 2 {
		t.Fatalf("KindTurnEnd = %d, want 2", len(ends))
	}
	// 中断したターンは error_during_execution で終わる
	if !ends[0].IsError {
		t.Errorf("中断したターンの KindTurnEnd が IsError でない: %+v", ends[0])
	}
}

func checkHookDeny(t *testing.T, evs []timeline.Event) {
	t.Helper()
	// "Launching skill: tsumugi:agent-rules" のような成功した結果は数えない
	if n := count(evs, func(ev timeline.Event) bool {
		return ev.Kind.IsToolResult() && ev.IsError && strings.Contains(ev.Output, "tsumugi:")
	}); n != 2 {
		t.Errorf(`"tsumugi:" を含む失敗の tool_result = %d, want 2`, n)
	}
}

func TestFixtureChat(t *testing.T)       { checkChat(t, loadFixture(t, "chat")) }
func TestFixturePermission(t *testing.T) { checkPermission(t, loadFixture(t, "permission")) }
func TestFixtureInterrupt(t *testing.T)  { checkInterrupt(t, loadFixture(t, "interrupt")) }
func TestFixtureHookDeny(t *testing.T)   { checkHookDeny(t, loadFixture(t, "hook-deny")) }
