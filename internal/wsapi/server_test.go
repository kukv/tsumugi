package wsapi_test

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/app/orchestration"
	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/fspathtest"
	"github.com/kukv/tsumugi/internal/wsapi"
	"github.com/kukv/tsumugi/internal/wsproto"
)

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

// socketPath は一時ディレクトリのソケットのパスを返す。
// macOS のソケットのパスは 104 バイトまでで、t.TempDir() はテスト名を含んで長すぎるので、短い一時ディレクトリを使う。
func socketPath(t *testing.T) fspath.Abs {
	t.Helper()
	dir, err := os.MkdirTemp("", "ws")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return must(fspath.NewAbs(filepath.Join(dir, "ws.sock")))
}

func newAgent(name string) agent.Agent {
	return agent.New(agent.NewID(), must(agent.NewName(name)), must(repo.NewPath(fspathtest.Path("/ghq/github.com/kukv/"+name))),
		must(fspath.NewAbs(fspathtest.Path("/ghq/github.com/kukv/"+name))), must(fspath.NewAbs(fspathtest.Path("/ws/tasks/fix-login/"+name))),
		must(branch.NewName("fix-login")), must(branch.NewName("main")))
}

// fakeHandler は渡された引数を記録し、決めた値かエラーを返す。
type fakeHandler struct {
	mu sync.Mutex

	spawned agent.Agent
	cut     branch.Name
	members []orchestration.Member
	err     error
	panics  bool

	calls []string
}

func (f *fakeHandler) record(call string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.panics {
		panic("こわれた")
	}
	f.calls = append(f.calls, call)
}

func (f *fakeHandler) Spawn(_ context.Context, caller agent.ID, in orchestration.SpawnInput) (agent.Agent, error) {
	f.record(fmt.Sprintf("spawn %s %s [%s] %s", caller, in.Repo, in.Branch, in.Instruction))
	if f.err != nil {
		return agent.Agent{}, f.err
	}
	return f.spawned, nil
}

func (f *fakeHandler) Branch(_ context.Context, caller agent.ID, name branch.Name) (branch.Name, error) {
	f.record(fmt.Sprintf("branch %s %s", caller, name))
	if f.err != nil {
		return branch.Name{}, f.err
	}
	return f.cut, nil
}

func (f *fakeHandler) Message(_ context.Context, caller agent.ID, to agent.Name, text string) error {
	f.record(fmt.Sprintf("msg %s %s %s", caller, to, text))
	return f.err
}

func (f *fakeHandler) Members(_ context.Context, caller agent.ID) ([]orchestration.Member, error) {
	f.record(fmt.Sprintf("ls %s", caller))
	if f.err != nil {
		return nil, f.err
	}
	return f.members, nil
}

func (f *fakeHandler) Calls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

// quietLog はテストの間だけ slog の出力を捨てる(わざと起こしたエラーのログでテストの出力を汚さない)。
func quietLog(t *testing.T) {
	t.Helper()
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(io.Discard, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })
}

func serve(t *testing.T, h wsapi.Handler) string {
	t.Helper()
	sock := socketPath(t)
	s, err := wsapi.Listen(sock, h)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		s.Serve()
		close(done)
	}()
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Errorf("Close: %v", err)
		}
		<-done
	})
	return sock.String()
}

