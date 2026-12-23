package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/kukv/tsumugi/internal/app/orchestration"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/fspathtest"
	"github.com/kukv/tsumugi/internal/wsproto"
)

// socketPath は短い一時ディレクトリのソケットのパスを返す。
// macOS のソケットのパスは 104 バイトまでで、t.TempDir() はテスト名を含んで長すぎる。
func socketPath(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "ws")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return filepath.Join(dir, "ws.sock")
}

// fakeApp はアプリのソケットの代わり。届いた要求を記録し、決めた応答を返す。
type fakeApp struct {
	mu   sync.Mutex
	reqs []wsproto.Request
	res  wsproto.Response
}

func (f *fakeApp) requests() []wsproto.Request {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.reqs)
}

func serveFake(t *testing.T, res wsproto.Response) (*fakeApp, string) {
	t.Helper()
	sock := socketPath(t)
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	f := &fakeApp{res: res}
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			var req wsproto.Request
			if err := json.NewDecoder(conn).Decode(&req); err == nil {
				f.mu.Lock()
				f.reqs = append(f.reqs, req)
				f.mu.Unlock()
				_ = json.NewEncoder(conn).Encode(f.res)
			}
			_ = conn.Close()
		}
	}()
	return f, sock
}

func envOf(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

// connect は getenv で組んだサーバーにメモリ上でつないだクライアントを返す。
func connect(t *testing.T, getenv func(string) string) *sdk.ClientSession {
	t.Helper()
	ctx := context.Background()
	st, ct := sdk.NewInMemoryTransports()
	ss, err := newServer(getenv).Connect(ctx, st, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ss.Close() })
	cs, err := sdk.NewClient(&sdk.Implementation{Name: "test", Version: "v0"}, nil).Connect(ctx, ct, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cs.Close() })
	return cs
}

