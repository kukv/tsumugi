// Package sessiontest は app/session のテスト用のフェイク。Manager は別の goroutine からも呼ぶので、どれも mutex で守る。
package sessiontest

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"sync"
	"time"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/command"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// Adapter は session.Adapter のフェイク。Start のたびに新しい Process を作り、指定と一緒に記録する。
type Adapter struct {
	mu         sync.Mutex
	opts       []session.StartOptions
	procs      []*Process
	err        error
	prepareErr error
	prepareEnv []string
}

// FailPrepare は以後の Prepare が err を返すようにする。nil で元に戻す。
func (a *Adapter) FailPrepare(err error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.prepareErr = err
}

// AddOnPrepare は以後の Prepare が、指定の Env の末尾に env を足して返すようにする。
func (a *Adapter) AddOnPrepare(env ...string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.prepareEnv = slices.Clone(env)
}

// Prepare は FailPrepare のエラーを返すか、AddOnPrepare の Env を足した指定を返す。元の指定は変えない。
func (a *Adapter) Prepare(_ context.Context, opts session.StartOptions) (session.StartOptions, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.prepareErr != nil {
		return session.StartOptions{}, a.prepareErr
	}
	if len(a.prepareEnv) > 0 {
		opts.Env = append(slices.Clone(opts.Env), a.prepareEnv...)
	}
	return opts, nil
}

// FailStart は以後の Start が err を返すようにする。nil で元に戻す。
func (a *Adapter) FailStart(err error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.err = err
}

func (a *Adapter) Start(_ context.Context, opts session.StartOptions) (session.Process, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.err != nil {
		return nil, a.err
	}
	p := NewProcess()
	a.opts = append(a.opts, opts)
	a.procs = append(a.procs, p)
	return p, nil
}

// TerminalArgv は Resume と Cwd を並べた、見分けのつく引数を返す。
func (a *Adapter) TerminalArgv(opts session.StartOptions) []string {
	return []string{"claude", "--resume", opts.Resume.String(), "--cwd", opts.Cwd.String()}
}

// Starts は Start に渡された指定を順に返す。
func (a *Adapter) Starts() []session.StartOptions {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.Clone(a.opts)
}

// Last は最後に起動した Process を返す。まだなければ nil。
func (a *Adapter) Last() *Process {
	a.mu.Lock()
	defer a.mu.Unlock()
	if len(a.procs) == 0 {
		return nil
	}
	return a.procs[len(a.procs)-1]
}

// Response は RespondPermission への 1 回の呼び出し。
type Response struct {
	RequestID   string
	Allow       bool
	Input       json.RawMessage
	DenyMessage string
}

// Process は session.Process のフェイク。Emit で記録を、EmitCommands で一覧を流し込み、Close か Stop で Events と Commands を閉じる。
type Process struct {
	emitMu       sync.Mutex // Emit / EmitCommands と Close を直列にし、閉じたあとの Emit を捨てる
	events       chan timeline.Event
	commands     chan []command.Command
	commandsSent bool // EmitCommands で一覧を流したか(emitMu で守る)
	once         sync.Once
	closed       chan struct{}

	mu         sync.Mutex
	sendErr    error
	sendOK     int // sendErr があるとき、まだ通す回数
	sent       []string
	interrupts int
	responses  []Response
	stops      int
}

func NewProcess() *Process {
	return &Process{events: make(chan timeline.Event, 64), commands: make(chan []command.Command, 1), closed: make(chan struct{})}
}

func (p *Process) Events() <-chan timeline.Event { return p.events }

func (p *Process) Commands() <-chan []command.Command { return p.commands }

// Emit は記録を 1 件流す。閉じたあとは捨てる。
func (p *Process) Emit(ev timeline.Event) {
	p.emitMu.Lock()
	defer p.emitMu.Unlock()
	select {
	case <-p.closed:
		return
	default:
	}
	p.events <- ev
}

// EmitCommands はコマンドの一覧を流す。本物と同じく最初の 1 回だけ流し、2 回目以降と閉じたあとは捨てる。
func (p *Process) EmitCommands(cmds []command.Command) {
	p.emitMu.Lock()
	defer p.emitMu.Unlock()
	select {
	case <-p.closed:
		return
	default:
	}
	if p.commandsSent {
		return
	}
	p.commandsSent = true
	p.commands <- cmds // 容量 1 の空のチャネルへの最初の送信なので詰まらない
}

// Close はプロセスが終わったことにして Events と Commands を閉じる。何度呼んでもよい。
func (p *Process) Close() {
	p.once.Do(func() {
		p.emitMu.Lock()
		defer p.emitMu.Unlock()
		close(p.closed)
		close(p.events)
		close(p.commands)
	})
}

// FailSend は以後の SendUser を after 回だけ通し、そのあとは err を返すようにする(何も送らない)。err が nil なら元に戻す。
func (p *Process) FailSend(after int, err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.sendOK, p.sendErr = after, err
}

func (p *Process) SendUser(text string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.sendErr != nil {
		if p.sendOK == 0 {
			return p.sendErr
		}
		p.sendOK--
	}
	p.sent = append(p.sent, text)
	return nil
}

func (p *Process) Interrupt() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.interrupts++
	return nil
}

func (p *Process) RespondPermission(requestID string, allow bool, input json.RawMessage, denyMessage string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.responses = append(p.responses, Response{RequestID: requestID, Allow: allow, Input: input, DenyMessage: denyMessage})
	return nil
}

