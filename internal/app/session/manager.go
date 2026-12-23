package session

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/kukv/tsumugi/internal/app"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/command"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

const (
	// stopTimeout はプロセスを止めるときに、自分から終わるのを待つ上限。過ぎたら kill する。
	stopTimeout = 5 * time.Second
)

// ErrInTerminal はターミナルで操作中のエージェントに、アプリから送ろうとしたことを表す。
var ErrInTerminal = fmt.Errorf("%w: ターミナルで操作中です。アプリに戻してから送ってください", domain.ErrConflict)

// ErrQueued は、Deliver がメッセージを宛先の時系列に記録して溜め置きに積んだが、まだ流していないことを表す。
// 起動か送信に失敗したときはこれで包み、宛先がターミナルで操作中のときは ErrQueuedInTerminal を返す。
// 溜めた分は次に起動したとき(利用者が送ったとき、次の Deliver、「アプリに戻す」)に先に流れるので、送り手は送り直さない。
// 記録や溜め置きの前の失敗は、これで包まない(そのときは何も届かない)。
var ErrQueued = errors.New("受け付けて溜めてあります。次に起動したときに届きます")

// ErrQueuedInTerminal は、宛先がターミナルで操作中なので、Deliver が記録して溜め置きに積んだだけで流していないことを表す。
// ErrQueued を包む。「アプリに戻す」で流れる。
var ErrQueuedInTerminal = fmt.Errorf("%w: 相手はターミナルで操作中です", ErrQueued)

// errRetired は閉じている途中のタスクのエージェントに、送ろうとしたことを表す。
var errRetired = fmt.Errorf("%w: 閉じているタスクです", domain.ErrConflict)

// SpecFunc はエージェントを起動するときの指定を組む。Resume は Manager が入れる。
type SpecFunc func(t task.Task, a agent.Agent) StartOptions

type Deps struct {
	CLI       Adapter
	Agents    AgentStore
	Timeline  TimelineRepository
	Outbox    Outbox
	Publisher app.Publisher
	Terminal  Terminal
	Commands  CommandStore
	Spec      SpecFunc
	Now       func() time.Time
}

// Manager はエージェントのプロセスを持ち、起動・停止・許可確認の待ち・状態の更新を行う。
type Manager struct {
	d Deps

	mu      sync.Mutex
	agents  map[agent.ID]*entry
	closing bool // StopAll のあと。消えたセッションの始め直しで、エージェントを起こさない
}

// entry はエージェント 1 体の手元の状態。
//
// op は同じエージェントへの操作(Send など)を直列にする。プロセスの起動と停止を挟んでも持ち続ける。
// mu は status・proc・done・pending・retired・commands と、記録の保存と発行を短く守る。
// プロセスの記録を読む goroutine(pump)とコマンドの一覧を待つ goroutine(watchCommands)は mu だけを取り、op は取らない。op を持ったまま停止を待っても詰まらないようにするため。
// 取る順は op → mu。
type entry struct {
	op sync.Mutex

	mu       sync.Mutex
	status   agent.Status
	proc     Process            // 動いていなければ nil
	done     chan struct{}      // proc の記録を読み終えたら閉じる
	pending  map[string]request // 待っている許可確認の RequestID → 届いた確認
	retired  bool               // 閉じている途中。Send・Deliver・OpenInTerminal を断り、起動しない
	commands []command.Command  // 自分のプロセスが最後に知らせたコマンドの一覧。止めたあとも持ち続ける

	started bool             // proc がセッションを始めたか(KindSession が届いたか)
	unread  []timeline.Event // セッションが始まる前に proc に送ったメッセージ。始まれば空にする
	lost    bool             // 再開するセッションの記録が消えていた。unread を新しいセッションに送り直すまで true
}

// request は待っている許可確認の、返事に要る中身。
type request struct {
	toolName string
	input    json.RawMessage
}

func NewManager(d Deps) *Manager {
	return &Manager{d: d, agents: map[agent.ID]*entry{}}
}

