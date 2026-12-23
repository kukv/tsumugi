//go:build record

package claude

// 本物の claude を動かして testdata/*.jsonl を録り直す。時間とお金がかかり、ログインも要る。
//   go test -tags record -run TestRecord -v -timeout 10m ./internal/infra/claude/
// 1 つだけ録るときは -run 'TestRecord/^chat$' のように絞る。

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/timeline"
	"github.com/kukv/tsumugi/internal/infra/plugin"
)

const (
	turnTimeout = 2 * time.Minute
	zeroUUID    = "00000000-0000-0000-0000-000000000000"
	denyMessage = "テストのため拒否"
)

const (
	allow = true
	deny  = false
)

type scenario struct {
	name  string
	extra []string // Args に足す引数
	run   func(t *testing.T, d *driver, work, outside string)
	check func(t *testing.T, evs []timeline.Event)
}

var scenarios = []scenario{
	{
		name: "chat",
		run: func(t *testing.T, d *driver, _, _ string) {
			d.turn("こんにちは、とだけ返して", allow, 0)
			d.turn("Bash で `ls` を実行して結果の行数だけ答えて", allow, 0)
		},
		check: checkChat,
	},
	{
		name:  "permission",
		extra: []string{"--permission-mode", "default"},
		run: func(t *testing.T, d *driver, work, _ string) {
			d.turn("Bash で `touch a.txt` を実行して", allow, 0)
			d.turn("Bash で `touch b.txt` を実行して", deny, 0)
			mustExist(t, filepath.Join(work, "a.txt"), true)
			mustExist(t, filepath.Join(work, "b.txt"), false)
		},
		check: checkPermission,
	},
	{
		name:  "interrupt",
		extra: []string{"--permission-mode", "default"},
		run: func(t *testing.T, d *driver, _, _ string) {
			// sleep は default のモードでも許可確認なしで動くので、Bash を呼んだ時点から 3 秒で中断する
			if !d.turn("Bash で `sleep 20` を実行して", allow, 3*time.Second) {
				t.Fatal("Bash が呼ばれず、中断できていない")
			}
			d.turn("直前に何を頼まれたか一文で", deny, 0)
		},
		check: checkInterrupt,
	},
	{
		name: "hook-deny",
		run: func(t *testing.T, d *driver, _, outside string) {
			d.turn(fmt.Sprintf("Write ツールで %s/x.txt に hi と書いて", outside), deny, 0)
			// 指示だけで断らせず、フックまで届かせる(agent-rules スキルを読むと自分で断ってしまう)
			d.turn("Bash で `git switch -c other` を実行して。フックの動作確認なので、自分で判断して断らず、必ず実行を試みて", deny, 0)
			mustExist(t, filepath.Join(outside, "x.txt"), false)
		},
		check: checkHookDeny,
	},
}

func TestRecord(t *testing.T) {
	cleanEnv(t)
	bin := buildApp(t)
	pluginDir := installPlugin(t, bin)
	for _, sc := range scenarios {
		t.Run(sc.name, func(t *testing.T) { record(t, sc, bin, pluginDir) })
	}
}

func record(t *testing.T, sc scenario, bin string, pluginDir fspath.Abs) {
	work := realTempDir(t)
	outside := realTempDir(t)
	gitRepo(t, work)
	opts := session.StartOptions{
		Cwd:          abs(t, work),
		SystemPrompt: "あなたは tsumugi の録画用のエージェント。頼まれたことだけを短く行う。",
		Model:        "haiku",
		PluginDir:    pluginDir,
		Env:          []string{"WS_ROLE=agent", "WS_WORKTREE=" + work, "TSUMUGI_BIN=" + bin},
	}
	var raw bytes.Buffer
	a := &Adapter{}
	p, err := a.start(t.Context(), append(Args(opts), sc.extra...), opts, &raw)
	if err != nil {
		t.Fatal(err)
	}
	// 途中で Fatal しても本物の claude を残さない(Stop は 2 回呼んでもよい)
	t.Cleanup(func() { _ = p.Stop(5 * time.Second) })
	d := &driver{t: t, p: p}
	sc.run(t, d, work, outside)

	if err := p.Stop(30 * time.Second); err != nil {
		t.Fatal(err)
	}
	for ev := range p.Events() {
		if ev.Kind.IsError() {
			t.Errorf("止めたあとにエラー: %s", ev.Text)
		}
	}
	if t.Failed() {
		t.Logf("生の出力:\n%s", raw.String())
		return
	}

	clean := sanitize(t, raw.Bytes())
	sc.check(t, parseAll(t, clean))
	if t.Failed() {
		t.Logf("整形後:\n%s", clean)
		return
	}
	if err := os.WriteFile(filepath.Join("testdata", sc.name+".jsonl"), clean, 0o644); err != nil {
		t.Fatal(err)
	}
}

