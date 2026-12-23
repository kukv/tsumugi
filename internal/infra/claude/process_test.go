package claude

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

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
	// 最初の initialize の行を読み飛ばし、次の 1 行を読んだら応答を返し、残りの stdin を記録しながら EOF まで待つ
	script := `IFS= read -r _
IFS= read -r line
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

// startWithChild は、子として sleep を起こし、その pid を書いてから 1 行出す偽の CLI を起動する。
// sleep はテストが失敗しても残らないよう、Cleanup でプロセスグループごと kill する。
func startWithChild(t *testing.T, body string) (session.Process, int) {
	t.Helper()
	o := startOpts(t)
	bin := fakeCLI(t, body)
	pidFile := bin + ".pid"
	t.Cleanup(func() {
		if pid, err := readPid(pidFile); err == nil {
			_ = syscall.Kill(-pid, syscall.SIGKILL)
			_ = syscall.Kill(pid, syscall.SIGKILL)
		}
	})
	p, err := (&Adapter{Bin: bin}).Start(t.Context(), o)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = p.Stop(time.Second) })
	select {
	case <-p.Events(): // pid を書き終えた合図
	case <-time.After(5 * time.Second):
		t.Fatal("偽の CLI が始まらない")
	}
	pid, err := readPid(pidFile)
	if err != nil {
		t.Fatal(err)
	}
	return p, pid
}

func readPid(path string) (int, error) {
	b, err := os.ReadFile(path) //nolint:gosec // テスト用の一時ディレクトリ
	if err != nil {
		return 0, err
	}
	return strconv.Atoi(strings.TrimSpace(string(b)))
}

// waitGone は pid のプロセスが居なくなるまで待つ。親が居なくなった子は launchd が回収するまで少し残る。
func waitGone(t *testing.T, pid int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if err := syscall.Kill(pid, 0); errors.Is(err, syscall.ESRCH) {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("子のプロセス %d が残っている", pid)
}

func TestProcessStopKillsChildren(t *testing.T) {
	// stdout を受け継いだ子を残したまま、stdin の EOF で自分だけ終わる
	p, child := startWithChild(t, `sleep 300 &
echo $! > "$0.pid"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
cat > /dev/null
`)
	start := time.Now()
	if err := p.Stop(5 * time.Second); err != nil {
		t.Fatal(err)
	}
	if d := time.Since(start); d > 6*time.Second {
		t.Fatalf("Stop に時間がかかりすぎ: %v", d)
	}
	waitGone(t, child)
	drain(t, p)
}

func TestProcessEventsCloseWhenGrandchildHoldsStdout(t *testing.T) {
	// set -m で子を別のプロセスグループに逃がす。グループごと kill しても stdout が閉じない
	p, child := startWithChild(t, `set -m
sleep 300 &
echo $! > "$0.pid"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
exit 0
`)
	done := make(chan struct{})
	go func() {
		defer close(done)
		for range p.Events() {
		}
	}()
	select {
	case <-done:
	case <-time.After(8 * time.Second):
		t.Fatal("孫が stdout を持ったままだと Events() が閉じない")
	}
	if err := syscall.Kill(child, 0); err != nil {
		t.Fatalf("前提: 別のグループの孫は生きているはず: %v", err)
	}
}

// waitCommands は Commands() が閉じるまで読み、届いた一覧を順に返す。閉じなければ失敗にする。
func waitCommands(t *testing.T, p session.Process) [][]command.Command {
	t.Helper()
	var got [][]command.Command
	timeout := time.After(10 * time.Second)
	for {
		select {
		case cmds, ok := <-p.Commands():
			if !ok {
				return got
			}
			got = append(got, cmds)
		case <-timeout:
			t.Fatalf("Commands() が閉じない: %+v", got)
		}
	}
}

func TestProcessSendsInitializeAndYieldsCommands(t *testing.T) {
	resp, err := filepath.Abs(filepath.Join("testdata", "initialize.json"))
	if err != nil {
		t.Fatal(err)
	}
	want := strings.TrimSuffix(string(EncodeInitialize()), "\n")
	// 最初の行が initialize なら返事を 2 回書いて終わる(2 回目は捨てられるはず)
	p, _ := startFake(t, `IFS= read -r line
if [ "$line" = '`+want+`' ]; then
  cat '`+resp+`'
  cat '`+resp+`'
fi
`)
	got := waitCommands(t, p)
	if len(got) != 1 {
		t.Fatalf("一覧は 1 回だけ届くはず: %+v", got)
	}
	want3 := []command.Command{
		{Name: "compact", Description: "Clear conversation history but keep a summary in context", ArgumentHint: "<optional custom summarization instructions>"},
		{Name: "review-skill", Description: "Review the current change"},
		{Name: "tsumugi:agent-rules", Description: "エージェントの進め方"},
	}
	if !slices.Equal(got[0], want3) {
		t.Fatalf("got %+v, want %+v", got[0], want3)
	}
}

func TestProcessCommandsClosesWithoutResponse(t *testing.T) {
	p, _ := startFake(t, "exit 0\n")
	if got := waitCommands(t, p); len(got) != 0 {
		t.Fatalf("返事が無ければ何も流さないはず: %+v", got)
	}
}