func callTool(t *testing.T, cs *sdk.ClientSession, name string, args map[string]any) *sdk.CallToolResult {
	t.Helper()
	res, err := cs.CallTool(context.Background(), &sdk.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func textOf(t *testing.T, res *sdk.CallToolResult) string {
	t.Helper()
	if len(res.Content) != 1 {
		t.Fatalf("content = %+v", res.Content)
	}
	tc, ok := res.Content[0].(*sdk.TextContent)
	if !ok {
		t.Fatalf("content[0] = %T", res.Content[0])
	}
	return tc.Text
}

func env(sock, role string) func(string) string {
	return envOf(map[string]string{"WS_SOCKET": sock, "WS_AGENT_ID": "agent-1", "WS_ROLE": role})
}

func TestToolsByRole(t *testing.T) {
	cases := []struct {
		role string
		want []string
	}{
		{"agent", []string{"ws_branch", "ws_ls", "ws_msg"}},
		{"orchestrator", []string{"ws_ls", "ws_msg", "ws_spawn"}},
		{"", []string{"ws_ls", "ws_msg"}},
	}
	for _, c := range cases {
		t.Run(c.role, func(t *testing.T) {
			cs := connect(t, env("/nonexistent.sock", c.role))
			res, err := cs.ListTools(context.Background(), nil)
			if err != nil {
				t.Fatal(err)
			}
			var got []string
			props := map[string][]string{}
			for _, tool := range res.Tools {
				got = append(got, tool.Name)
				if tool.Description == "" {
					t.Errorf("%s の説明が空", tool.Name)
				}
				b, err := json.Marshal(tool.InputSchema)
				if err != nil {
					t.Fatal(err)
				}
				var schema struct {
					Properties map[string]any `json:"properties"`
					Required   []string       `json:"required"`
				}
				if err := json.Unmarshal(b, &schema); err != nil {
					t.Fatal(err)
				}
				if tool.Name == "ws_branch" && !slices.Equal(schema.Required, []string{"name"}) {
					t.Errorf("ws_branch の必須の引数 = %v", schema.Required)
				}
				for k := range schema.Properties {
					props[tool.Name] = append(props[tool.Name], k)
				}
				slices.Sort(props[tool.Name])
			}
			slices.Sort(got)
			if !slices.Equal(got, c.want) {
				t.Fatalf("tools = %v, want %v", got, c.want)
			}
			// timeline.Build は ws_msg の入力の to と text を読むので、引数の名前は変えられない
			if p := props["ws_msg"]; !slices.Equal(p, []string{"text", "to"}) {
				t.Errorf("ws_msg の引数 = %v", p)
			}
			if p := props["ws_ls"]; len(p) != 0 {
				t.Errorf("ws_ls の引数 = %v", p)
			}
			if p, ok := props["ws_spawn"]; ok && !slices.Equal(p, []string{"branch", "instruction", "repo"}) {
				t.Errorf("ws_spawn の引数 = %v", p)
			}
			if p, ok := props["ws_branch"]; ok && !slices.Equal(p, []string{"name"}) {
				t.Errorf("ws_branch の引数 = %v", p)
			}
		})
	}
}

func TestMsgForwardsToSocket(t *testing.T) {
	app, sock := serveFake(t, wsproto.Response{OK: true})
	cs := connect(t, env(sock, "agent"))
	res := callTool(t, cs, "ws_msg", map[string]any{"to": "orchestrator", "text": "終わりました"})
	if res.IsError {
		t.Fatalf("error: %s", textOf(t, res))
	}
	if got := textOf(t, res); got != "orchestrator に送りました" {
		t.Errorf("text = %q", got)
	}
	if res.StructuredContent != nil {
		t.Errorf("structuredContent = %v", res.StructuredContent)
	}
	want := wsproto.Request{Op: wsproto.OpMsg, Agent: "agent-1", To: "orchestrator", Text: "終わりました"}
	if got := app.requests(); len(got) != 1 || got[0] != want {
		t.Errorf("requests = %+v", got)
	}
}

// TestMsgQueuedReturnsNote は、受け付けたが溜まっただけのとき、エラーにせずアプリの補足の文を返すことを確かめる。
// エラーにすると、送り手が送り直して二重に届く。
func TestMsgQueuedReturnsNote(t *testing.T) {
	_, sock := serveFake(t, wsproto.Response{OK: true, Note: "溜めてあります。送り直さないでください。"})
	cs := connect(t, env(sock, "orchestrator"))
	res := callTool(t, cs, "ws_msg", map[string]any{"to": "br-cluster", "text": "進み具合は?"})
	if res.IsError {
		t.Fatalf("error: %s", textOf(t, res))
	}
	if got := textOf(t, res); got != "溜めてあります。送り直さないでください。" {
		t.Errorf("text = %q", got)
	}
}

func TestSpawnForwardsToSocket(t *testing.T) {
	app, sock := serveFake(t, wsproto.Response{OK: true, Name: "br-cluster"})
	cs := connect(t, env(sock, "orchestrator"))
	res := callTool(t, cs, "ws_spawn", map[string]any{"repo": "/src/br-cluster", "branch": "align-url", "instruction": "ログインを直して"})
	if res.IsError {
		t.Fatalf("error: %s", textOf(t, res))
	}
	if got := textOf(t, res); !strings.Contains(got, "br-cluster") {
		t.Errorf("text = %q", got)
	}
	want := wsproto.Request{Op: wsproto.OpSpawn, Agent: "agent-1", Repo: "/src/br-cluster", Branch: "align-url", Text: "ログインを直して"}
	if got := app.requests(); len(got) != 1 || got[0] != want {
		t.Errorf("requests = %+v", got)
	}

	// branch は任意の引数。省くと空のまま送る
	res = callTool(t, cs, "ws_spawn", map[string]any{"repo": "structure", "instruction": "直して"})
	if res.IsError {
		t.Fatalf("error: %s", textOf(t, res))
	}
	if got := app.requests(); len(got) != 2 || got[1].Branch != "" || got[1].Repo != "structure" {
		t.Errorf("requests = %+v", got)
	}
}

func TestBranchForwardsToSocket(t *testing.T) {
	app, sock := serveFake(t, wsproto.Response{OK: true, Name: "align-url"})
	cs := connect(t, env(sock, "agent"))
	res := callTool(t, cs, "ws_branch", map[string]any{"name": "align-url"})
	if res.IsError {
		t.Fatalf("error: %s", textOf(t, res))
	}
	if got := textOf(t, res); got != "ブランチ align-url を切りました。このブランチで作業してください" {
		t.Errorf("text = %q", got)
	}
	want := wsproto.Request{Op: wsproto.OpBranch, Agent: "agent-1", Branch: "align-url"}
	if got := app.requests(); len(got) != 1 || got[0] != want {
		t.Errorf("requests = %+v", got)
	}
}

// アプリが断ったら、その理由をツールのエラーにする(切れたと伝えない)。
func TestBranchErrorFromApp(t *testing.T) {
	_, sock := serveFake(t, wsproto.Response{Error: "もうブランチ x にいます"})
	res := callTool(t, connect(t, env(sock, "agent")), "ws_branch", map[string]any{"name": "align-url"})
	if !res.IsError || !strings.Contains(textOf(t, res), "もうブランチ x にいます") {
		t.Errorf("IsError=%v text=%q", res.IsError, textOf(t, res))
	}
}

// lsMember はテストの ws_ls に載せるエージェント 1 体。
func lsMember(t *testing.T, name, owner string, st agent.Status) orchestration.Member {
	t.Helper()
	n, err := agent.NewName(name)
	if err != nil {
		t.Fatal(err)
	}
	r, err := repo.NewPath(fspathtest.Path("/ghq/github.com/" + owner + "/" + name))
	if err != nil {
		t.Fatal(err)
	}
	dir, err := fspath.NewAbs(fspathtest.Path("/ws/alpha/tasks/fix-login/" + name))
	if err != nil {
		t.Fatal(err)
	}
	br, err := branch.NewName("fix-login")
	if err != nil {
		t.Fatal(err)
	}
	base, err := branch.NewName("main")
	if err != nil {
		t.Fatal(err)
	}
	return orchestration.Member{Agent: agent.New(agent.NewID(), n, r, dir, dir, br, base), Status: st}
}

// ws_ls は、エージェントからでもオーケストレーターからでも、アプリが組んだ一覧の文(orchestration.MembersText)をそのまま返す。
func TestLsReturnsAppText(t *testing.T) {
	for _, role := range []string{"agent", "orchestrator"} {
		for _, ms := range [][]orchestration.Member{
			{lsMember(t, "br-cluster", "bright-room", agent.StatusWorking), lsMember(t, "zitadel-tf", "kukv", agent.StatusIdle)},
			nil,
		} {
			want := orchestration.MembersText(ms)
			app, sock := serveFake(t, wsproto.Response{OK: true, Text: want})
			cs := connect(t, env(sock, role))
			res := callTool(t, cs, "ws_ls", nil)
			if res.IsError {
				t.Fatalf("%s: error: %s", role, textOf(t, res))
			}
			if got := textOf(t, res); got != want {
				t.Errorf("%s: text = %q, want %q", role, got, want)
			}
			if reqs := app.requests(); len(reqs) != 1 || reqs[0] != (wsproto.Request{Op: wsproto.OpLs, Agent: "agent-1"}) {
				t.Errorf("%s: requests = %+v", role, reqs)
			}
		}
	}
}

func TestToolErrorFromApp(t *testing.T) {
	_, sock := serveFake(t, wsproto.Response{OK: false, Error: "エージェントは 5 体までです"})
	cs := connect(t, env(sock, "orchestrator"))
	for _, c := range []struct {
		name string
		args map[string]any
	}{
		{"ws_msg", map[string]any{"to": "br-cluster", "text": "やって"}},
		{"ws_spawn", map[string]any{"repo": "br-cluster", "instruction": "やって"}},
		{"ws_ls", nil},
	} {
		res := callTool(t, cs, c.name, c.args)
		if !res.IsError {
			t.Errorf("%s: IsError が false", c.name)
		}
		if got := textOf(t, res); !strings.Contains(got, "エージェントは 5 体までです") {
			t.Errorf("%s: text = %q", c.name, got)
		}
	}
}

// TestToolErrorWhenUnreachable は、アプリにつなげないとき、理由つきのツールのエラーになることを確かめる。
func TestToolErrorWhenUnreachable(t *testing.T) {
	cs := connect(t, env(socketPath(t), "agent"))
	res := callTool(t, cs, "ws_msg", map[string]any{"to": "orchestrator", "text": "終わりました"})
	if !res.IsError {
		t.Fatal("IsError が false")
	}
	if got := textOf(t, res); !strings.Contains(got, "tsumugi につなげません") {
		t.Errorf("text = %q", got)
	}
}

func TestOutsideTsumugi(t *testing.T) {
	app, sock := serveFake(t, wsproto.Response{OK: true})
	for name, e := range map[string]map[string]string{
		"WS_SOCKET が無い":   {"WS_AGENT_ID": "agent-1", "WS_ROLE": "orchestrator"},
		"WS_AGENT_ID が無い": {"WS_SOCKET": sock, "WS_ROLE": "orchestrator"},
	} {
		t.Run(name, func(t *testing.T) {
			cs := connect(t, envOf(e))
			for _, c := range []struct {
				name string
				args map[string]any
			}{
				{"ws_msg", map[string]any{"to": "orchestrator", "text": "終わりました"}},
				{"ws_spawn", map[string]any{"repo": "br-cluster", "instruction": "やって"}},
				{"ws_ls", nil},
			} {
				res := callTool(t, cs, c.name, c.args)
				if !res.IsError || textOf(t, res) != "tsumugi の外では使えません" {
					t.Errorf("%s: IsError=%v text=%q", c.name, res.IsError, textOf(t, res))
				}
			}
		})
	}
	if reqs := app.requests(); len(reqs) != 0 {
		t.Errorf("ソケットに要求が届いた: %+v", reqs)
	}
}

// TestRunServesStdio は Run が in と out で MCP を話し、in が閉じたら 0 で終わることを確かめる。
// out は MCP の通信路なので、JSON-RPC の行以外を書いてはいけない。
func TestRunServesStdio(t *testing.T) {
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	done := make(chan int, 1)
	go func() {
		done <- Run(context.Background(), inR, outW, envOf(nil))
		_ = outW.Close()
	}()

	lines := make(chan string)
	go func() {
		sc := bufio.NewScanner(outR)
		for sc.Scan() {
			lines <- sc.Text()
		}
		close(lines)
	}()
	readLine := func() string {
		t.Helper()
		select {
		case l, ok := <-lines:
			if !ok {
				t.Fatal("out が閉じた")
			}
			return l
		case <-time.After(5 * time.Second):
			t.Fatal("応答が来ない")
		}
		return ""
	}
	send := func(s string) {
		t.Helper()
		if _, err := io.WriteString(inW, s+"\n"); err != nil {
			t.Fatal(err)
		}
	}

	send(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"v0"}}}`)
	var init struct {
		ID     int `json:"id"`
		Result struct {
			ServerInfo struct {
				Name string `json:"name"`
			} `json:"serverInfo"`
		} `json:"result"`
	}
	if l := readLine(); json.Unmarshal([]byte(l), &init) != nil || init.ID != 1 || init.Result.ServerInfo.Name != "ws" {
		t.Fatalf("initialize の応答 = %s", l)
	}
	send(`{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}`)
	send(`{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}`)
	var list struct {
		ID     int `json:"id"`
		Result struct {
			Tools []struct {
				Name string `json:"name"`
			} `json:"tools"`
		} `json:"result"`
	}
	if l := readLine(); json.Unmarshal([]byte(l), &list) != nil || list.ID != 2 || len(list.Result.Tools) != 2 {
		t.Fatalf("tools/list の応答 = %s", l)
	}
	_ = inW.Close()

	select {
	case code := <-done:
		if code != 0 {
			t.Errorf("exit = %d", code)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("in を閉じても終わらない")
	}
	for l := range lines {
		t.Errorf("余計な出力: %q", l)
	}
}
