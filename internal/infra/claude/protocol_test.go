package claude_test

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/command"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/timeline"
	"github.com/kukv/tsumugi/internal/fspathtest"
	"github.com/kukv/tsumugi/internal/infra/claude"
)

func opts(t *testing.T) session.StartOptions {
	t.Helper()
	cwd, err := fspath.NewAbs(fspathtest.Path("/work/task/repo"))
	if err != nil {
		t.Fatal(err)
	}
	plugin, err := fspath.NewAbs(fspathtest.Path("/app/claude-plugin"))
	if err != nil {
		t.Fatal(err)
	}
	return session.StartOptions{Cwd: cwd, SystemPrompt: "あなたはエージェント", PluginDir: plugin}
}

func TestArgsAgent(t *testing.T) {
	got := claude.Args(opts(t))
	want := []string{
		"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
		"--permission-prompt-tool", "stdio",
		"--plugin-dir", fspathtest.Path("/app/claude-plugin"),
		"--append-system-prompt", "あなたはエージェント",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}
	for _, a := range got {
		if a == "--permission-mode" {
			t.Fatal("--permission-mode は渡さない")
		}
	}
}

func TestArgsResumeAndModel(t *testing.T) {
	o := opts(t)
	sid, err := agent.NewSessionID("sess-1")
	if err != nil {
		t.Fatal(err)
	}
	o.Resume = sid
	o.Model = "haiku"
	got := claude.Args(o)
	tail := got[len(got)-4:]
	if !reflect.DeepEqual(tail, []string{"--resume", "sess-1", "--model", "haiku"}) {
		t.Fatalf("tail = %q", tail)
	}
}

func TestTerminalArgs(t *testing.T) {
	o := opts(t)
	sid, err := agent.NewSessionID("sess-1")
	if err != nil {
		t.Fatal(err)
	}
	o.Resume = sid
	o.Model = "haiku"
	got := claude.TerminalArgs(o)
	want := []string{"--resume", "sess-1", "--plugin-dir", fspathtest.Path("/app/claude-plugin"), "--append-system-prompt", "あなたはエージェント", "--model", "haiku"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}
	for _, a := range got {
		if a == "-p" || a == "--permission-prompt-tool" {
			t.Fatalf("%s は付けない", a)
		}
	}
}

func TestArgsWithRestrictions(t *testing.T) {
	o := opts(t)
	sid, err := agent.NewSessionID("sess-1")
	if err != nil {
		t.Fatal(err)
	}
	o.Resume = sid
	o.Model = "haiku"
	o.PermissionMode = "default"
	o.AllowedTools = []string{"mcp__plugin_tsumugi_ws__*", "Bash(git status*)"}
	o.DisallowedTools = []string{"Edit", "Write"}
	restrictions := []string{
		"--permission-mode", "default",
		"--allowedTools", "mcp__plugin_tsumugi_ws__*", "Bash(git status*)",
		"--disallowedTools", "Edit", "Write",
	}
	// 可変個の引数のあとに位置引数が来ないよう、縛りは引数の末尾に置く。
	for name, got := range map[string][]string{"Args": claude.Args(o), "TerminalArgs": claude.TerminalArgs(o)} {
		if tail := got[len(got)-len(restrictions):]; !reflect.DeepEqual(tail, restrictions) {
			t.Fatalf("%s: tail = %q, want %q", name, tail, restrictions)
		}
		if !strings.Contains(strings.Join(got, " "), "--resume sess-1") || !strings.Contains(strings.Join(got, " "), "--model haiku") {
			t.Fatalf("%s: --resume/--model が欠けている: %q", name, got)
		}
	}
}

func TestTerminalArgsEmptyOmitsRestrictions(t *testing.T) {
	for _, a := range claude.TerminalArgs(opts(t)) {
		if a == "--permission-mode" || a == "--allowedTools" || a == "--disallowedTools" {
			t.Fatalf("%s は空のとき付けない", a)
		}
	}
}