// Restore は前の起動でターミナルに開いたままのエージェントを、ターミナルで操作中に戻す。起動時に、ほかの操作より先に呼ぶ。
// 画面はまだ無いので、イベントは発行しない。
func (m *Manager) Restore(ts []task.Task) {
	for _, t := range ts {
		for _, a := range t.Members() {
			if a.InTerminal {
				m.entry(a.ID).status = agent.StatusTerminal
			}
		}
	}
}

func (m *Manager) entry(id agent.ID) *entry {
	m.mu.Lock()
	defer m.mu.Unlock()
	e, ok := m.agents[id]
	if !ok {
		e = &entry{status: agent.StatusStopped, pending: map[string]request{}}
		m.agents[id] = e
	}
	return e
}

// Send は利用者のメッセージを保存して送る。プロセスがなければ、セッション ID があれば再開する形で起動する。
// 起動できなければ保存しない(画面の入力欄に文が残るので、送り直すと会話に 2 つ並ぶ)。
// 溜まっているメッセージがあれば、先に流してから送る。
func (m *Manager) Send(ctx context.Context, id agent.ID, text string) error {
	e := m.entry(id)
	e.op.Lock()
	defer e.op.Unlock()

	if e.isRetired() {
		return errRetired
	}
	if !e.currentStatus().CanSend() {
		return ErrInTerminal
	}
	p, err := m.startAndFlush(ctx, id, e)
	if err != nil {
		return err
	}
	ev := timeline.Event{Kind: timeline.KindMessage, At: m.d.Now(), Role: timeline.RoleUser, Text: text}
	if err := m.record(ctx, id, e, ev); err != nil {
		return err
	}
	m.advance(id, e)
	return e.submit(p, ev)
}

// Deliver は利用者以外(オーケストレーターや別のエージェント)からのメッセージを id の時系列に記録し、溜め置きに積む。
// ターミナルで操作中なら溜めたまま ErrQueuedInTerminal を返す。そうでなければ、動いていなければ再開する形で起動し、溜まっている分を先頭から流す。
// 閉じている途中なら、記録も溜め置きもせずに断る。溜めたあとで起動か送信に失敗したら、ErrQueued で包んで返す。
func (m *Manager) Deliver(ctx context.Context, id agent.ID, ev timeline.Event) error {
	e := m.entry(id)
	e.op.Lock()
	defer e.op.Unlock()

	if e.isRetired() {
		return errRetired
	}
	// タスクにいないエージェントの記録を作らないよう、宛先を確かめる
	if _, _, err := m.find(ctx, id); err != nil {
		return err
	}
	if err := m.record(ctx, id, e, ev); err != nil {
		return err
	}
	if err := m.d.Outbox.Push(ctx, id, ev); err != nil {
		return err
	}
	if e.currentStatus().IsTerminal() {
		return ErrQueuedInTerminal
	}
	if _, err := m.startAndFlush(ctx, id, e); err != nil {
		return fmt.Errorf("%w: %w", ErrQueued, err)
	}
	return nil
}

// Enqueue は Deliver と同じく ev を id の時系列に記録して溜め置きに積むが、起動も送信もしない
// (停止中のエージェントを起こさずに知らせを残すため)。溜めた分は、次に起動したとき、それまでに溜まっていた分に続けて、新しく送るメッセージより先に流れる。
// 閉じている途中なら、記録も溜め置きもせずに断る。
func (m *Manager) Enqueue(ctx context.Context, id agent.ID, ev timeline.Event) error {
	e := m.entry(id)
	e.op.Lock()
	defer e.op.Unlock()

	if e.isRetired() {
		return errRetired
	}
	// タスクにいないエージェントの記録を作らないよう、宛先を確かめる
	if _, _, err := m.find(ctx, id); err != nil {
		return err
	}
	if err := m.record(ctx, id, e, ev); err != nil {
		return err
	}
	return m.d.Outbox.Push(ctx, id, ev)
}

