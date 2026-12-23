package claude

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain/command"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

const (
	// stderrTail は終了時のエラーに添える stderr の末尾の大きさ。
	stderrTail = 8 << 10
	// waitDelay は終了後に、子が受け継いだ stderr が閉じられるのを待つ上限。
	waitDelay = 2 * time.Second
	// groupGrace は終了後に、残った子へ SIGTERM を送ってから SIGKILL を送るまでの猶予。
	groupGrace = time.Second
	// readTimeout は子をすべて止めたあと、stdout を読み終えるのを待つ上限。
	// 別のプロセスグループへ逃げた孫が stdout を持ったままでも、Events を閉じられるようにする。
	readTimeout = 2 * time.Second
)

// Adapter は claude CLI を stream-json で動かす。Bin が空なら "claude"。
type Adapter struct{ Bin string }

func (a *Adapter) bin() string {
	if a.Bin == "" {
		return "claude"
	}
	return a.Bin
}

// Start はエージェントのプロセスを起動する。
func (a *Adapter) Start(ctx context.Context, opts session.StartOptions) (session.Process, error) {
	return a.start(ctx, Args(opts), opts, nil)
}

// TerminalArgv はターミナルで開くときのコマンド名つきの引数。
func (a *Adapter) TerminalArgv(opts session.StartOptions) []string {
	return append([]string{a.bin()}, TerminalArgs(opts)...)
}

// start は argv(コマンド名は含まない)で起動する。raw が nil でなければ stdout の生の行をそのまま書く(録画用)。
// プロセスの寿命は Stop で決める。ctx は起動の前にだけ見る(呼び出しの ctx が終わってもエージェントは動き続ける)。
func (a *Adapter) start(ctx context.Context, argv []string, opts session.StartOptions, raw io.Writer) (session.Process, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	cmd := exec.Command(a.bin(), argv...) //nolint:gosec // 起動するのは設定された claude。寿命は ctx でなく Stop で決める
	cmd.Dir = opts.Cwd.String()
	cmd.Env = append(os.Environ(), opts.Env...)
	cmd.WaitDelay = waitDelay
	// 子(MCP サーバーや道具のコマンド)も一緒に止められるよう、プロセスグループを分ける
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, fmt.Errorf("claude の stdin を用意できません: %w", err)
	}
	// stdout は自前のパイプにする。Wait が読み終わる前に閉じてしまわないよう、読み手が EOF まで持つ。
	pr, pw, err := os.Pipe()
	if err != nil {
		return nil, fmt.Errorf("claude の stdout を用意できません: %w", err)
	}
	cmd.Stdout = pw
	tail := &tailBuffer{max: stderrTail}
	cmd.Stderr = tail
	if err := cmd.Start(); err != nil {
		_ = pr.Close()
		_ = pw.Close()
		return nil, fmt.Errorf("claude を起動できません: %w", err)
	}
	_ = pw.Close() // 書き手は子だけにする(子が終われば EOF になる)

	p := &process{
		cmd:      cmd,
		stdin:    stdin,
		events:   make(chan timeline.Event, 64),
		commands: make(chan []command.Command, 1),
		exited:   make(chan struct{}),
	}
	// コマンドの一覧は候補を出すためだけに使うので、送れなくても起動は続ける
	if err := p.write(EncodeInitialize()); err != nil {
		slog.Warn("claude に initialize を送れません", "err", err)
	}
	go p.run(pr, raw, tail)
	return p, nil
}

type process struct {
	cmd      *exec.Cmd
	events   chan timeline.Event
	commands chan []command.Command // 容量 1。最初の一覧だけを置く
	exited   chan struct{}          // Wait が返ったら閉じる
	killed   atomic.Bool            // Stop が kill したか

	mu        sync.Mutex // stdin への書き込みを直列にする
	stdin     io.WriteCloser
	interrupt int
}

// run は stdout を読み、終了を待ち、Events と Commands を 1 回だけ閉じる。
// 終了の検知(exited)は読み手と切り離す。Events を読む側が止まっていても Stop が終わりを待てるようにするため。
func (p *process) run(stdout *os.File, raw io.Writer, tail *tailBuffer) {
	defer close(p.events)
	defer close(p.commands)
	read := make(chan struct{})
	go func() {
		defer close(read)
		readLines(stdout, p.events, p.commands, raw)
	}()
	_ = p.cmd.Wait() // 終了コードは ProcessState から読む(ErrWaitDelay のときもある)
	p.endGroup()
	close(p.exited)
	select {
	case <-read:
	case <-time.After(readTimeout):
		// 読み手が送り終えるまで Events は閉じない(閉じたチャネルへの送信を避ける)
		_ = stdout.Close()
		<-read
	}
	_ = stdout.Close()
	if code := p.cmd.ProcessState.ExitCode(); code != 0 && !p.killed.Load() {
		p.events <- timeline.Event{Kind: timeline.KindError, At: time.Now(), Text: exitText(code, tail.String())}
	}
}