func parse(t *testing.T, line string) []timeline.Event {
	t.Helper()
	evs, err := claude.ParseLine([]byte(line))
	if err != nil {
		t.Fatal(err)
	}
	return evs
}

func TestParseLineInit(t *testing.T) {
	raw, err := os.ReadFile("../../../docs/fixtures/claude-2.1.353-init.json")
	if err != nil {
		t.Fatal(err)
	}
	var one bytes.Buffer
	if err := json.Compact(&one, raw); err != nil {
		t.Fatal(err)
	}
	evs := parse(t, one.String())
	if len(evs) != 1 || !evs[0].Kind.IsSession() || evs[0].SessionID != "00000000-0000-0000-0000-000000000000" {
		t.Fatalf("evs = %+v", evs)
	}
	if evs[0].At.IsZero() {
		t.Fatal("At が入っていない")
	}
}

func TestParseLineAssistant(t *testing.T) {
	evs := parse(t, `{"type":"assistant","message":{"content":[{"type":"text","text":"やります"},{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"ls"}}]}}`)
	if len(evs) != 2 {
		t.Fatalf("evs = %+v", evs)
	}
	if !evs[0].Kind.IsMessage() || !evs[0].Role.IsAssistant() || evs[0].Text != "やります" {
		t.Fatalf("evs[0] = %+v", evs[0])
	}
	if !evs[1].Kind.IsToolUse() || evs[1].ToolUseID != "toolu_1" || evs[1].ToolName != "Bash" || string(evs[1].Input) != `{"command":"ls"}` {
		t.Fatalf("evs[1] = %+v", evs[1])
	}
}

func TestParseLineToolResult(t *testing.T) {
	cases := []struct {
		name, line, out string
		isErr           bool
	}{
		{"string", `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}`, "ok", false},
		{"array", `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":[{"type":"text","text":"a"},{"type":"image"},{"type":"text","text":"b"}]}]}}`, "ab", false},
		{"error", `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"boom","is_error":true}]}}`, "boom", true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			evs := parse(t, c.line)
			if len(evs) != 1 || !evs[0].Kind.IsToolResult() || evs[0].ToolUseID != "t1" || evs[0].Output != c.out || evs[0].IsError != c.isErr {
				t.Fatalf("evs = %+v", evs)
			}
		})
	}
	// 利用者の発言(content が文字列)は記録にしない
	if evs := parse(t, `{"type":"user","message":{"content":"こんにちは"}}`); len(evs) != 0 {
		t.Fatalf("evs = %+v", evs)
	}
}

func TestParseLinePermission(t *testing.T) {
	evs := parse(t, `{"type":"control_request","request_id":"r1","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"touch x"}}}`)
	if len(evs) != 1 || !evs[0].Kind.IsPermission() || evs[0].RequestID != "r1" || evs[0].ToolName != "Bash" || string(evs[0].Input) != `{"command":"touch x"}` {
		t.Fatalf("evs = %+v", evs)
	}
}

// CLI が確認を取り下げた行(中断したときなど)は、無効になった確認の結果として読む。
func TestParseLinePermissionCancelled(t *testing.T) {
	evs := parse(t, `{"type":"control_cancel_request","request_id":"r1"}`)
	if len(evs) != 1 || !evs[0].Kind.IsPermissionResolved() || evs[0].RequestID != "r1" || !evs[0].Outcome.IsExpired() || evs[0].At.IsZero() {
		t.Fatalf("evs = %+v", evs)
	}
}

// AskUserQuestion も can_use_tool として届く。入力は質問の形のまま(答えの組み立ては domain が行う)。
func TestParseLineAskUserQuestion(t *testing.T) {
	input := `{"questions":[{"question":"push してよいですか？","header":"push と PR","multiSelect":false,"options":[{"label":"push する","description":"origin に送る"},{"label":"やめる","description":"手元に残す"}]}]}`
	evs := parse(t, `{"type":"control_request","request_id":"q1","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":`+input+`}}`)
	if len(evs) != 1 || !evs[0].Kind.IsPermission() || evs[0].RequestID != "q1" || evs[0].ToolName != "AskUserQuestion" || string(evs[0].Input) != input {
		t.Fatalf("evs = %+v", evs)
	}
	if qs, ok := timeline.ParseQuestions(evs[0].ToolName, evs[0].Input); !ok || len(qs) != 1 || len(qs[0].Options) != 2 {
		t.Fatalf("questions = %+v, %v", qs, ok)
	}
}