// startAndFlush は動いていなければ起動し、溜まっている分を先頭から流して 1 件ごとに溜め置きから外す。op を持って呼ぶ。
// 送れなかったら、残りを溜めたままエラーを返す。セッションの記録が消えていたと分かっていれば、先に始め直す用意をする。
func (m *Manager) startAndFlush(ctx context.Context, id agent.ID, e *entry) (Process, error) {
	if err := m.requeueLost(ctx, id, e); err != nil {
		return nil, err
	}
	t, a, err := m.find(ctx, id)
	if err != nil {
		return nil, err
	}
	p, err := m.ensureStarted(ctx, id, e, t, a)
	if err != nil {
		return nil, err
	}
	queued, err := m.d.Outbox.List(ctx, id)
	if err != nil {
		return nil, err
	}
	for _, ev := range queued {
		m.advance(id, e)
		if err := e.submit(p, ev); err != nil {
			return nil, err
		}
		if err := m.d.Outbox.Drop(ctx, id, 1); err != nil {
			return nil, err
		}
	}
	return p, nil
}

// advance はメッセージを送る前に状態を進める。送った直後に届く turn_end の idle を、あとから上書きしないため。
// 許可確認を待っているあいだは waiting のままにする(画面の返事待ちを消さないため)。
func (m *Manager) advance(id agent.ID, e *entry) {
	e.mu.Lock()
	defer e.mu.Unlock()
	m.setStatusLocked(id, e, e.status.Next(timeline.KindMessage, len(e.pending) > 0))
}

