package outcome_test

import (
	"errors"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/outcome"
)

func TestParseOriginURL(t *testing.T) {
	tests := []struct {
		raw                           string
		wantHost, wantOwner, wantName string
	}{
		{"https://github.com/kukv/tsumugi.git", "github.com", "kukv", "tsumugi"},
		{"https://github.com/kukv/tsumugi", "github.com", "kukv", "tsumugi"},
		{"git@github.com:kukv/tsumugi.git", "github.com", "kukv", "tsumugi"},
		{"ssh://git@ghe.example.com/team/api", "ghe.example.com", "team", "api"},
		{"ssh://git@ghe.example.com:2222/team/api.git", "ghe.example.com", "team", "api"},
		{"https://gitlab.com/group/sub/api.git", "gitlab.com", "group/sub", "api"},
		{"git@gitlab.com:group/sub/api.git", "gitlab.com", "group/sub", "api"},
		{"https://github.com/kukv/tsumugi.git/\n", "github.com", "kukv", "tsumugi"},
	}
	for _, tt := range tests {
		host, owner, name, err := outcome.ParseOriginURL(tt.raw)
		if err != nil || host != tt.wantHost || owner != tt.wantOwner || name != tt.wantName {
			t.Errorf("ParseOriginURL(%q) = %q, %q, %q, %v, want %q, %q, %q",
				tt.raw, host, owner, name, err, tt.wantHost, tt.wantOwner, tt.wantName)
		}
	}
}

func TestParseOriginURLRejects(t *testing.T) {
	for _, raw := range []string{
		"", "/local/path", "../sibling", "file:///local/path", "https://github.com/kukv", "https://github.com/",
		"git@github.com:tsumugi.git", "https://github.com/kukv/.git",
	} {
		if _, _, _, err := outcome.ParseOriginURL(raw); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("ParseOriginURL(%q) err = %v, want ErrValidation", raw, err)
		}
	}
}

func TestRemote(t *testing.T) {
	tests := []struct {
		remote     outcome.Remote
		wantGitHub bool
		wantSlug   string
	}{
		{outcome.NewRemote("github.com", "kukv", "tsumugi", true), true, "github.com/kukv/tsumugi"},
		{outcome.NewRemote("ghe.example.com", "team", "api", true), true, "ghe.example.com/team/api"},
		{outcome.NewRemote("gitlab.com", "group/sub", "api", false), false, "gitlab.com/group/sub/api"},
	}
	for _, tt := range tests {
		if got := tt.remote.IsGitHub(); got != tt.wantGitHub {
			t.Errorf("%s: IsGitHub = %v, want %v", tt.wantSlug, got, tt.wantGitHub)
		}
		if got := tt.remote.Slug(); got != tt.wantSlug {
			t.Errorf("Slug = %q, want %q", got, tt.wantSlug)
		}
	}
}

func TestPresence(t *testing.T) {
	tests := []struct {
		p                          outcome.Presence
		absent, present, notHosted bool
	}{
		{outcome.PresenceAbsent, true, false, false},
		{outcome.PresencePresent, false, true, false},
		{outcome.PresenceNotHosted, false, false, true},
	}
	for _, tt := range tests {
		if tt.p.IsAbsent() != tt.absent || tt.p.IsPresent() != tt.present || tt.p.IsNotHosted() != tt.notHosted {
			t.Errorf("%s: IsAbsent=%v IsPresent=%v IsNotHosted=%v", tt.p, tt.p.IsAbsent(), tt.p.IsPresent(), tt.p.IsNotHosted())
		}
	}
}
