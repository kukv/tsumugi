package claude

import (
	"fmt"
	"os/exec"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

// prepareGroup は Windows では何もしない。まとめるのは起動の直後に attachGroup が作る Job Object。
func prepareGroup(*exec.Cmd) {}

// attachGroup は Job Object を作り、起動した claude を入れる。claude の子と孫も同じ Job に入る。
// Job には JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE を付け、tsumugi が落ちてハンドルが閉じても子が残らないようにする。
// Start から AssignProcessToJobObject までの短い隙間に起動された子は、Job の外に出うる
// (npm で入れた claude.cmd では cmd.exe が node を起動するので、node がこの隙間に作られると Job に入らない)。
func attachGroup(cmd *exec.Cmd) (procGroup, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, fmt.Errorf("claude をまとめる Job Object を作れません: %w", err)
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{
		BasicLimitInformation: windows.JOBOBJECT_BASIC_LIMIT_INFORMATION{LimitFlags: windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE},
	}
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err != nil { //nolint:gosec // SetInformationJobObject は構造体のポインタと大きさで受ける
		_ = windows.CloseHandle(job)
		return nil, fmt.Errorf("claude をまとめる Job Object を設定できません: %w", err)
	}
	proc, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(cmd.Process.Pid)) //nolint:gosec // pid は正の int
	if err != nil {
		_ = windows.CloseHandle(job)
		return nil, fmt.Errorf("claude のプロセスを開けません: %w", err)
	}
	defer func() { _ = windows.CloseHandle(proc) }()
	if err := windows.AssignProcessToJobObject(job, proc); err != nil {
		_ = windows.CloseHandle(job)
		return nil, fmt.Errorf("claude を Job Object に入れられません: %w", err)
	}
	return &jobGroup{job: job}, nil
}

// jobGroup は claude とその子孫が入った Job Object。
// kill(Stop の goroutine)と end(run の goroutine)が同時に呼ばれても、閉じたハンドルを使わないよう mu で守る。
type jobGroup struct {
	mu     sync.Mutex
	job    windows.Handle
	closed bool
}

// kill は Job の中のプロセスをすべて止める。もう閉じていれば何もしない。
func (g *jobGroup) kill() error {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed {
		return nil
	}
	return windows.TerminateJobObject(g.job, 1)
}

// end は claude が終わったあとに残った子を止め、Job のハンドルを閉じる。2 回目からは何もしない。
func (g *jobGroup) end() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed {
		return
	}
	g.closed = true
	_ = windows.TerminateJobObject(g.job, 1)
	_ = windows.CloseHandle(g.job)
}
