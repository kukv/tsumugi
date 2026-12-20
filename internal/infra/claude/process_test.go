package claude

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

var _ session.Adapter = (*Adapter)(nil)

// collect は readLines を最後まで流し、届いたイベントを返す。
func collect(t *testing.T, input string) []timeline.Event {
	t.Helper()
	out := make(chan timeline.Event, 16)
	var raw bytes.Buffer
	readLines(strings.NewReader(input), out, &raw)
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

// fakeCLI は Bin に渡すシェルスクリプトを置く。
func fakeCLI(t *testing.T, body string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "claude")
	if err := os.WriteFile(p, []byte("#!/bin/sh\n"+body), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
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

func startFake(t *testing.T, body string) (session.Process, session.StartOptions) {
	t.Helper()
	o := startOpts(t)
	a := &Adapter{Bin: fakeCLI(t, body)}
	p, err := a.Start(t.Context(), o)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = p.Stop(time.Second) })
	return p, o
}

// drain は Events() が閉じるまで読む。閉じなければ失敗にする。
func drain(t *testing.T, p session.Process) []timeline.Event {
	t.Helper()
	var evs []timeline.Event
	timeout := time.After(10 * time.Second)
	for {
		select {
		case ev, ok := <-p.Events():
			if !ok {
				return evs
			}
			evs = append(evs, ev)
		case <-timeout:
			t.Fatalf("Events() が閉じない: %+v", evs)
		}
	}
}

func TestProcessWithFakeCLI(t *testing.T) {
	// 1 行読んだら応答を返し、残りの stdin を記録しながら EOF まで待つ
	script := `IFS= read -r line
printf '%s\n' "$line" > "$0.in"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
echo "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"$(pwd -P) $TSUMUGI_FAKE\"}]}}"
echo '{"type":"result","subtype":"success","result":"done","session_id":"s1"}'
cat >> "$0.in"
`
	o := startOpts(t)
	bin := fakeCLI(t, script)
	p, err := (&Adapter{Bin: bin}).Start(t.Context(), o)
	if err != nil {
		t.Fatal(err)
	}
	if err := p.SendUser("こんにちは"); err != nil {
		t.Fatal(err)
	}

	var got []timeline.Event
	for ev := range p.Events() {
		got = append(got, ev)
		if ev.Kind.IsTurnEnd() {
			break
		}
	}
	if len(got) != 3 || !got[0].Kind.IsSession() || got[0].SessionID != "s1" || !got[1].Kind.IsMessage() || !got[2].Kind.IsTurnEnd() {
		t.Fatalf("session, message, turn_end のはず: %+v", got)
	}
	if want := o.Cwd.String() + " env-ok"; got[1].Text != want {
		t.Fatalf("作業場所と環境変数が渡っていない: %q, want %q", got[1].Text, want)
	}

	if err := p.Stop(5 * time.Second); err != nil {
		t.Fatal(err)
	}
	if rest := drain(t, p); len(rest) != 0 {
		t.Fatalf("正常に止めたあとにイベントが出た: %+v", rest)
	}
	in, err := os.ReadFile(bin + ".in")
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(in)), "\n")
	if len(lines) != 2 || lines[0]+"\n" != string(EncodeUser("こんにちは")) || lines[1]+"\n" != string(EncodeInterrupt("int-1")) {
		t.Fatalf("stdin に届いた行: %q", lines)
	}
	// 終わったプロセスを止めてもエラーにしない
	if err := p.Stop(time.Second); err != nil {
		t.Fatalf("2 回目の Stop: %v", err)
	}
}

func TestProcessExitCodeBecomesError(t *testing.T) {
	p, _ := startFake(t, "echo boom >&2\nexit 3\n")
	evs := drain(t, p)
	if len(evs) == 0 {
		t.Fatal("イベントが無い")
	}
	last := evs[len(evs)-1]
	if !last.Kind.IsError() || !strings.Contains(last.Text, "3") || !strings.Contains(last.Text, "boom") {
		t.Fatalf("最後はコードと stderr を含むエラーのはず: %+v", last)
	}
}

func TestProcessStopKillsAfterTimeout(t *testing.T) {
	// 中断も stdin の EOF も無視して居座る
	p, _ := startFake(t, "trap '' INT TERM\ncat > /dev/null\nwhile :; do sleep 1; done\n")
	start := time.Now()
	if err := p.Stop(300 * time.Millisecond); err != nil {
		t.Fatal(err)
	}
	if d := time.Since(start); d > 5*time.Second {
		t.Fatalf("kill まで時間がかかりすぎ: %v", d)
	}
	if evs := drain(t, p); len(evs) != 0 {
		t.Fatalf("Stop で kill したときはエラーを出さない: %+v", evs)
	}
}

func TestProcessStopWhenStdinIsFull(t *testing.T) {
	// stdin を読まない子。大きな SendUser が途中で詰まり、stdin の mutex を握ったままになる
	p, _ := startFake(t, "trap '' INT TERM\nwhile :; do sleep 1; done\n")
	sent := make(chan error, 1)
	go func() { sent <- p.SendUser(strings.Repeat("a", 1<<20)) }()
	time.Sleep(200 * time.Millisecond)

	stopped := make(chan error, 1)
	go func() { stopped <- p.Stop(300 * time.Millisecond) }()
	select {
	case err := <-stopped:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("stdin が詰まっていると Stop が終わらない")
	}
	if err := <-sent; err == nil {
		t.Fatal("kill したあとの書き込みはエラーになるはず")
	}
	drain(t, p)
}
