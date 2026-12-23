// Package claude は claude CLI の stream-json の読み書きと起動引数を扱う。
package claude

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain/command"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// Args は stream-json でエージェントを起動するときの引数(コマンド名は含まない)。
// 許可モードと道具の縛りは StartOptions に値があるときだけ渡す(空なら利用者の普段の設定に従う)。
func Args(opts session.StartOptions) []string {
	args := []string{
		"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
		"--permission-prompt-tool", "stdio",
		"--plugin-dir", opts.PluginDir.String(),
		"--append-system-prompt", opts.SystemPrompt,
	}
	if !opts.Resume.IsZero() {
		args = append(args, "--resume", opts.Resume.String())
	}
	if opts.Model != "" {
		args = append(args, "--model", opts.Model)
	}
	return append(args, restrictionArgs(opts)...)
}

// restrictionArgs は許可モードと道具の許可・禁止の引数。空の項目は付けない。
// --allowedTools と --disallowedTools は値を可変個とるので、パターンは 1 つずつ別の引数で渡し、
// 位置引数を飲み込まないよう、呼び出し側は必ず引数の末尾に置く(後ろに続くのは -- 付きの引数だけにする)。
func restrictionArgs(opts session.StartOptions) []string {
	var args []string
	if opts.PermissionMode != "" {
		args = append(args, "--permission-mode", opts.PermissionMode)
	}
	if len(opts.AllowedTools) > 0 {
		args = append(args, "--allowedTools")
		args = append(args, opts.AllowedTools...)
	}
	if len(opts.DisallowedTools) > 0 {
		args = append(args, "--disallowedTools")
		args = append(args, opts.DisallowedTools...)
	}
	return args
}

// TerminalArgs はターミナルで対話的に開くときの引数。
func TerminalArgs(opts session.StartOptions) []string {
	var args []string
	if !opts.Resume.IsZero() {
		args = append(args, "--resume", opts.Resume.String())
	}
	args = append(args, "--plugin-dir", opts.PluginDir.String(), "--append-system-prompt", opts.SystemPrompt)
	if opts.Model != "" {
		args = append(args, "--model", opts.Model)
	}
	return append(args, restrictionArgs(opts)...)
}

// head はどの行にもある、種類を決める 2 つの項目。
type head struct {
	Type    string `json:"type"`
	Subtype string `json:"subtype"`
}

type initLine struct {
	SessionID string `json:"session_id"`
}

type resultLine struct {
	SessionID string `json:"session_id"`
	IsError   bool   `json:"is_error"`
	Result    string `json:"result"`
	// Errors は、始まる前に失敗したときなど、Result の無いエラーの理由。
	Errors []string `json:"errors"`
	// StartupFailure は、始められなかったときの理由の種類。
	StartupFailure string `json:"startup_failure_reason"`
}

// resumeNotFound は --resume で渡したセッションの記録が無いこと(Claude Code は古い記録を消す)。
const resumeNotFound = "resume_target_not_found"

type messageLine struct {
	Message json.RawMessage `json:"message"`
}

type controlLine struct {
	RequestID string `json:"request_id"`
	Request   struct {
		Subtype  string          `json:"subtype"`
		ToolName string          `json:"tool_name"`
		Input    json.RawMessage `json:"input"`
	} `json:"request"`
}

// cancelLine は CLI が can_use_tool を取り下げた行(返事を待っているあいだに中断したときなど)。
type cancelLine struct {
	RequestID string `json:"request_id"`
}