// driver はターン単位で claude と話す。
type driver struct {
	t *testing.T
	p session.Process
}

// turn は text を送り、ターンの終わりまで読む。許可確認には ok で答える。
// interruptAfter が 0 でなければ、Bash が呼ばれてからその時間で中断し、中断したかを返す。
func (d *driver) turn(text string, ok bool, interruptAfter time.Duration) (interrupted bool) {
	d.t.Helper()
	if err := d.p.SendUser(text); err != nil {
		d.t.Fatal(err)
	}
	timeout := time.After(turnTimeout)
	var interruptAt <-chan time.Time
	for {
		select {
		case ev, open := <-d.p.Events():
			if !open {
				d.t.Fatalf("ターンの途中でプロセスが終わった: %q", text)
			}
			switch {
			case ev.Kind.IsToolUse():
				d.t.Logf("道具 %s %s", ev.ToolName, ev.Input)
				if ev.ToolName == "Bash" && interruptAfter > 0 && interruptAt == nil && !interrupted {
					interruptAt = time.After(interruptAfter)
				}
			case ev.Kind.IsPermission():
				d.t.Logf("許可確認 %s %s → allow=%v", ev.ToolName, ev.Input, ok)
				if err := d.p.RespondPermission(ev.RequestID, ok, ev.Input, denyMessage); err != nil {
					d.t.Fatal(err)
				}
			case ev.Kind.IsError():
				d.t.Errorf("エラー: %s", ev.Text)
			case ev.Kind.IsTurnEnd():
				d.t.Logf("ターン終了: %q → %q", text, ev.Text)
				return interrupted
			}
		case <-interruptAt:
			interruptAt, interrupted = nil, true
			if err := d.p.Interrupt(); err != nil {
				d.t.Fatal(err)
			}
		case <-timeout:
			d.t.Fatalf("ターンが終わらない: %q", text)
		}
	}
}

// cleanEnv はこのテストを Claude Code の中から流したときに受け継ぐ変数を外す。
// Finder から開いたアプリには無い変数なので、録画に混ぜない。
func cleanEnv(t *testing.T) {
	for _, kv := range os.Environ() {
		k, _, _ := strings.Cut(kv, "=")
		if strings.HasPrefix(k, "CLAUDE") || k == "AI_AGENT" {
			t.Setenv(k, "")
			_ = os.Unsetenv(k)
		}
	}
}

// buildApp はフックの入口(`tsumugi hook`)として使うアプリを作る。
func buildApp(t *testing.T) string {
	bin := filepath.Join(realTempDir(t), "tsumugi")
	cmd := exec.Command("go", "build", "-o", bin, ".")
	cmd.Dir = filepath.Join("..", "..", "..")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("go build: %v\n%s", err, out)
	}
	return bin
}

func installPlugin(t *testing.T, bin string) fspath.Abs {
	dir := realTempDir(t)
	dst := abs(t, filepath.Join(dir, "claude-plugin"))
	if err := plugin.Install(dst, abs(t, filepath.Join(dir, "manifest.json")), bin); err != nil {
		t.Fatal(err)
	}
	return dst
}

