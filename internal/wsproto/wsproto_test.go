package wsproto_test

import (
	"bufio"
	"encoding/json"
	"io"
	"net"
	"os"
	"path/filepath"
	"testing"

	"github.com/kukv/tsumugi/internal/wsproto"
)

// socketPath は短い一時ディレクトリのソケットのパスを返す(macOS のソケットのパスは 104 バイトまで)。
func socketPath(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "ws")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return filepath.Join(dir, "ws.sock")
}

// serveOnce は 1 回だけ接続を受け、届いた 1 行を got に送り、reply をそのまま書いて閉じる。
func serveOnce(t *testing.T, reply string) (sock string, got <-chan string) {
	t.Helper()
	sock = socketPath(t)
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	ch := make(chan string, 1)
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			ch <- ""
			return
		}
		defer func() { _ = conn.Close() }()
		line, _ := bufio.NewReader(conn).ReadString('\n')
		ch <- line
		_, _ = io.WriteString(conn, reply)
	}()
	return sock, ch
}

func TestCallSendsOneLineAndReadsOneLine(t *testing.T) {
	sock, got := serveOnce(t, `{"ok":true,"name":"br-cluster","members":[{"name":"br-cluster","repo":"github.com/kukv/br-cluster","branch":"fix-login","status":"idle"}]}`+"\n")

	res, err := wsproto.Call(sock, wsproto.Request{Op: "spawn", Agent: "id-1", Repo: "br-cluster", Text: "直して"})
	if err != nil {
		t.Fatal(err)
	}
	wantMember := wsproto.Member{Name: "br-cluster", Repo: "github.com/kukv/br-cluster", Branch: "fix-login", Status: "idle"}
	if !res.OK || res.Name != "br-cluster" || len(res.Members) != 1 || res.Members[0] != wantMember {
		t.Fatalf("res = %+v", res)
	}

	line := <-got
	var req map[string]string
	if err := json.Unmarshal([]byte(line), &req); err != nil || line[len(line)-1] != '\n' {
		t.Fatalf("送った行 %q: %v", line, err)
	}
	if req["op"] != "spawn" || req["agent"] != "id-1" || req["repo"] != "br-cluster" || req["text"] != "直して" {
		t.Fatalf("送った行 = %q", line)
	}
}

func TestCallFails(t *testing.T) {
	t.Run("つながらない", func(t *testing.T) {
		if _, err := wsproto.Call(socketPath(t), wsproto.Request{Op: "ls"}); err == nil {
			t.Fatal("err = nil")
		}
	})
	t.Run("壊れた応答", func(t *testing.T) {
		sock, _ := serveOnce(t, "{not json\n")
		if _, err := wsproto.Call(sock, wsproto.Request{Op: "ls"}); err == nil {
			t.Fatal("err = nil")
		}
	})
	t.Run("応答なしで閉じた", func(t *testing.T) {
		sock, _ := serveOnce(t, "")
		if _, err := wsproto.Call(sock, wsproto.Request{Op: "ls"}); err == nil {
			t.Fatal("err = nil")
		}
	})
}
