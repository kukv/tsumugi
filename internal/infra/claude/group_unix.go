//go:build !windows

package claude

import (
	"errors"
	"os/exec"
	"syscall"
	"time"
)

// groupGrace は終了後に、残った子へ SIGTERM を送ってから SIGKILL を送るまでの猶予。
const groupGrace = time.Second

// prepareGroup は、子(MCP サーバーや道具のコマンド)も一緒に止められるよう、プロセスグループを分ける。
func prepareGroup(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

// attachGroup は起動した claude のプロセスグループを返す。グループは prepareGroup で起動と同時にできている。
func attachGroup(cmd *exec.Cmd) (procGroup, error) {
	return unixGroup{pgid: cmd.Process.Pid}, nil
}

// unixGroup は claude が作ったプロセスグループ。
type unixGroup struct{ pgid int }

func (g unixGroup) kill() error { return g.signal(syscall.SIGKILL) }

// end は claude が終わったあとに残った子を、SIGTERM → 猶予 → SIGKILL の順で止める。
// claude の pid はもう回収済みだが、グループに誰か残っているあいだはグループの ID は使い回されない。
func (g unixGroup) end() {
	if err := g.signal(syscall.SIGTERM); err != nil {
		return
	}
	deadline := time.Now().Add(groupGrace)
	for time.Now().Before(deadline) {
		if errors.Is(syscall.Kill(-g.pgid, 0), syscall.ESRCH) {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	_ = g.signal(syscall.SIGKILL)
}

// signal はグループ全体に sig を送る。もう誰もいなければ何もしない。
func (g unixGroup) signal(sig syscall.Signal) error {
	if err := syscall.Kill(-g.pgid, sig); err != nil && !errors.Is(err, syscall.ESRCH) {
		return err
	}
	return nil
}