// ensureStarted は動いているプロセスを返す。なければ起動し、記録を読む goroutine を立てる。op を持って呼ぶ。
func (m *Manager) ensureStarted(ctx context.Context, id agent.ID, e *entry, t task.Task, a agent.Agent) (Process, error) {
	e.mu.Lock()
	if e.proc != nil {
		p := e.proc
		e.mu.Unlock()
		return p, nil
	}
	m.setStatusLocked(id, e, agent.StatusStarting)
	e.mu.Unlock()

	opts, err := m.d.CLI.Prepare(ctx, m.spec(t, a))
	var p Process
	if err == nil {
		p, err = m.d.CLI.Start(ctx, opts)
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if err != nil {
		m.setStatusLocked(id, e, agent.StatusStopped)
		return nil, err
	}
	done := make(chan struct{})
	e.proc, e.done = p, done
	e.started, e.unread = false, nil
	// エージェントは呼び出しより長く動くので、呼び出しの ctx の終わりを引き継がない。
	go m.pump(context.WithoutCancel(ctx), id, e, p, done)
	go m.watchCommands(context.WithoutCancel(ctx), id, e, p)
	return p, nil
}

// watchCommands はプロセスが知らせるコマンドの一覧を受け取り、手元に持って最後の一覧として保存する。
// Commands が閉じたら(プロセスが終わったら)終わる。保存に失敗してもログに残すだけにする。
func (m *Manager) watchCommands(ctx context.Context, id agent.ID, e *entry, p Process) {
	for cmds := range p.Commands() {
		e.mu.Lock()
		// 新しいプロセスがもう動いていたら、古いプロセスの一覧で上書きしない(終わった直後で proc が nil なら受け取る)
		stale := e.proc != nil && e.proc != p
		if !stale {
			e.commands = cmds
		}
		e.mu.Unlock()
		if stale {
			continue
		}
		if err := m.d.Commands.SaveLast(ctx, cmds); err != nil {
			slog.Error("コマンドの一覧を保存できません", "agent", id.String(), "err", err)
		}
	}
}

// Commands は入力欄の「/」の候補にするコマンドの一覧を返す。自分のプロセスから届いた一覧があればそれを、
// 無ければ最後に取れた一覧を、使えるものだけにして返す。最後の一覧を読めないときはログに残して空として扱う。
func (m *Manager) Commands(ctx context.Context, id agent.ID) []command.Command {
	e := m.entry(id)
	e.mu.Lock()
	own := e.commands
	e.mu.Unlock()
	last, err := m.d.Commands.Last(ctx)
	if err != nil {
		slog.Warn("最後のコマンドの一覧を読めません", "agent", id.String(), "err", err)
	}
	return command.Usable(command.Prefer(own, last))
}

// spec は起動の指定を組み、セッション ID があれば Resume に入れる。
func (m *Manager) spec(t task.Task, a agent.Agent) StartOptions {
	opts := m.d.Spec(t, a)
	opts.Resume, _ = a.Session()
	return opts
}

// Interrupt は今のターンを中断する。プロセスがなければ何もしない。
func (m *Manager) Interrupt(_ context.Context, id agent.ID) error {
	e := m.entry(id)
	e.op.Lock()
	defer e.op.Unlock()
	e.mu.Lock()
	p := e.proc
	e.mu.Unlock()
	if p == nil {
		return nil
	}
	return p.Interrupt()
}

// RespondPermission は待っている許可確認に返事をし、その結果を保存する。待っていない ID は ErrNotFound。
func (m *Manager) RespondPermission(ctx context.Context, id agent.ID, requestID string, allow bool) error {
	e := m.entry(id)
	e.op.Lock()
	defer e.op.Unlock()

	req, p, err := e.waiting(requestID)
	if err != nil {
		return err
	}
	if err := p.RespondPermission(requestID, allow, req.input, timeline.DenyMessage(req.toolName)); err != nil {
		return err
	}
	outcome := timeline.OutcomeDeny
	if allow {
		outcome = timeline.OutcomeAllow
	}
	return m.resolve(ctx, id, e, timeline.Event{Kind: timeline.KindPermissionResolved, At: m.d.Now(), RequestID: requestID, Outcome: outcome})
}

// AnswerQuestion は待っている質問(AskUserQuestion)に答える。answers は質問の文 → 答え。
// 元の入力に answers を足して許可として返し、答えと一緒に保存する。
// 待っていない ID は ErrNotFound、質問でない確認や答えの足りないときは ErrValidation(どちらも何も送らない)。
func (m *Manager) AnswerQuestion(ctx context.Context, id agent.ID, requestID string, answers map[string]string) error {
	e := m.entry(id)
	e.op.Lock()
	defer e.op.Unlock()

	req, p, err := e.waiting(requestID)
	if err != nil {
		return err
	}
	input, err := timeline.AnsweredInput(req.toolName, req.input, answers)
	if err != nil {
		return err
	}
	if err := p.RespondPermission(requestID, true, input, ""); err != nil {
		return err
	}
	return m.resolve(ctx, id, e, timeline.Event{
		Kind:      timeline.KindPermissionResolved,
		At:        m.d.Now(),
		RequestID: requestID,
		Outcome:   timeline.OutcomeAllow,
		Answers:   maps.Clone(answers),
	})
}

// waiting は待っている許可確認と、返事を送るプロセスを返す。待っていない ID は ErrNotFound。
func (e *entry) waiting(requestID string) (request, Process, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	req, ok := e.pending[requestID]
	if !ok {
		return request{}, nil, fmt.Errorf("%w: permission request %s", domain.ErrNotFound, requestID)
	}
	return req, e.proc, nil
}

// resolve は返事を送った許可確認を待ちから外し、結果を保存して状態を進める。op を持って呼ぶ。
func (m *Manager) resolve(ctx context.Context, id agent.ID, e *entry, ev timeline.Event) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	// 返事のあいだにプロセスが終わったか確認が取り下げられたときは、無効として記録済み。二重に記録しない。
	if _, ok := e.pending[ev.RequestID]; !ok {
		return nil
	}
	delete(e.pending, ev.RequestID)
	if err := m.recordLocked(ctx, id, ev); err != nil {
		return err
	}
	m.setStatusLocked(id, e, e.status.Next(ev.Kind, len(e.pending) > 0))
	return nil
}

