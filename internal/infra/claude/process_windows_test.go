package claude

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"

	"github.com/kukv/tsumugi/internal/app/session"
)

// fakeClaudeEnv は、テストの実行ファイルを偽の claude として起動するときの役。
// 役ごとの動き(pid のファイルは作業場所に書く):
//   - stop: child を起動して child.pid に書き、stdin を読まずに眠る
//   - child: sleep を起動して grandchild.pid に書き、眠る
//   - exit: sleep を起動して child.pid に書き、0 で終わる
//   - sleep: 眠る
//
// 起動する子はどれも stdout を受け継ぐ。
const fakeClaudeEnv = "TSUMUGI_FAKE_CLAUDE"

// runFakeClaude は fakeClaudeEnv が付いていれば、その役を務めて終わる。付いていなければ何もしない。
func runFakeClaude() {
	switch os.Getenv(fakeClaudeEnv) {
	case "":
		return
	case "stop":
		spawnFake("child", "child.pid")
		sleepFake()
	case "child":
		spawnFake("sleep", "grandchild.pid")
		sleepFake()
	case "exit":
		spawnFake("sleep", "child.pid")
		os.Exit(0)
	case "sleep":
		sleepFake()
	}
	os.Exit(2)
}

// spawnFake は自分を role の役で、stdout を受け継いで起動し、その pid を作業場所の pidFile に書く。待たない。
func spawnFake(role, pidFile string) {
	exe, err := os.Executable()
	if err != nil {
		os.Exit(3)
	}
	cmd := exec.Command(exe) //nolint:gosec // テストの実行ファイル自身
	cmd.Env = append(os.Environ(), fakeClaudeEnv+"="+role)
	cmd.Stdout = os.Stdout
	if err := cmd.Start(); err != nil {
		os.Exit(4)
	}
	// 読む側が途中までの中身を読まないよう、書いてから名前を付ける
	tmp := pidFile + ".tmp"
	if err := os.WriteFile(tmp, []byte(strconv.Itoa(cmd.Process.Pid)), 0o600); err != nil {
		os.Exit(5)
	}
	if err := os.Rename(tmp, pidFile); err != nil {
		os.Exit(6)
	}
}

func sleepFake() {
	time.Sleep(5 * time.Minute)
	os.Exit(0)
}

// startFakeClaude はテストの実行ファイルを role の役の claude として起動する。
// テストが失敗しても子と孫が残らないよう、Cleanup で pid のファイルにあるプロセスを止める。
func startFakeClaude(t *testing.T, role string) (session.Process, string) {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	o := startOpts(t)
	o.Env = append(o.Env, fakeClaudeEnv+"="+role)
	dir := o.Cwd.String()
	t.Cleanup(func() {
		for _, name := range []string{"child.pid", "grandchild.pid"} {
			if pid, err := readPidFile(filepath.Join(dir, name)); err == nil {
				terminate(pid)
			}
		}
	})
	p, err := (&Adapter{Bin: exe}).Start(t.Context(), o)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = p.Stop(time.Second) })
	return p, dir
}

func readPidFile(path string) (int, error) {
	b, err := os.ReadFile(path) //nolint:gosec // テスト用の一時ディレクトリ
	if err != nil {
		return 0, err
	}
	return strconv.Atoi(strings.TrimSpace(string(b)))
}

// waitPid は pid のファイルができるまで待って読む。
func waitPid(t *testing.T, path string) int {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if pid, err := readPidFile(path); err == nil {
			return pid
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("%s が書かれない", path)
	return 0
}

// ended は pid のプロセスが within のうちに終わるかを返す。もう開けないプロセスは終わったとみなす。
func ended(pid int, within time.Duration) bool {
	h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid)) //nolint:gosec // pid は正の int
	if err != nil {
		return errors.Is(err, windows.ERROR_INVALID_PARAMETER)
	}
	defer func() { _ = windows.CloseHandle(h) }()
	ev, err := windows.WaitForSingleObject(h, uint32(within.Milliseconds()))
	return err == nil && ev == windows.WAIT_OBJECT_0
}

func terminate(pid int) {
	h, err := windows.OpenProcess(windows.PROCESS_TERMINATE, false, uint32(pid)) //nolint:gosec // pid は正の int
	if err != nil {
		return
	}
	_ = windows.TerminateProcess(h, 1)
	_ = windows.CloseHandle(h)
}

// waitClosed は Events() が within のうちに閉じるかを返す。
func waitClosed(p session.Process, within time.Duration) bool {
	timeout := time.After(within)
	for {
		select {
		case _, ok := <-p.Events():
			if !ok {
				return true
			}
		case <-timeout:
			return false
		}
	}
}

func TestProcessStopKillsJob(t *testing.T) {
	// claude → 子 → 孫。どれも stdout を持ったまま眠り、claude は stdin を読まない
	p, dir := startFakeClaude(t, "stop")
	child := waitPid(t, filepath.Join(dir, "child.pid"))
	grandchild := waitPid(t, filepath.Join(dir, "grandchild.pid"))

	if err := p.Stop(200 * time.Millisecond); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	if !ended(child, time.Until(deadline)) {
		t.Fatalf("子のプロセス %d が残っている", child)
	}
	if !ended(grandchild, time.Until(deadline)) {
		t.Fatalf("孫のプロセス %d が残っている", grandchild)
	}
	if !waitClosed(p, time.Until(deadline)) {
		t.Fatal("Stop のあと Events() が閉じない")
	}
}

func TestProcessExitEndsLeftoverChildren(t *testing.T) {
	// claude は stdout を受け継いだ子を残して 0 で終わる
	p, dir := startFakeClaude(t, "exit")
	if !waitClosed(p, 10*time.Second) {
		t.Fatal("claude が終わっても Events() が閉じない")
	}
	child := waitPid(t, filepath.Join(dir, "child.pid"))
	if !ended(child, 2*time.Second) {
		t.Fatalf("残った子のプロセス %d が止まっていない", child)
	}
}
