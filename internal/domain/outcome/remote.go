package outcome

import (
	"fmt"
	"net/url"
	"strings"

	"github.com/kukv/tsumugi/internal/domain"
)

// Remote はリポジトリの origin の置き場所と、それが GitHub のリポジトリか。
type Remote struct {
	host, owner, name string
	github            bool
}

func NewRemote(host, owner, name string, github bool) Remote {
	return Remote{host: host, owner: owner, name: name, github: github}
}

// IsGitHub は gh で PR を扱えるリポジトリかを返す。
func (r Remote) IsGitHub() bool { return r.github }

// Slug は gh の -R に渡す host/owner/name。
func (r Remote) Slug() string { return r.host + "/" + r.owner + "/" + r.name }

// ParseOriginURL は origin の URL(https://host/owner/name(.git)、git@host:owner/name(.git)、
// ssh://git@host/owner/name(.git))から host と owner、name を取る。
// GitLab のサブグループは owner に入れる(group/sub)。形が分からなければ domain.ErrValidation。
func ParseOriginURL(raw string) (host, owner, name string, err error) {
	raw = strings.TrimSpace(raw)
	var path string
	if strings.Contains(raw, "://") {
		u, err := url.Parse(raw)
		if err != nil {
			return "", "", "", fmt.Errorf("%w: origin の URL を読めません: %q", domain.ErrValidation, raw)
		}
		host, path = u.Hostname(), u.Path
	} else if h, p, ok := strings.Cut(raw, ":"); ok && !strings.Contains(h, "/") {
		// scp 風の [user@]host:path
		host, path = h[strings.LastIndex(h, "@")+1:], p
	}
	parts := strings.Split(strings.Trim(path, "/"), "/")
	last := len(parts) - 1
	name = strings.TrimSuffix(parts[last], ".git")
	if host == "" || last < 1 || name == "" || strings.Contains(path, "//") {
		return "", "", "", fmt.Errorf("%w: origin の URL の形が分かりません: %q", domain.ErrValidation, raw)
	}
	return host, strings.Join(parts[:last], "/"), name, nil
}

// Presence はエージェントのブランチの PR の有無。GitHub のリポジトリでなければ NotHosted。
type Presence string

const (
	PresenceAbsent    Presence = "absent"
	PresencePresent   Presence = "present"
	PresenceNotHosted Presence = "not_hosted"
)

func (p Presence) IsAbsent() bool    { return p == PresenceAbsent }
func (p Presence) IsPresent() bool   { return p == PresencePresent }
func (p Presence) IsNotHosted() bool { return p == PresenceNotHosted }