// OpenInTerminal はプロセスを止め、利用者のターミナルで同じセッションを開く。セッション ID がないときと、閉じている途中は ErrConflict。
func (m *Manager) OpenInTerminal(ctx context.Context, id agent.ID) error {
	e := m.entry(id)
	e.op.Lock()
	defer e.op.Unlock()

	if e.isRetired() {
		return errRetired
	}
	_, a, err := m.find(ctx, id)
	if err != nil {
		return err
	}
	if _, ok := a.Session(); !ok {
		return fmt.Errorf("%w: まだセッションがないので、ターミナルで開けません", domain.ErrConflict)
	}
	if err := e.stop(); err != nil {
		return err
	}
	if err := m.requeueLost(ctx, id, e); err != nil {
		return err
	}
	// 止めるまでのあいだに pump が新しいセッション ID を保存していることがあるので、読み直す
	t, a, err := m.find(ctx, id)
	if err != nil {
		return err
	}
	if _, ok := a.Session(); !ok {
		return fmt.Errorf("%w: 前の会話の記録が消えていたので、新しい会話で始め直しています。返事が来てから開いてください", domain.ErrConflict)
	}
	// 断られたら開かず、ターミナルで操作中も残さない
	opts, err := m.d.CLI.Prepare(ctx, m.spec(t, a))
	if err != nil {
		m.setStatus(id, e, agent.StatusStopped)
		return err
	}
	// 開いたあとで保存に失敗すると二重に動かせてしまうので、開く前に残す
	if err := m.updateAgent(ctx, id, func(a agent.Agent) agent.Agent { return a.WithTerminal(true) }); err != nil {
		return err
	}
	m.setStatus(id, e, agent.StatusTerminal)
	if err := m.d.Terminal.Open(ctx, opts.Cwd, opts.Env, m.d.CLI.TerminalArgv(opts)); err != nil {
		m.setStatus(id, e, agent.StatusStopped)
		return errors.Join(err, m.updateAgent(ctx, id, func(a agent.Agent) agent.Agent { return a.WithTerminal(false) }))
	}
	return nil
}

// ReturnFromTerminal はターミナルからアプリに戻し、stopped にする。
// 溜まっているメッセージがあれば再開する形で起動して流す(閉じている途中なら起動しない)。なければ次の Send で起動する。
// ターミナルで操作中でなければ何もしない(動いているプロセスを stopped と取り違えないため)。
func (m *Manager) ReturnFromTerminal(ctx context.Context, id agent.ID) error {
	e := m.entry(id)
	e.op.Lock()
	defer e.op.Unlock()
	if !e.currentStatus().IsTerminal() {
		return nil
	}
	if err := m.updateAgent(ctx, id, func(a agent.Agent) agent.Agent { return a.WithTerminal(false) }); err != nil {
		return err
	}
	m.setStatus(id, e, agent.StatusStopped)
	if e.isRetired() {
		return nil
	}

	queued, err := m.d.Outbox.List(ctx, id)
	if err != nil || len(queued) == 0 {
		return err
	}
	_, err = m.startAndFlush(ctx, id, e)
	return err
}

// Stop はプロセスを止め、記録を読み終えるまで待つ。プロセスがなければ何もしない。
func (m *Manager) Stop(_ context.Context, id agent.ID) error {
	e := m.entry(id)
	e.op.Lock()
	defer e.op.Unlock()
	return e.stop()
}

// Retire はプロセスを止め、以後の Send・Deliver・OpenInTerminal を ErrConflict で断る(タスクを閉じる途中に、起こさないため)。
// 止めるのに失敗しても断ったままにする。閉じるのをやめるときは Reinstate で戻す。
func (m *Manager) Retire(_ context.Context, id agent.ID) error {
	e := m.entry(id)
	e.op.Lock()
	defer e.op.Unlock()
	e.mu.Lock()
	e.retired = true
	e.mu.Unlock()
	return e.stop()
}

// Reinstate は Retire で断っていたのをやめる。
func (m *Manager) Reinstate(id agent.ID) {
	e := m.entry(id)
	e.op.Lock()
	defer e.op.Unlock()
	e.mu.Lock()
	defer e.mu.Unlock()
	e.retired = false
}

// StopAll は全部のプロセスを並行して止め、全部終わるまで待つ。
func (m *Manager) StopAll() {
	m.mu.Lock()
	m.closing = true
	agents := maps.Clone(m.agents)
	m.mu.Unlock()

	var wg sync.WaitGroup
	for id, e := range agents {
		wg.Go(func() {
			e.op.Lock()
			defer e.op.Unlock()
			if err := e.stop(); err != nil {
				slog.Error("エージェントを止められません", "agent", id.String(), "err", err)
			}
		})
	}
	wg.Wait()
}

