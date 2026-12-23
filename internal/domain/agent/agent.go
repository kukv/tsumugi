// Package agent は worktree ごとに動くエージェントの値と集約を定義する。
package agent

import (
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

type ID uuid.UUID

// NewID は UUIDv7 の ID を採番する。
func NewID() ID { return ID(uuid.Must(uuid.NewV7())) }

func ParseID(raw string) (ID, error) {
	u, err := uuid.Parse(raw)
	if err != nil {
		return ID{}, fmt.Errorf("%w: エージェントの ID %q が正しくありません", domain.ErrValidation, raw)
	}
	return ID(u), nil
}

func (id ID) String() string { return uuid.UUID(id).String() }

// IssuedAt は UUIDv7 に入っている採番の時刻(ミリ秒まで)を返す。
func (id ID) IssuedAt() time.Time { return time.Unix(uuid.UUID(id).Time().UnixTime()) }

// Name はエージェント名。[A-Za-z0-9._-]+。
type Name struct {
	value string
}

func NewName(raw string) (Name, error) {
	if raw == "" {
		return Name{}, fmt.Errorf("%w: エージェントの名前が空です", domain.ErrValidation)
	}
	for _, r := range raw {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '.', r == '_', r == '-':
		default:
			return Name{}, fmt.Errorf("%w: エージェントの名前 %q は使えません", domain.ErrValidation, raw)
		}
	}
	return Name{value: raw}, nil
}

func (n Name) String() string { return n.value }

// SessionID は claude CLI が振るセッション ID。ゼロ値は「まだ無い」。
type SessionID struct {
	value string
}

func NewSessionID(raw string) (SessionID, error) {
	if raw == "" {
		return SessionID{}, fmt.Errorf("%w: セッションの ID が空です", domain.ErrValidation)
	}
	return SessionID{value: raw}, nil
}

func (s SessionID) String() string { return s.value }
func (s SessionID) IsZero() bool   { return s.value == "" }

// Status はエージェントの状態。
type Status string

const (
	StatusStopped  Status = "stopped"
	StatusStarting Status = "starting"
	StatusIdle     Status = "idle"
	StatusWorking  Status = "working"
	StatusWaiting  Status = "waiting"
	StatusTerminal Status = "terminal"
)

func ParseStatus(raw string) (Status, error) {
	switch s := Status(raw); s {
	case StatusStopped, StatusStarting, StatusIdle, StatusWorking, StatusWaiting, StatusTerminal:
		return s, nil
	}
	return "", fmt.Errorf("%w: エージェントの状態 %q が正しくありません", domain.ErrValidation, raw)
}

func (s Status) IsStopped() bool  { return s == StatusStopped }
func (s Status) IsStarting() bool { return s == StatusStarting }
func (s Status) IsIdle() bool     { return s == StatusIdle }
func (s Status) IsWorking() bool  { return s == StatusWorking }
func (s Status) IsWaiting() bool  { return s == StatusWaiting }
func (s Status) IsTerminal() bool { return s == StatusTerminal }

// IsRunning は claude のプロセスが動いている状態(starting, idle, working, waiting)かを返す。
func (s Status) IsRunning() bool {
	return s.IsStarting() || s.IsIdle() || s.IsWorking() || s.IsWaiting()
}

// CanSend は画面からメッセージを送れる状態(terminal 以外)かを返す。
func (s Status) CanSend() bool { return !s.IsTerminal() }

// Role はエージェントの役割。
type Role string

const (
	RoleAgent        Role = "agent"
	RoleOrchestrator Role = "orchestrator"
)

// ParseRole は保存された役割を検証して戻す。空は RoleAgent（役割を持たない前段の state.json のため）。
func ParseRole(raw string) (Role, error) {
	switch r := Role(raw); r {
	case "":
		return RoleAgent, nil
	case RoleAgent, RoleOrchestrator:
		return r, nil
	}
	return "", fmt.Errorf("%w: エージェントの役割 %q が正しくありません", domain.ErrValidation, raw)
}

func (r Role) IsAgent() bool        { return r == RoleAgent }
func (r Role) IsOrchestrator() bool { return r == RoleOrchestrator }

// Agent は 1 つの worktree で動くエージェント。
type Agent struct {
	ID       ID
	Role     Role
	Name     Name
	Repo     repo.Path
	RepoDir  fspath.Abs // リポジトリの本体
	Worktree fspath.Abs
	Branch   branch.Name
	Base     branch.Name // デフォルトブランチ

	session SessionID
	// InTerminal は、利用者がターミナルで開いたままか。アプリを起動し直しても、同じセッションを二重に動かさないために残す。
	InTerminal bool
}

func New(id ID, name Name, r repo.Path, repoDir, worktree fspath.Abs, br, base branch.Name) Agent {
	return Agent{ID: id, Role: RoleAgent, Name: name, Repo: r, RepoDir: repoDir, Worktree: worktree, Branch: br, Base: base}
}

// OrchestratorName はオーケストレーターの名前。timeline.FromOrchestrator と同じ文字列。
func OrchestratorName() Name { return Name{value: timeline.FromOrchestrator} }

// NewOrchestrator はタスクのディレクトリで動くオーケストレーターを作る。リポとブランチは持たない。
func NewOrchestrator(id ID, taskDir fspath.Abs) Agent {
	return Agent{ID: id, Role: RoleOrchestrator, Name: OrchestratorName(), Worktree: taskDir}
}

// Session はセッション ID があればそれと true を返す。
func (a Agent) Session() (SessionID, bool) {
	return a.session, !a.session.IsZero()
}

// WithSession はセッション ID を持つコピーを返す。元の値は変えない。
func (a Agent) WithSession(s SessionID) Agent {
	a.session = s
	return a
}

// WithTerminal は、ターミナルで開いているかを in にしたコピーを返す。
func (a Agent) WithTerminal(in bool) Agent {
	a.InTerminal = in
	return a
}