func TestParseLineResult(t *testing.T) {
	evs := parse(t, `{"type":"result","subtype":"success","is_error":true,"result":"失敗","session_id":"s9"}`)
	if len(evs) != 1 || !evs[0].Kind.IsTurnEnd() || evs[0].SessionID != "s9" || !evs[0].IsError || evs[0].Text != "失敗" {
		t.Fatalf("evs = %+v", evs)
	}
}

func TestParseLineUnknownIsIgnored(t *testing.T) {
	for _, line := range []string{`{"type":"brand_new"}`, `{"type":"system","subtype":"x"}`} {
		if evs := parse(t, line); len(evs) != 0 {
			t.Fatalf("%s: evs = %+v", line, evs)
		}
	}
}

func TestParseLineLenient(t *testing.T) {
	for _, line := range []string{`{"type":"new_thing","request":"x"}`, `{"type":"new_thing","result":{}}`, `[]`, `42`, `{"type":1}`} {
		if evs := parse(t, line); len(evs) != 0 {
			t.Fatalf("%s: evs = %+v", line, evs)
		}
	}
}

func TestParseLineBroken(t *testing.T) {
	if _, err := claude.ParseLine([]byte(`{"type":`)); err == nil {
		t.Fatal("壊れた JSON はエラーになるはず")
	}
}