// Status は手元の状態を返す。知らない ID は StatusStopped。
func (m *Manager) Status(id agent.ID) agent.Status {
	return m.entry(id).currentStatus()
}

// Timeline は記録を画面の項目に組む。いま待っている許可確認は pending、それ以外の未解決は expired になる。
// オーケストレーターの会話は、エージェントとのやり取りを作業の行にして組む(timeline.BuildOrchestrator)。
// タスクを閉じて消えたエージェントは、記録も消えているので空を返す(閉じた直後の取り直しでエラーを出さない)。
func (m *Manager) Timeline(ctx context.Context, id agent.ID) ([]timeline.Item, error) {
	_, a, err := m.find(ctx, id)
	if errors.Is(err, domain.ErrNotFound) {
		return []timeline.Item{}, nil
	}
	if err != nil {
		return nil, err
	}
	build := timeline.Build
	if a.Role.IsOrchestrator() {
		build = timeline.BuildOrchestrator
	}
	e := m.entry(id)
	// 記録と待ちの一覧を同じ時点で見る(mu の中で保存と待ちの出し入れをしているので)
	e.mu.Lock()
	defer e.mu.Unlock()
	evs, err := m.d.Timeline.List(ctx, id)
	if err != nil {
		return nil, err
	}
	return build(evs, func(requestID string) bool {
		_, ok := e.pending[requestID]
		return ok
	}), nil
}

// pump はプロセスの記録を Events が閉じるまで読み続ける。
// 途中でやめると CLI のプロセス側の送り手が詰まるので、保存に失敗しても読み続ける。
func (m *Manager) pump(ctx context.Context, id agent.ID, e *entry, p Process, done chan struct{}) {
	defer close(done)
	for ev := range p.Events() {
		m.handle(ctx, id, e, ev)
	}
	m.exited(ctx, id, e)
}

// handle はプロセスから届いた記録を 1 件扱う。保存 → 発行 → 状態の更新の順。保存に失敗したら何も発行せず、待ちも変えない。
func (m *Manager) handle(ctx context.Context, id agent.ID, e *entry, ev timeline.Event) {
	e.mu.Lock()
	// セッションが無かったことは、終わったあとに始め直して利用者に知らせる。続く「終了しました」のエラーも出さない
	if ev.Kind.IsSessionLost() || (e.lost && ev.Kind.IsError()) {
		e.lost = true
		e.mu.Unlock()
		return
	}
	if ev.Kind.IsSession() {
		e.started, e.unread = true, nil
	}
	// 答えたのとすれ違って取り下げが届いたときは、答えた結果を記録済み。二重に記録しない。
	if _, ok := e.pending[ev.RequestID]; ev.Kind.IsPermissionResolved() && !ok {
		e.mu.Unlock()
		return
	}
	if err := m.d.Timeline.Append(ctx, id, ev); err != nil {
		e.mu.Unlock()
		slog.Error("エージェントの記録を保存できません", "agent", id.String(), "kind", string(ev.Kind), "err", err)
		return
	}
	// 発行より先に待ちを出し入れする。発行を受けて画面が Timeline を取り直したとき、記録と待ちが食い違わないように。
	if ev.Kind.IsPermission() {
		e.pending[ev.RequestID] = request{toolName: ev.ToolName, input: ev.Input}
	}
	if ev.Kind.IsPermissionResolved() {
		delete(e.pending, ev.RequestID)
	}
	m.d.Publisher.Publish(app.AgentEventAppended{Agent: id, Event: ev})
	m.setStatusLocked(id, e, e.status.Next(ev.Kind, len(e.pending) > 0))
	e.mu.Unlock()

	if ev.Kind.IsSession() {
		if err := m.saveSession(ctx, id, ev.SessionID); err != nil {
			slog.Error("セッション ID を保存できません", "agent", id.String(), "err", err)
		}
	}
}

// saveSession はエージェントのセッション ID をタスクに保存する。
func (m *Manager) saveSession(ctx context.Context, id agent.ID, raw string) error {
	sid, err := agent.NewSessionID(raw)
	if err != nil {
		return err
	}
	return m.updateAgent(ctx, id, func(a agent.Agent) agent.Agent { return a.WithSession(sid) })
}

