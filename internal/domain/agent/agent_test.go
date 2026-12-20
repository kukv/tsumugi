package agent_test

import (
	"errors"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
)

func TestAgentSession(t *testing.T) {
	name, _ := agent.NewName("tsumugi")
	r, _ := repo.NewPath("github.com/kukv/tsumugi")
	dir, _ := fspath.NewAbs("/r")
	br, _ := branch.NewName("fix")
	base, _ := branch.NewName("main")
	a := agent.New(agent.NewID(), name, r, dir, dir.Join("wt"), br, base)
	if _, ok := a.Session(); ok {
		t.Fatal("New 直後にセッションがある")
	}
	s, err := agent.NewSessionID("abc")
	if err != nil {
		t.Fatal(err)
	}
	b := a.WithSession(s)
	if got, ok := b.Session(); !ok || got != s {
		t.Fatalf("WithSession 後: %v, %v", got, ok)
	}
	if _, ok := a.Session(); ok {
		t.Fatal("元の Agent が書き換わった")
	}
}

func TestAgentValidation(t *testing.T) {
	if _, err := agent.NewSessionID(""); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("空のセッション ID: %v", err)
	}
	for _, raw := range []string{"", "a b", "a/b"} {
		if _, err := agent.NewName(raw); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("NewName(%q): %v", raw, err)
		}
	}
	if _, err := agent.ParseStatus("bogus"); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("ParseStatus: %v", err)
	}
	if _, err := agent.ParseID("x"); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("ParseID: %v", err)
	}
}

func TestStatusPredicates(t *testing.T) {
	cases := []struct {
		s           agent.Status
		running, ok bool
	}{
		{agent.StatusStopped, false, true},
		{agent.StatusStarting, true, true},
		{agent.StatusIdle, true, true},
		{agent.StatusWorking, true, true},
		{agent.StatusWaiting, true, true},
		{agent.StatusTerminal, false, false},
	}
	for _, c := range cases {
		if c.s.IsRunning() != c.running || c.s.CanSend() != c.ok {
			t.Errorf("%s: IsRunning=%v CanSend=%v", c.s, c.s.IsRunning(), c.s.CanSend())
		}
		if p, err := agent.ParseStatus(string(c.s)); err != nil || p != c.s {
			t.Errorf("ParseStatus(%q) = %v, %v", c.s, p, err)
		}
	}
}