func TestEncodeRoundTrip(t *testing.T) {
	text := "日本語\nの本文\r\n\"引用\""
	b := claude.EncodeUser(text)
	if b[len(b)-1] != '\n' || bytes.Count(b, []byte("\n")) != 1 {
		t.Fatalf("1 行になっていない: %q", b)
	}
	var got struct {
		Type    string `json:"type"`
		Message struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"message"`
	}
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	if got.Type != "user" || got.Message.Role != "user" || got.Message.Content != text {
		t.Fatalf("got = %+v", got)
	}

	if s := string(claude.EncodeInterrupt("int1")); s != `{"type":"control_request","request_id":"int1","request":{"subtype":"interrupt"}}`+"\n" {
		t.Fatalf("interrupt = %q", s)
	}
	allow := string(claude.EncodePermission("r1", true, json.RawMessage(`{"command":"ls"}`), ""))
	if allow != `{"type":"control_response","response":{"subtype":"success","request_id":"r1","response":{"behavior":"allow","updatedInput":{"command":"ls"}}}}`+"\n" {
		t.Fatalf("allow = %q", allow)
	}
	deny := string(claude.EncodePermission("r1", false, nil, "だめ\nです"))
	if deny != `{"type":"control_response","response":{"subtype":"success","request_id":"r1","response":{"behavior":"deny","message":"だめ\nです"}}}`+"\n" || strings.Count(deny, "\n") != 1 {
		t.Fatalf("deny = %q", deny)
	}
}

func TestParseVersion(t *testing.T) {
	cases := map[string]string{
		"2.1.353 (Claude Code)\n": "2.1.353",
		"2.1.353":                 "2.1.353",
		"":                        "",
	}
	for in, want := range cases {
		if got := claude.ParseVersion(in); got != want {
			t.Errorf("ParseVersion(%q) = %q, want %q", in, got, want)
		}
	}
}

func fakeClaude(t *testing.T, out string) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("sh のスクリプトで偽のコマンドを作るため")
	}
	p := t.TempDir() + "/claude"
	if err := os.WriteFile(p, []byte("#!/bin/sh\necho '"+out+"'\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestCheckVersion(t *testing.T) {
	ctx := t.Context()
	got, warn, err := claude.CheckVersion(ctx, fakeClaude(t, "2.1.353 (Claude Code)"))
	if err != nil || got != claude.TestedVersion || warn != "" {
		t.Fatalf("same: %q %q %v", got, warn, err)
	}
	got, warn, err = claude.CheckVersion(ctx, fakeClaude(t, "9.9.9 (Claude Code)"))
	want := "動作を確認した Claude Code は 2.1.353 です（いまは 9.9.9）。動きが違うかもしれません。"
	if err != nil || got != "9.9.9" || warn != want {
		t.Fatalf("diff: %q %q %v", got, warn, err)
	}
	got, warn, err = claude.CheckVersion(ctx, fakeClaude(t, ""))
	if err != nil || got != "" || warn != "Claude Code の版を読み取れませんでした。動作を確認したのは 2.1.353 です。" {
		t.Fatalf("empty: %q %q %v", got, warn, err)
	}
	if _, _, err := claude.CheckVersion(ctx, t.TempDir()+"/none"); err == nil {
		t.Fatal("実行できないときはエラー")
	}
}

// wantInitCommands は testdata/initialize.json から読めるはずの一覧(名前が空の項目は落ちる)。
var wantInitCommands = []command.Command{
	{Name: "compact", Description: "Clear conversation history but keep a summary in context", ArgumentHint: "<optional custom summarization instructions>"},
	{Name: "review-skill", Description: "Review the current change"},
	{Name: "tsumugi:agent-rules", Description: "エージェントの進め方"},
}

func readInitialize(t *testing.T) []byte {
	t.Helper()
	raw, err := os.ReadFile("testdata/initialize.json")
	if err != nil {
		t.Fatal(err)
	}
	return bytes.TrimSpace(raw)
}

func TestParseInitialize(t *testing.T) {
	got, ok := claude.ParseInitialize(readInitialize(t))
	if !ok {
		t.Fatal("initialize の返事として読めるはず")
	}
	if !slices.Equal(got, wantInitCommands) {
		t.Fatalf("got %+v, want %+v", got, wantInitCommands)
	}
}

func TestParseInitializeIgnoresOthers(t *testing.T) {
	for _, line := range []string{
		`{"type":"control_response","response":{"subtype":"success","request_id":"int-1","response":{"commands":[{"name":"compact"}]}}}`,
		`{"type":"control_response","response":{"subtype":"error","request_id":"tsumugi-init","error":"boom"}}`,
		`{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}`,
		`{"type":`,
	} {
		if got, ok := claude.ParseInitialize([]byte(line)); ok || got != nil {
			t.Errorf("%s: (%+v, %v), want (nil, false)", line, got, ok)
		}
	}
}

func TestEncodeInitialize(t *testing.T) {
	want := `{"type":"control_request","request_id":"tsumugi-init","request":{"subtype":"initialize"}}` + "\n"
	if got := string(claude.EncodeInitialize()); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestParseLineIgnoresInitializeResponse(t *testing.T) {
	if evs := parse(t, string(readInitialize(t))); len(evs) != 0 {
		t.Fatalf("initialize の返事はタイムラインに載せない: %+v", evs)
	}
}

// 消えたセッションを --resume したときの出力(Claude Code 2.1.356)。
func TestParseLineSessionLost(t *testing.T) {
	evs := parse(t, `{"type":"result","subtype":"error_during_execution","is_error":true,"session_id":"s9","errors":["No conversation found with session ID: s9"],"startup_failure_reason":"resume_target_not_found"}`)
	if len(evs) != 1 || !evs[0].Kind.IsSessionLost() {
		t.Fatalf("evs = %+v", evs)
	}
}

// result の無いエラーは、errors を理由にする(空のエラーを画面に出さない)。
func TestParseLineResultErrors(t *testing.T) {
	evs := parse(t, `{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["a","b"]}`)
	if len(evs) != 1 || !evs[0].Kind.IsTurnEnd() || !evs[0].IsError || evs[0].Text != "a\nb" {
		t.Fatalf("evs = %+v", evs)
	}
}