type block struct {
	Type      string          `json:"type"`
	Text      string          `json:"text"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Input     json.RawMessage `json:"input"`
	ToolUseID string          `json:"tool_use_id"`
	Content   json.RawMessage `json:"content"`
	IsError   bool            `json:"is_error"`
}

// ParseLine は出力の 1 行を記録に直す。対応しない行は空を返す。JSON として壊れているときだけエラー。
// 知らない種類の行や、項目の型が想定と違う行は、エラーにせず読み飛ばす。
func ParseLine(raw []byte) ([]timeline.Event, error) {
	if !json.Valid(raw) {
		return nil, fmt.Errorf("parse stream-json line: invalid JSON")
	}
	var h head
	if json.Unmarshal(raw, &h) != nil {
		// オブジェクトでない JSON や、type が文字列でない行
		return nil, nil
	}
	at := time.Now()
	// 型の食い違いは項目ごとに読み飛ばす(読めた項目はそのまま使う)ため、デコードのエラーは見ない。
	switch h.Type {
	case "system":
		if h.Subtype == "init" {
			var l initLine
			_ = json.Unmarshal(raw, &l)
			return []timeline.Event{{Kind: timeline.KindSession, At: at, SessionID: l.SessionID}}, nil
		}
	case "assistant":
		var l messageLine
		_ = json.Unmarshal(raw, &l)
		return assistantEvents(l.Message, at), nil
	case "user":
		var l messageLine
		_ = json.Unmarshal(raw, &l)
		return toolResultEvents(l.Message, at), nil
	case "result":
		var l resultLine
		_ = json.Unmarshal(raw, &l)
		if l.StartupFailure == resumeNotFound {
			return []timeline.Event{{Kind: timeline.KindSessionLost, At: at}}, nil
		}
		text := l.Result
		if text == "" && l.IsError {
			text = strings.Join(l.Errors, "\n")
		}
		return []timeline.Event{{Kind: timeline.KindTurnEnd, At: at, SessionID: l.SessionID, IsError: l.IsError, Text: text}}, nil
	case "control_request":
		var l controlLine
		_ = json.Unmarshal(raw, &l)
		if l.Request.Subtype == "can_use_tool" {
			return []timeline.Event{{Kind: timeline.KindPermission, At: at, RequestID: l.RequestID, ToolName: l.Request.ToolName, Input: l.Request.Input}}, nil
		}
	case "control_cancel_request":
		var l cancelLine
		_ = json.Unmarshal(raw, &l)
		return []timeline.Event{{Kind: timeline.KindPermissionResolved, At: at, RequestID: l.RequestID, Outcome: timeline.OutcomeExpired}}, nil
	}
	return nil, nil
}

// contentBlocks は message.content が配列のときだけ中身を返す(利用者の発言は文字列で来る)。
func contentBlocks(message json.RawMessage) []block {
	var m struct {
		Content []block `json:"content"`
	}
	if json.Unmarshal(message, &m) != nil {
		return nil
	}
	return m.Content
}

func assistantEvents(message json.RawMessage, at time.Time) []timeline.Event {
	var evs []timeline.Event
	for _, b := range contentBlocks(message) {
		switch b.Type {
		case "text":
			evs = append(evs, timeline.Event{Kind: timeline.KindMessage, At: at, Role: timeline.RoleAssistant, Text: b.Text})
		case "tool_use":
			evs = append(evs, timeline.Event{Kind: timeline.KindToolUse, At: at, ToolUseID: b.ID, ToolName: b.Name, Input: b.Input})
		}
	}
	return evs
}

func toolResultEvents(message json.RawMessage, at time.Time) []timeline.Event {
	var evs []timeline.Event
	for _, b := range contentBlocks(message) {
		if b.Type == "tool_result" {
			evs = append(evs, timeline.Event{Kind: timeline.KindToolResult, At: at, ToolUseID: b.ToolUseID, Output: resultText(b.Content), IsError: b.IsError})
		}
	}
	return evs
}

// resultText は tool_result の content(文字列、または text ブロックの配列)を 1 つの文字列にする。
func resultText(content json.RawMessage) string {
	var s string
	if json.Unmarshal(content, &s) == nil {
		return s
	}
	var parts []block
	if json.Unmarshal(content, &parts) != nil {
		return ""
	}
	var sb strings.Builder
	for _, p := range parts {
		if p.Type == "text" {
			sb.WriteString(p.Text)
		}
	}
	return sb.String()
}

// encode は 1 行の JSON にして改行を付ける。json.Marshal は文字列中の改行を \n に直すので 1 行に収まる。
func encode(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		// 渡すのは string と検証済みの RawMessage だけなので起きない
		panic(fmt.Sprintf("encode stream-json: %v", err))
	}
	return append(b, '\n')
}

type userLine struct {
	Type    string      `json:"type"`
	Message userMessage `json:"message"`
}

type userMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// EncodeUser は利用者のメッセージを送る行。
func EncodeUser(text string) []byte {
	return encode(userLine{Type: "user", Message: userMessage{Role: "user", Content: text}})
}

// controlRequestLine は CLI への control_request の行(中断と initialize で使う)。
type controlRequestLine struct {
	Type      string         `json:"type"`
	RequestID string         `json:"request_id"`
	Request   controlRequest `json:"request"`
}

type controlRequest struct {
	Subtype string `json:"subtype"`
}

// EncodeInterrupt は現在のターンを中断する行。
func EncodeInterrupt(requestID string) []byte {
	return encode(controlRequestLine{Type: "control_request", RequestID: requestID, Request: controlRequest{Subtype: "interrupt"}})
}

type permissionLine struct {
	Type     string             `json:"type"`
	Response permissionEnvelope `json:"response"`
}

type permissionEnvelope struct {
	Subtype   string             `json:"subtype"`
	RequestID string             `json:"request_id"`
	Response  permissionDecision `json:"response"`
}

type permissionDecision struct {
	Behavior     string          `json:"behavior"`
	UpdatedInput json.RawMessage `json:"updatedInput,omitempty"`
	Message      *string         `json:"message,omitempty"`
}

// EncodePermission は許可確認への返事の行。許可のときは input をそのまま updatedInput に返す。
func EncodePermission(requestID string, allow bool, input json.RawMessage, denyMessage string) []byte {
	d := permissionDecision{Behavior: "deny", Message: &denyMessage}
	if allow {
		if !json.Valid(input) {
			input = json.RawMessage(`{}`)
		}
		d = permissionDecision{Behavior: "allow", UpdatedInput: input}
	}
	return encode(permissionLine{Type: "control_response", Response: permissionEnvelope{Subtype: "success", RequestID: requestID, Response: d}})
}

// initRequestID は起動直後に送る initialize の要求の ID。返事をこの ID で見分ける。
const initRequestID = "tsumugi-init"

// EncodeInitialize は使えるコマンドの一覧を問い合わせる initialize の行。
func EncodeInitialize() []byte {
	return encode(controlRequestLine{Type: "control_request", RequestID: initRequestID, Request: controlRequest{Subtype: "initialize"}})
}

type initializeLine struct {
	Type     string `json:"type"`
	Response struct {
		Subtype   string `json:"subtype"`
		RequestID string `json:"request_id"`
		Response  struct {
			Commands []struct {
				Name              string `json:"name"`
				Description       string `json:"description"`
				ArgumentHint      string `json:"argumentHint"`
				DescriptionEnding string `json:"descriptionEnding"`
			} `json:"commands"`
		} `json:"response"`
	} `json:"response"`
}

// ParseInitialize は initialize への成功の返事から、コマンドの一覧を読む。それ以外の行は (nil, false)。
// 説明の末尾に付く出どころ(" (user)" など)は落とし、名前が空の項目は捨てる。
func ParseInitialize(raw []byte) ([]command.Command, bool) {
	var l initializeLine
	if json.Unmarshal(raw, &l) != nil {
		return nil, false
	}
	if l.Type != "control_response" || l.Response.RequestID != initRequestID || l.Response.Subtype != "success" {
		return nil, false
	}
	cmds := make([]command.Command, 0, len(l.Response.Response.Commands))
	for _, c := range l.Response.Response.Commands {
		if c.Name == "" {
			continue
		}
		desc := c.Description
		if c.DescriptionEnding != "" {
			desc = strings.TrimSuffix(desc, c.DescriptionEnding)
		}
		cmds = append(cmds, command.Command{Name: c.Name, Description: desc, ArgumentHint: c.ArgumentHint})
	}
	return cmds, true
}