// Stop は本物と同じく、止めたあとに Events を閉じる。
func (p *Process) Stop(time.Duration) error {
	p.mu.Lock()
	p.stops++
	p.mu.Unlock()
	p.Close()
	return nil
}

// Sent は SendUser に渡された本文を順に返す。
func (p *Process) Sent() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return slices.Clone(p.sent)
}

// Interrupts は Interrupt が呼ばれた回数を返す。
func (p *Process) Interrupts() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.interrupts
}

// Responses は RespondPermission への呼び出しを順に返す。
func (p *Process) Responses() []Response {
	p.mu.Lock()
	defer p.mu.Unlock()
	return slices.Clone(p.responses)
}

// Stops は Stop が呼ばれた回数を返す。
func (p *Process) Stops() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.stops
}

// AgentStore は session.AgentStore のインメモリ実装。
type AgentStore struct {
	mu    sync.Mutex
	items []task.Task
}

func NewAgentStore(ts ...task.Task) *AgentStore {
	return &AgentStore{items: slices.Clone(ts)}
}

func (s *AgentStore) FindByAgent(_ context.Context, id agent.ID) (task.Task, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, t := range s.items {
		if _, err := t.Agent(id); err == nil {
			return t, nil
		}
	}
	return task.Task{}, fmt.Errorf("%w: agent %s", domain.ErrNotFound, id)
}

func (s *AgentStore) Save(_ context.Context, t task.Task) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, it := range s.items {
		if it.ID == t.ID {
			s.items[i] = t
			return nil
		}
	}
	s.items = append(s.items, t)
	return nil
}

// Update は本物と同じく、読んでから書くまで mutex を持ち続ける。
func (s *AgentStore) Update(_ context.Context, id task.ID, fn func(task.Task) (task.Task, error)) (task.Task, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := slices.IndexFunc(s.items, func(t task.Task) bool { return t.ID == id })
	if i < 0 {
		return task.Task{}, fmt.Errorf("%w: task %s", domain.ErrNotFound, id)
	}
	next, err := fn(s.items[i])
	if err != nil {
		return task.Task{}, err
	}
	s.items[i] = next
	return next, nil
}

// Outbox は session.Outbox のインメモリ実装。
type Outbox struct {
	mu     sync.Mutex
	events map[agent.ID][]timeline.Event
}

func NewOutbox() *Outbox {
	return &Outbox{events: map[agent.ID][]timeline.Event{}}
}

func (o *Outbox) Push(_ context.Context, id agent.ID, ev timeline.Event) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.events[id] = append(o.events[id], ev)
	return nil
}

func (o *Outbox) Prepend(_ context.Context, id agent.ID, evs []timeline.Event) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.events[id] = slices.Concat(evs, o.events[id])
	return nil
}

func (o *Outbox) List(_ context.Context, id agent.ID) ([]timeline.Event, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	return append([]timeline.Event{}, o.events[id]...), nil
}

func (o *Outbox) Drop(_ context.Context, id agent.ID, n int) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.events[id] = o.events[id][min(n, len(o.events[id])):]
	return nil
}

// Timeline は session.TimelineRepository のインメモリ実装。
type Timeline struct {
	mu       sync.Mutex
	events   map[agent.ID][]timeline.Event
	err      error
	rejected int
}

func NewTimeline() *Timeline {
	return &Timeline{events: map[agent.ID][]timeline.Event{}}
}

// FailAppend は以後の Append が err を返すようにする。nil で元に戻す。
func (r *Timeline) FailAppend(err error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.err = err
}

// Rejected は FailAppend で失敗させた Append の回数を返す。
func (r *Timeline) Rejected() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.rejected
}

func (r *Timeline) Append(_ context.Context, id agent.ID, ev timeline.Event) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.err != nil {
		r.rejected++
		return r.err
	}
	r.events[id] = append(r.events[id], ev)
	return nil
}

func (r *Timeline) List(_ context.Context, id agent.ID) ([]timeline.Event, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]timeline.Event{}, r.events[id]...), nil
}

func (r *Timeline) Delete(_ context.Context, id agent.ID) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.events, id)
	return nil
}

// CommandStore は session.CommandStore のインメモリ実装。
type CommandStore struct {
	mu    sync.Mutex
	saved []command.Command
	err   error
}

func NewCommandStore() *CommandStore { return &CommandStore{} }

// FailLast は以後の Last が err を返すようにする。nil で元に戻す。
func (s *CommandStore) FailLast(err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.err = err
}

func (s *CommandStore) Last(context.Context) ([]command.Command, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.err != nil {
		return nil, s.err
	}
	return append([]command.Command{}, s.saved...), nil
}

func (s *CommandStore) SaveLast(_ context.Context, cmds []command.Command) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.saved = slices.Clone(cmds)
	return nil
}

// Saved は最後に SaveLast された一覧を返す。FailLast の影響は受けない。
func (s *CommandStore) Saved() []command.Command {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.saved)
}

// Open は Terminal.Open への 1 回の呼び出し。
type Open struct {
	Dir  fspath.Abs
	Env  []string
	Argv []string
}

// Terminal は session.Terminal のフェイク。
type Terminal struct {
	mu    sync.Mutex
	opens []Open
	// Err があれば Open はそれを返す。
	Err error
}

func (t *Terminal) Open(_ context.Context, dir fspath.Abs, env, argv []string) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.opens = append(t.opens, Open{Dir: dir, Env: env, Argv: argv})
	return t.Err
}

// Opens は Open への呼び出しを順に返す。
func (t *Terminal) Opens() []Open {
	t.mu.Lock()
	defer t.mu.Unlock()
	return slices.Clone(t.opens)
}
