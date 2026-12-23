// Package wsapi は ws の MCP サーバー(`tsumugi mcp`)からの要求を Unix ソケットで受ける入口。
// 1 回の接続で JSON の要求を 1 行読み、app/orchestration を呼び、JSON の応答を 1 行書く。
// 呼び出し元は要求の agent(WS_AGENT_ID)で名乗り、役割はアプリが自分の記録から引く。
package wsapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"os"
	"runtime/debug"
	"sync"
	"time"

	"github.com/kukv/tsumugi/internal/app/orchestration"
	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/wsproto"
)

// Handler は ws_* の道具のユースケース。実装は *orchestration.Service。
type Handler interface {
	Spawn(ctx context.Context, caller agent.ID, in orchestration.SpawnInput) (agent.Agent, error)
	Branch(ctx context.Context, caller agent.ID, name branch.Name) (branch.Name, error)
	Message(ctx context.Context, caller agent.ID, to agent.Name, text string) error
	Members(ctx context.Context, caller agent.ID) ([]orchestration.Member, error)
}

// queuedNote は、ws_msg が溜まっただけ(session.ErrQueued)のときに返す文。受け付けたので送り直させない。
const queuedNote = "受け付けました。相手を起動できなかったので溜めてあり、次に起動したときに届きます。送り直さないでください。"

// terminalNote は、ws_msg の宛先がターミナルで操作中で溜めただけ(session.ErrQueuedInTerminal)のときに返す文。%s は宛先。
const terminalNote = "%s はターミナルで操作中なので溜めました。アプリに戻ったときに届きます。送り直さないでください。"

// readTimeout は接続してから要求の 1 行を読み終えるまでの上限。MCP サーバーはつないですぐに書く。
var readTimeout = 10 * time.Second

const (
	// writeTimeout は応答を書く上限。Handler の処理の時間は含めない(ws_spawn は時間がかかる)。
	writeTimeout = 10 * time.Second
	// maxRequest は要求の 1 行の大きさの上限。
	maxRequest = 1 << 20
	// probeTimeout は、待ち受ける前に、ほかの tsumugi がソケットで待ち受けていないかを確かめる接続の上限。
	probeTimeout = 200 * time.Millisecond
)

type Server struct {
	ln     net.Listener
	h      Handler
	ctx    context.Context
	cancel context.CancelFunc

	mu     sync.Mutex
	closed bool
	wg     sync.WaitGroup
}

// Listen は socket の残骸を消してから、自分だけが読み書きできる(0600)ソケットで待ち受ける。
// socket に別の tsumugi がつながるときは、消さずにエラーを返す(消すと、そちらのエージェントの ws_* が届かなくなる)。
func Listen(socket fspath.Abs, h Handler) (*Server, error) {
	path := socket.String()
	if conn, err := net.DialTimeout("unix", path, probeTimeout); err == nil {
		_ = conn.Close()
		return nil, fmt.Errorf("別の tsumugi が動いています。ソケット %s を使えません", path)
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, fmt.Errorf("ソケットの残骸 %s を消せません: %w", path, err)
	}
	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, fmt.Errorf("ソケット %s で待ち受けられません: %w", path, err)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("ソケット %s のパーミッションを変えられません: %w", path, err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Server{ln: ln, h: h, ctx: ctx, cancel: cancel}, nil
}

// Serve は Close されるまで接続を受け、接続ごとに goroutine で 1 往復する。
func (s *Server) Serve() {
	for {
		conn, err := s.ln.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return
			}
			slog.Error("ソケットの接続を受けられません", "err", err)
			time.Sleep(100 * time.Millisecond)
			continue
		}
		s.mu.Lock()
		if s.closed {
			s.mu.Unlock()
			_ = conn.Close()
			return
		}
		s.wg.Add(1)
		s.mu.Unlock()
		go func() {
			defer s.wg.Done()
			s.serveConn(conn)
		}()
	}
}

