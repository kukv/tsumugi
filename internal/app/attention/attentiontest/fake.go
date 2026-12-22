// Package attentiontest は app/attention のテスト用のフェイク。呼び出しの記録(Log)は mutex で守る。
// Err と Block はテストの準備で入れるだけで、呼び出しと並べて書き換えない。
// Tasks は tasktest.Repository を使う。
package attentiontest

import (
	"slices"
	"sync"

	"github.com/kukv/tsumugi/internal/app/attention"
)

// Call は Notifier と Badge への 1 回の呼び出し。呼ばれた順を見るため、両方で 1 つの列に積む。
type Call struct {
	Method  string            // "Notify" / "Withdraw" / "SetCount"
	Notice  attention.Notice  // Notify
	Request attention.Request // Withdraw
	Count   int               // SetCount
}

// Log は Notifier と Badge が共有する呼び出しの記録。
type Log struct {
	mu    sync.Mutex
	calls []Call
}

func (l *Log) add(c Call) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.calls = append(l.calls, c)
}

// Calls は呼び出しを呼ばれた順に返す。
func (l *Log) Calls() []Call {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Clone(l.calls)
}

// Notifier は attention.Notifier のフェイク。呼び出しを記録し、Notify は Err を返す。
// Block があれば、Notify は記録したあと、Block が閉じるまで戻らない。
type Notifier struct {
	Log   *Log
	Err   error
	Block chan struct{}
}

func (n *Notifier) Notify(notice attention.Notice) error {
	n.Log.add(Call{Method: "Notify", Notice: notice})
	if n.Block != nil {
		<-n.Block
	}
	return n.Err
}

func (n *Notifier) Withdraw(r attention.Request) error {
	n.Log.add(Call{Method: "Withdraw", Request: r})
	return nil
}

// Badge は attention.Badge のフェイク。呼び出しを記録する。
// Block があれば、SetCount は記録したあと、Block が閉じるまで戻らない。
type Badge struct {
	Log   *Log
	Block chan struct{}
}

func (b *Badge) SetCount(n int) error {
	b.Log.add(Call{Method: "SetCount", Count: n})
	if b.Block != nil {
		<-b.Block
	}
	return nil
}