// updateAgent は保存してあるエージェントを読み直し、fn を当てて書き込む。
// 同じタスクの別のエージェントの pump や ws_spawn も同時にタスクを書くので、読み直しと書き込みを Update の中で行う。
func (m *Manager) updateAgent(ctx context.Context, id agent.ID, fn func(agent.Agent) agent.Agent) error {
	t, err := m.d.Agents.FindByAgent(ctx, id)
	if err != nil {
		return err
	}
	_, err = m.d.Agents.Update(ctx, t.ID, func(cur task.Task) (task.Task, error) {
		a, err := cur.Agent(id)
		if err != nil {
			return task.Task{}, err
		}
		return cur.ReplaceAgent(fn(a))
	})
	return err
}

// exited はプロセスが終わったあとの片づけ。待っていた許可確認を無効として記録し、stopped にする(terminal のときは terminal のまま)。
// 次の Send が新しいプロセスを起動できるよう、proc を外すのと状態を変えるのを同じ区間で行う。
func (m *Manager) exited(ctx context.Context, id agent.ID, e *entry) {
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, requestID := range slices.Sorted(maps.Keys(e.pending)) {
		delete(e.pending, requestID)
		ev := timeline.Event{Kind: timeline.KindPermissionResolved, At: m.d.Now(), RequestID: requestID, Outcome: timeline.OutcomeExpired}
		if err := m.recordLocked(ctx, id, ev); err != nil {
			slog.Error("許可確認の無効を保存できません", "agent", id.String(), "err", err)
		}
	}
	e.proc, e.done = nil, nil
	if !e.status.IsTerminal() {
		m.setStatusLocked(id, e, agent.StatusStopped)
	}
	if e.lost {
		// 溜め置きは op を持って触るので、pump の外でする(op を持ったまま pump の終わりを待つ stop と詰まらないように)
		go m.restartLost(ctx, id, e)
	}
}

func (m *Manager) find(ctx context.Context, id agent.ID) (task.Task, agent.Agent, error) {
	t, err := m.d.Agents.FindByAgent(ctx, id)
	if err != nil {
		return task.Task{}, agent.Agent{}, err
	}
	a, err := t.Agent(id)
	if err != nil {
		return task.Task{}, agent.Agent{}, err
	}
	return t, a, nil
}

func (m *Manager) record(ctx context.Context, id agent.ID, e *entry, ev timeline.Event) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	return m.recordLocked(ctx, id, ev)
}

// recordLocked は記録を保存し、成功したら発行する。e.mu を持って呼ぶ。
func (m *Manager) recordLocked(ctx context.Context, id agent.ID, ev timeline.Event) error {
	if err := m.d.Timeline.Append(ctx, id, ev); err != nil {
		return err
	}
	m.d.Publisher.Publish(app.AgentEventAppended{Agent: id, Event: ev})
	return nil
}

func (m *Manager) setStatus(id agent.ID, e *entry, st agent.Status) {
	e.mu.Lock()
	defer e.mu.Unlock()
	m.setStatusLocked(id, e, st)
}

// setStatusLocked は状態を変え、変わったら発行する。e.mu を持って呼ぶ(発行の順を状態の順とそろえるため)。
func (m *Manager) setStatusLocked(id agent.ID, e *entry, st agent.Status) {
	if st == e.status {
		return
	}
	e.status = st
	m.d.Publisher.Publish(app.AgentStatusChanged{Agent: id, Status: st})
}

func (e *entry) currentStatus() agent.Status {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.status
}

func (e *entry) isRetired() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.retired
}

// stop はプロセスを止め、pump が記録を読み終えるまで待つ。op を持って呼ぶ。
// 待つあいだ pump は mu だけを取って読み続けるので、詰まらない。
func (e *entry) stop() error {
	e.mu.Lock()
	p, done := e.proc, e.done
	e.mu.Unlock()
	if p == nil {
		return nil
	}
	if err := p.Stop(stopTimeout); err != nil {
		return err
	}
	<-done
	return nil
}