// Close は待ち受けをやめ、処理中の要求の ctx を取り消し、それらが返るまで待つ。
// 返ったあとは、ソケットから新しいエージェントが増えることも、メッセージが届くこともない。
func (s *Server) Close() error {
	s.mu.Lock()
	s.closed = true
	s.mu.Unlock()
	err := s.ln.Close()
	s.cancel()
	s.wg.Wait()
	return err
}

func (s *Server) serveConn(conn net.Conn) {
	defer func() { _ = conn.Close() }()
	res := s.respond(conn)
	if err := conn.SetWriteDeadline(time.Now().Add(writeTimeout)); err != nil {
		slog.Warn("ソケットの応答の期限を決められません", "err", err)
		return
	}
	if err := json.NewEncoder(conn).Encode(res); err != nil {
		slog.Warn("ソケットに応答を書けません", "err", err)
	}
}

// respond は要求を 1 行読んで処理する。処理中の panic は、サーバーを落とさずにエラーの応答にする。
func (s *Server) respond(conn net.Conn) (res wsproto.Response) {
	if err := conn.SetReadDeadline(time.Now().Add(readTimeout)); err != nil {
		return failure(err)
	}
	var req wsproto.Request
	if err := json.NewDecoder(io.LimitReader(conn, maxRequest)).Decode(&req); err != nil {
		return wsproto.Response{Error: "要求の JSON が正しくありません"}
	}
	defer func() {
		if r := recover(); r != nil {
			slog.Error("ソケットの要求の処理で panic しました", "op", req.Op, "panic", r, "stack", string(debug.Stack()))
			res = wsproto.Response{Error: "予期しないエラーが起きました"}
		}
	}()
	return s.handle(req)
}

func (s *Server) handle(req wsproto.Request) wsproto.Response {
	caller, err := agent.ParseID(req.Agent)
	if err != nil {
		return failure(err)
	}
	switch req.Op {
	case wsproto.OpSpawn:
		var br branch.Name // 空は「渡していない」
		if req.Branch != "" {
			if br, err = branch.NewName(req.Branch); err != nil {
				return failure(err)
			}
		}
		a, err := s.h.Spawn(s.ctx, caller, orchestration.SpawnInput{Repo: req.Repo, Branch: br, Instruction: req.Text})
		if err != nil {
			return failure(err)
		}
		return wsproto.Response{OK: true, Name: a.Name.String()}
	case wsproto.OpBranch:
		name, err := branch.NewName(req.Branch)
		if err != nil {
			return failure(err)
		}
		cut, err := s.h.Branch(s.ctx, caller, name)
		if err != nil {
			return failure(err)
		}
		return wsproto.Response{OK: true, Name: cut.String()}
	case wsproto.OpMsg:
		to, err := agent.NewName(req.To)
		if err != nil {
			return failure(err)
		}
		if err := s.h.Message(s.ctx, caller, to, req.Text); err != nil {
			// 業務上の分岐: 宛先の記録と溜め置きには入ったので、受け付けたと答える
			if errors.Is(err, session.ErrQueuedInTerminal) {
				return wsproto.Response{OK: true, Note: fmt.Sprintf(terminalNote, to)}
			}
			if errors.Is(err, session.ErrQueued) {
				slog.Warn("ws_msg の宛先を起動できず、溜めました", "caller", caller.String(), "to", to.String(), "err", err)
				return wsproto.Response{OK: true, Note: queuedNote}
			}
			return failure(err)
		}
		return wsproto.Response{OK: true}
	case wsproto.OpLs:
		ms, err := s.h.Members(s.ctx, caller)
		if err != nil {
			return failure(err)
		}
		return wsproto.Response{OK: true, Text: orchestration.MembersText(ms)}
	}
	return wsproto.Response{Error: fmt.Sprintf("知らない操作 %q です", req.Op)}
}

// failure は理由をオーケストレーターやエージェントに見せる応答にする。
func failure(err error) wsproto.Response {
	return wsproto.Response{Error: err.Error()}
}
