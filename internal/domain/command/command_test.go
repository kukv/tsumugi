package command_test

import (
	"slices"
	"testing"

	"github.com/kukv/tsumugi/internal/domain/command"
)

func named(names ...string) []command.Command {
	cmds := make([]command.Command, 0, len(names))
	for _, n := range names {
		cmds = append(cmds, command.Command{Name: n})
	}
	return cmds
}

func TestUsableDropsScreenOnly(t *testing.T) {
	got := command.Usable(named("doctor", "compact", "color", "focus", "superpowers:brainstorming", "reload-plugins", "plugin:doctor"))
	want := named("compact", "superpowers:brainstorming", "plugin:doctor")
	if !slices.Equal(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}
	if got := command.Usable(named("doctor")); got == nil || len(got) != 0 {
		t.Fatalf("0 件でも非 nil のはず: %#v", got)
	}
}

func TestPrefer(t *testing.T) {
	own, fallback := named("compact"), named("clear", "review")
	if got := command.Prefer(own, fallback); !slices.Equal(got, own) {
		t.Fatalf("own があれば own: %+v", got)
	}
	if got := command.Prefer(nil, fallback); !slices.Equal(got, fallback) {
		t.Fatalf("own が空なら fallback: %+v", got)
	}
	if got := command.Prefer(nil, nil); got == nil || len(got) != 0 {
		t.Fatalf("両方空なら非 nil の空: %#v", got)
	}
}
