package settings

import (
	"context"
	"sync"

	"github.com/kukv/tsumugi/internal/domain/settings"
)

// Service は設定のユースケース。
type Service struct {
	r Repository
	d Dirs
	// defaultTerminal は、保存されたターミナルのコマンドが無いときに使うもの(OS で変わるので main.go が渡す)。
	defaultTerminal settings.TerminalCommand
	// mu は「読む → 差し替える → 保存」を直列にする。並行して保存すると片方の変更が失われるため。
	mu sync.Mutex
}

func NewService(r Repository, d Dirs, defaultTerminal settings.TerminalCommand) *Service {
	return &Service{r: r, d: d, defaultTerminal: defaultTerminal}
}

// Get は保存した設定を返す。ターミナルのコマンドが保存されていなければ既定で埋める。
func (s *Service) Get(ctx context.Context) (settings.Settings, error) {
	st, err := s.r.Load(ctx)
	if err != nil {
		return settings.Settings{}, err
	}
	if st.Terminal.IsZero() {
		st.Terminal = s.defaultTerminal
	}
	return st, nil
}

// DefaultTerminal は既定のターミナルのコマンドを返す。
func (s *Service) DefaultTerminal() settings.TerminalCommand { return s.defaultTerminal }

// SaveTerminal はターミナルのコマンドだけを変えて保存する。
func (s *Service) SaveTerminal(ctx context.Context, cmd settings.TerminalCommand) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.r.Load(ctx)
	if err != nil {
		return err
	}
	st.Terminal = cmd
	return s.r.Save(ctx, st)
}

// SaveLocations はワークスペースの置き場所を作ってから、置き場所だけを変えて保存する。
func (s *Service) SaveLocations(ctx context.Context, l settings.Locations) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.r.Load(ctx)
	if err != nil {
		return err
	}
	if err := s.d.EnsureDir(ctx, l.WorkspaceRoot); err != nil {
		return err
	}
	st.Locations = l
	return s.r.Save(ctx, st)
}