func call(t *testing.T, sock string, req wsproto.Request) wsproto.Response {
	t.Helper()
	res, err := wsproto.Call(sock, req)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

// rawCall は 1 行をそのまま送り、返ってきた 1 行を返す。
func rawCall(t *testing.T, sock, line string) string {
	t.Helper()
	conn, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	if _, err := io.WriteString(conn, line); err != nil {
		t.Fatal(err)
	}
	got, err := bufio.NewReader(conn).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func TestServerRoundTrip(t *testing.T) {
	br := newAgent("br-cluster")
	zt := newAgent("zitadel-tf")
	h := &fakeHandler{
		spawned: br,
		cut:     must(branch.NewName("align-url")),
		members: []orchestration.Member{{Agent: br, Status: agent.StatusIdle}, {Agent: zt, Status: agent.StatusWorking}},
	}
	sock := serve(t, h)
	caller := agent.NewID().String()

	if res := call(t, sock, wsproto.Request{Op: "spawn", Agent: caller, Repo: "br-cluster", Branch: "align-url", Text: "ログインを直して"}); !res.OK || res.Name != "br-cluster" || res.Error != "" {
		t.Fatalf("spawn = %+v", res)
	}
	if res := call(t, sock, wsproto.Request{Op: "spawn", Agent: caller, Repo: "zitadel-tf", Text: "直して"}); !res.OK {
		t.Fatalf("branch の無い spawn = %+v", res)
	}
	if res := call(t, sock, wsproto.Request{Op: "msg", Agent: caller, To: "zitadel-tf", Text: "進み具合は?"}); !res.OK || res.Error != "" || res.Note != "" {
		t.Fatalf("msg = %+v", res)
	}
	if res := call(t, sock, wsproto.Request{Op: "branch", Agent: caller, Branch: "align-url"}); !res.OK || res.Name != "align-url" || res.Error != "" {
		t.Fatalf("branch = %+v", res)
	}
	// ls は、昇格の引き継ぎと同じ一覧の文を返す
	res := call(t, sock, wsproto.Request{Op: "ls", Agent: caller})
	if want := orchestration.MembersText(h.members); !res.OK || res.Text != want {
		t.Fatalf("ls = %+v, want text %q", res, want)
	}

	wantCalls := []string{
		"spawn " + caller + " br-cluster [align-url] ログインを直して",
		"spawn " + caller + " zitadel-tf [] 直して",
		"msg " + caller + " zitadel-tf 進み具合は?",
		"branch " + caller + " align-url",
		"ls " + caller,
	}
	if got := h.Calls(); !reflect.DeepEqual(got, wantCalls) {
		t.Fatalf("calls = %q, want %q", got, wantCalls)
	}
}

func TestServerMessageQueuedIsAccepted(t *testing.T) {
	quietLog(t)
	h := &fakeHandler{err: fmt.Errorf("%w: %w", session.ErrQueued, errors.New("起動できない"))}
	sock := serve(t, h)
	caller := agent.NewID().String()

	res := call(t, sock, wsproto.Request{Op: "msg", Agent: caller, To: "orchestrator", Text: "終わりました"})
	if !res.OK || res.Error != "" || res.Note != "受け付けました。相手を起動できなかったので溜めてあり、次に起動したときに届きます。送り直さないでください。" {
		t.Fatalf("msg = %+v", res)
	}

	// spawn の ErrQueued は、やり直さないことを書いたエラーのまま返す
	res = call(t, sock, wsproto.Request{Op: "spawn", Agent: caller, Repo: "br-cluster", Text: "直して"})
	if res.OK || res.Error != h.err.Error() || res.Note != "" {
		t.Fatalf("spawn = %+v", res)
	}
}

func TestServerMessageQueuedInTerminalIsAccepted(t *testing.T) {
	h := &fakeHandler{err: session.ErrQueuedInTerminal}
	sock := serve(t, h)

	res := call(t, sock, wsproto.Request{Op: "msg", Agent: agent.NewID().String(), To: "br-cluster", Text: "進み具合は?"})
	want := "br-cluster はターミナルで操作中なので溜めました。アプリに戻ったときに届きます。送り直さないでください。"
	if !res.OK || res.Error != "" || res.Note != want {
		t.Fatalf("msg = %+v", res)
	}
}

func TestServerReturnsErrorLine(t *testing.T) {
	h := &fakeHandler{err: fmt.Errorf("%w: エージェントは 5 体までです", domain.ErrConflict)}
	sock := serve(t, h)
	caller := agent.NewID().String()

	t.Run("Handler のエラーは理由の文を返す", func(t *testing.T) {
		for _, req := range []wsproto.Request{
			{Op: "spawn", Agent: caller, Repo: "br-cluster", Text: "直して"},
			{Op: "msg", Agent: caller, To: "orchestrator", Text: "終わりました"},
			{Op: "branch", Agent: caller, Branch: "align-url"},
			{Op: "ls", Agent: caller},
		} {
			res := call(t, sock, req)
			if res.OK || res.Error != "いまの状態ではできません: エージェントは 5 体までです" {
				t.Fatalf("%s = %+v", req.Op, res)
			}
		}
	})

	before := len(h.Calls())
	cases := []struct {
		name string
		req  wsproto.Request
		want string
	}{
		{"形の悪い agent", wsproto.Request{Op: "ls", Agent: "not-a-uuid"}, `エージェントの ID "not-a-uuid" が正しくありません`},
		{"空の agent", wsproto.Request{Op: "ls"}, `エージェントの ID "" が正しくありません`},
		{"知らない Op", wsproto.Request{Op: "rm", Agent: caller}, `知らない操作 "rm" です`},
		{"形の悪い宛先", wsproto.Request{Op: "msg", Agent: caller, To: "a b", Text: "x"}, `エージェントの名前 "a b" は使えません`},
		{"形の悪いブランチ名", wsproto.Request{Op: "spawn", Agent: caller, Repo: "br-cluster", Branch: "a..b", Text: "x"}, `ブランチ名 "a..b" は使えません`},
		{"ws_branch の形の悪い名前", wsproto.Request{Op: "branch", Agent: caller, Branch: "a..b"}, `ブランチ名 "a..b" は使えません`},
		{"ws_branch の空の名前", wsproto.Request{Op: "branch", Agent: caller}, `ブランチ名 "" は使えません`},
		{"空の宛先", wsproto.Request{Op: "msg", Agent: caller, Text: "x"}, "エージェントの名前が空です"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			res := call(t, sock, c.req)
			if res.OK || !strings.Contains(res.Error, c.want) {
				t.Fatalf("got %+v, want error containing %q", res, c.want)
			}
		})
	}
	if got := len(h.Calls()); got != before {
		t.Fatalf("検証に失敗した要求で Handler が呼ばれた: %q", h.Calls()[before:])
	}

	t.Run("壊れた JSON", func(t *testing.T) {
		got := rawCall(t, sock, "{not json\n")
		if !strings.Contains(got, `"ok":false`) || !strings.Contains(got, "要求の JSON が正しくありません") {
			t.Fatalf("got %q", got)
		}
	})

	t.Run("サーバーは落ちていない", func(t *testing.T) {
		if res := call(t, sock, wsproto.Request{Op: "ls", Agent: caller}); res.Error == "" {
			t.Fatalf("got %+v", res)
		}
	})
}

func TestServerSurvivesPanic(t *testing.T) {
	quietLog(t)
	h := &fakeHandler{panics: true, members: []orchestration.Member{}}
	sock := serve(t, h)
	caller := agent.NewID().String()

	res := call(t, sock, wsproto.Request{Op: "ls", Agent: caller})
	if res.OK || res.Error != "予期しないエラーが起きました" {
		t.Fatalf("got %+v", res)
	}

	h.mu.Lock()
	h.panics = false
	h.mu.Unlock()
	if res := call(t, sock, wsproto.Request{Op: "ls", Agent: caller}); !res.OK {
		t.Fatalf("panic のあとの要求 = %+v", res)
	}
}

func TestServerDropsIdleConnection(t *testing.T) {
	wsapi.SetReadTimeoutForTest(t, 100*time.Millisecond)
	sock := serve(t, &fakeHandler{})
	conn, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()

	// 何も送らない接続は、読む期限が来たらサーバーが閉じる
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	got, err := io.ReadAll(conn)
	if err != nil {
		t.Fatalf("サーバーが閉じずに読む期限が来た: %v", err)
	}
	if !strings.Contains(string(got), `"ok":false`) {
		t.Fatalf("got %q", got)
	}
}

func TestListenRemovesStaleSocketAndRestrictsMode(t *testing.T) {
	sock := socketPath(t)
	if err := os.WriteFile(sock.String(), []byte("残骸"), 0o644); err != nil {
		t.Fatal(err)
	}

	s, err := wsapi.Listen(sock, &fakeHandler{})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	// 残骸を消して待ち受けられたことまでは Windows でも確かめる。権限は Windows では効かない
	if runtime.GOOS == "windows" {
		t.Skip("Windows ではソケットの権限を確かめない")
	}
	fi, err := os.Stat(sock.String())
	if err != nil {
		t.Fatal(err)
	}
	if fi.Mode()&os.ModeSocket == 0 {
		t.Fatalf("ソケットでない: %v", fi.Mode())
	}
	if got := fi.Mode().Perm(); got != 0o600 {
		t.Fatalf("perm = %o, want 600", got)
	}
}

// ほかの tsumugi が待ち受けているソケットは消さずに断る(消すと、そちらのエージェントの ws_* が届かなくなる)
func TestListenRefusesRunningServer(t *testing.T) {
	quietLog(t)
	sock := socketPath(t)
	first, err := wsapi.Listen(sock, &fakeHandler{})
	if err != nil {
		t.Fatal(err)
	}
	go first.Serve()
	t.Cleanup(func() { _ = first.Close() })

	second, err := wsapi.Listen(sock, &fakeHandler{})
	if err == nil {
		_ = second.Close()
		t.Fatal("動いているソケットの上で待ち受けた")
	}
	if !strings.Contains(err.Error(), "別の tsumugi が動いています") {
		t.Errorf("err = %v, want 別の tsumugi が動いています", err)
	}
	// 先に動いていた方は、そのまま要求に答える
	if res := call(t, sock.String(), wsproto.Request{Op: "ls", Agent: agent.NewID().String()}); !res.OK {
		t.Errorf("first server stopped answering: %+v", res)
	}
}

func TestCloseStopsServe(t *testing.T) {
	sock := socketPath(t)
	s, err := wsapi.Listen(sock, &fakeHandler{})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		s.Serve()
		close(done)
	}()
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Close のあとも Serve が返らない")
	}
	if _, err := wsproto.Call(sock.String(), wsproto.Request{Op: "ls"}); err == nil {
		t.Fatal("閉じたソケットにつながった")
	}
}