func exitText(code int, stderr string) string {
	text := fmt.Sprintf("claude が終了しました（コード %d）", code)
	// 末尾だけを残したので、先頭で文字が欠けていることがある
	if s := strings.TrimSpace(strings.ToValidUTF8(stderr, "")); s != "" {
		text += ": " + s
	}
	return text
}

func (p *process) Events() <-chan timeline.Event { return p.events }

func (p *process) Commands() <-chan []command.Command { return p.commands }

func (p *process) SendUser(text string) error { return p.write(EncodeUser(text)) }

func (p *process) Interrupt() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.interrupt++
	return p.writeLocked(EncodeInterrupt(fmt.Sprintf("int-%d", p.interrupt)))
}

func (p *process) RespondPermission(requestID string, allow bool, input json.RawMessage, denyMessage string) error {
	return p.write(EncodePermission(requestID, allow, input, denyMessage))
}

func (p *process) write(line []byte) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.writeLocked(line)
}

func (p *process) writeLocked(line []byte) error {
	if _, err := p.stdin.Write(line); err != nil {
		return fmt.Errorf("claude に送れません: %w", err)
	}
	return nil
}

// Stop は中断 → stdin を閉じる → timeout まで待つ → kill の順で止め、終わるまで待つ。終わっていれば何もしない。
func (p *process) Stop(timeout time.Duration) error {
	select {
	case <-p.exited:
		return nil
	default:
	}
	// 止めるための書き込みなので、すでに閉じていても気にしない。
	// 子が stdin を読まずに書き込みが詰まっても timeout で kill できるよう、待たずに進む(kill すれば書き込みは失敗して戻る)。
	go func() {
		_ = p.Interrupt()
		p.mu.Lock()
		_ = p.stdin.Close()
		p.mu.Unlock()
	}()

	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-p.exited:
		return nil
	case <-timer.C:
	}
	p.killed.Store(true)
	if err := p.signalGroup(syscall.SIGKILL); err != nil {
		return fmt.Errorf("claude を止められません: %w", err)
	}
	<-p.exited
	return nil
}

// signalGroup は claude のプロセスグループ全体に sig を送る。もう誰もいなければ何もしない。
func (p *process) signalGroup(sig syscall.Signal) error {
	if err := syscall.Kill(-p.cmd.Process.Pid, sig); err != nil && !errors.Is(err, syscall.ESRCH) {
		return err
	}
	return nil
}

// endGroup は claude が終わったあとに残った子を、SIGTERM → 猶予 → SIGKILL の順で止める。
// claude の pid はもう回収済みだが、グループに誰か残っているあいだはグループの ID は使い回されない。
func (p *process) endGroup() {
	if err := p.signalGroup(syscall.SIGTERM); err != nil {
		return
	}
	deadline := time.Now().Add(groupGrace)
	for time.Now().Before(deadline) {
		if errors.Is(syscall.Kill(-p.cmd.Process.Pid, 0), syscall.ESRCH) {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	_ = p.signalGroup(syscall.SIGKILL)
}

// readLines は stdout を 1 行ずつ読んでイベントにする。長い行も途中で切らない(bufio.Scanner は使わない)。
// initialize の返事はタイムラインに載せず、最初の 1 回だけ cmds(容量 1 で空のもの)に置く。2 回目以降は捨てる。
// 読めない行は KindError にして読み続ける。out と cmds は閉じない。
func readLines(r io.Reader, out chan<- timeline.Event, cmds chan<- []command.Command, raw io.Writer) {
	br := bufio.NewReader(r)
	for {
		line, err := br.ReadBytes('\n')
		if trimmed := bytes.TrimSpace(line); len(trimmed) > 0 {
			if raw != nil {
				_, _ = raw.Write(append(trimmed, '\n'))
			}
			if list, ok := ParseInitialize(trimmed); ok {
				if cmds != nil {
					cmds <- list
					cmds = nil
				}
			} else {
				evs, perr := ParseLine(trimmed)
				if perr != nil {
					out <- timeline.Event{Kind: timeline.KindError, At: time.Now(), Text: "claude の出力を読めませんでした: " + perr.Error()}
				}
				for _, ev := range evs {
					out <- ev
				}
			}
		}
		if err != nil {
			return
		}
	}
}

// tailBuffer は書かれたものの末尾 max バイトだけを残す。
type tailBuffer struct {
	mu  sync.Mutex
	max int
	buf []byte
}

func (b *tailBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.buf = append(b.buf, p...)
	if over := len(b.buf) - b.max; over > 0 {
		b.buf = append(b.buf[:0], b.buf[over:]...)
	}
	return len(p), nil
}

func (b *tailBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return string(b.buf)
}