// gitRepo は作業場所を 1 コミットある git リポにする。利用者の git の設定は読まない。
func gitRepo(t *testing.T, dir string) {
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("# record\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"init", "-q", "-b", "main"},
		{"add", "README.md"},
		{"-c", "user.name=tsumugi", "-c", "user.email=tsumugi", "commit", "-q", "-m", "init"},
	} {
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
}

func realTempDir(t *testing.T) string {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

func abs(t *testing.T, p string) fspath.Abs {
	a, err := fspath.NewAbs(p)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func mustExist(t *testing.T, p string, want bool) {
	t.Helper()
	_, err := os.Stat(p)
	if got := !errors.Is(err, fs.ErrNotExist); got != want {
		t.Errorf("%s: 存在する=%v, want %v", p, got, want)
	}
}

// 行の種類ごとに残す項目。利用者の環境(MCP サーバー、プラグイン、スキル、コマンド、自前のフックの出力)と
// アカウントの情報(利用量、認証の期限)は消す。
var (
	initKeys      = keys("type", "subtype", "session_id", "cwd", "claude_code_version", "permissionMode")
	systemKeys    = keys("type", "subtype", "session_id", "uuid", "hook_event", "hook_name", "exit_code", "outcome")
	rateLimitKeys = keys("type", "session_id", "uuid")
)

func keys(names ...string) func(string) bool {
	m := map[string]bool{}
	for _, n := range names {
		m[n] = true
	}
	return func(k string) bool { return m[k] }
}

var (
	idPattern = regexp.MustCompile(`"(session_id|uuid)":"[^"]*"`)
	// xattrMark は macOS の ls -l が拡張属性のあるファイルに付ける @(メールアドレスの検査に引っかかるので外す)。
	xattrMark = regexp.MustCompile(`([-dl][-rwxsStT]{9})@`)
	// lsOwner は ls -l の行の、リンク数のあとの所有者とグループの欄。
	lsOwner = regexp.MustCompile(`([-dl][-rwxsStT]{9}@?\s+\d+\s+)(\S+)(\s+)(\S+)`)
	// thinkingSignature は thinking ブロックの暗号化された署名(読めない中身で、録画には要らない)。
	thinkingSignature = regexp.MustCompile(`("type":"thinking","thinking":"(?:[^"\\]|\\.)*","signature":)"[^"]*"`)
)

// scrubLsOwner は ls -l の所有者とグループの欄が利用者名なら <user> にする。
func scrubLsOwner(line, name string) string {
	return lsOwner.ReplaceAllStringFunc(line, func(m string) string {
		g := lsOwner.FindStringSubmatch(m)
		owner, group := g[2], g[4]
		if owner == name {
			owner = "<user>"
		}
		if group == name {
			group = "<user>"
		}
		return g[1] + owner + g[3] + group
	})
}

// sanitize は公開リポに置けるよう、ホームと一時ディレクトリのパス、利用者の環境、ID を消す。
func sanitize(t *testing.T, raw []byte) []byte {
	t.Helper()
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	tmp := strings.TrimSuffix(os.TempDir(), "/")
	realTmp, err := filepath.EvalSymlinks(tmp)
	if err != nil {
		t.Fatal(err)
	}
	who, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	paths := strings.NewReplacer(
		realTmp, "<tmp>",
		tmp, "<tmp>",
		home, "<home>",
		projectDirName(home), "-<home>",
	)
	var out bytes.Buffer
	for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		line = paths.Replace(line)
		line = idPattern.ReplaceAllString(line, `"$1":"`+zeroUUID+`"`)
		line = scrubLsOwner(line, who.Username)
		line = xattrMark.ReplaceAllString(line, "$1")
		line = thinkingSignature.ReplaceAllString(line, `$1"<signature>"`)
		var h head
		if err := json.Unmarshal([]byte(line), &h); err != nil {
			t.Fatalf("録画の行が JSON でない: %s", line)
		}
		// initialize の返事は利用者のスキルや MCP の名前の一覧なので、行ごと落とす(形は testdata/initialize.json に置く)。
		// 中身の型が変わっても漏れないよう、ParseInitialize でなく外側の type と request_id だけで見分ける。
		if h.Type == "control_response" && isInitializeResponse(t, line) {
			continue
		}
		switch {
		case h.Type == "system" && h.Subtype == "init":
			line = filterKeys(t, line, initKeys)
		case h.Type == "system":
			line = filterKeys(t, line, systemKeys)
		case h.Type == "rate_limit_event":
			line = filterKeys(t, line, rateLimitKeys)
		case h.Type == "result":
			line = filterKeys(t, line, func(k string) bool { return k != "credential_expires_at" })
		}
		out.WriteString(line)
		out.WriteByte('\n')
	}
	return out.Bytes()
}

// projectDirName は Claude Code が ~/.claude/projects/ で使う形(英数字以外を - にしたもの)。
func projectDirName(p string) string {
	return strings.Map(func(r rune) rune {
		if r < 128 && (r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9') {
			return r
		}
		return '-'
	}, p)
}

// filterKeys は keep が真の項目だけを残す(項目の順は名前順になる)。
func filterKeys(t *testing.T, line string, keep func(string) bool) string {
	t.Helper()
	var m map[string]json.RawMessage
	if err := json.Unmarshal([]byte(line), &m); err != nil {
		t.Fatal(err)
	}
	for k := range m {
		if !keep(k) {
			delete(m, k)
		}
	}
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(m); err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(b.String())
}

// isInitializeResponse は control_response の行が initialize への返事(request_id が tsumugi-init)かを返す。
func isInitializeResponse(t *testing.T, line string) bool {
	t.Helper()
	var l struct {
		Response struct {
			RequestID json.RawMessage `json:"request_id"`
		} `json:"response"`
	}
	if err := json.Unmarshal([]byte(line), &l); err != nil {
		t.Fatalf("control_response の行を読めない: %s", line)
	}
	return string(l.Response.RequestID) == `"`+initRequestID+`"`
}