// blockingHandler の Members は、release が閉じるか ctx が取り消されるまで返らない。
type blockingHandler struct {
	fakeHandler
	entered  chan struct{}
	release  chan struct{}
	returned chan struct{}
}

func newBlockingHandler() *blockingHandler {
	return &blockingHandler{entered: make(chan struct{}), release: make(chan struct{}), returned: make(chan struct{})}
}

func (b *blockingHandler) Members(ctx context.Context, _ agent.ID) ([]orchestration.Member, error) {
	defer close(b.returned)
	close(b.entered)
	select {
	case <-b.release:
		return []orchestration.Member{}, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func TestServerDeadlineExcludesHandlerTime(t *testing.T) {
	wsapi.SetReadTimeoutForTest(t, 50*time.Millisecond)
	h := newBlockingHandler()
	sock := serve(t, h)

	go func() {
		<-h.entered
		time.Sleep(200 * time.Millisecond) // 読む期限より長く Handler が処理する
		close(h.release)
	}()
	if res := call(t, sock, wsproto.Request{Op: "ls", Agent: agent.NewID().String()}); !res.OK {
		t.Fatalf("got %+v", res)
	}
}

func TestCloseWaitsForHandlers(t *testing.T) {
	h := newBlockingHandler()
	sock := socketPath(t)
	s, err := wsapi.Listen(sock, h)
	if err != nil {
		t.Fatal(err)
	}
	go s.Serve()

	go func() { _, _ = wsproto.Call(sock.String(), wsproto.Request{Op: "ls", Agent: agent.NewID().String()}) }()
	<-h.entered
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-h.returned:
	default:
		t.Fatal("処理中の Handler が返る前に Close が返った")
	}
}
