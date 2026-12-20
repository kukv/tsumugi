// Package claude は claude CLI の stream-json の読み書きと起動引数を扱う。
package claude

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// now は記録の時刻の取り方。テストで差し替える。
var now = time.Now

// Args は stream-json でエージェントを起動するときの引数(コマンド名は含まない)。
// --permission-mode は渡さない。利用者の普段の設定に従う。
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
	return args
}

type line struct {
	Type      string          `json:"type"`
	Subtype   string          `json:"subtype"`
	SessionID string          `json:"session_id"`
	IsError   bool            `json:"is_error"`
	Result    string          `json:"result"`
	RequestID string          `json:"request_id"`
	Message   json.RawMessage `json:"message"`
	Request   struct {
		Subtype  string          `json:"subtype"`
		ToolName string          `json:"tool_name"`
		Input    json.RawMessage `json:"input"`
	} `json:"request"`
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
func ParseLine(raw []byte) ([]timeline.Event, error) {
	var l line
	if err := json.Unmarshal(raw, &l); err != nil {
		return nil, fmt.Errorf("parse stream-json line: %w", err)
	}
	at := now()
	switch l.Type {
	case "system":
		if l.Subtype == "init" {
			return []timeline.Event{{Kind: timeline.KindSession, At: at, SessionID: l.SessionID}}, nil
		}
	case "assistant":
		return assistantEvents(l.Message, at), nil
	case "user":
		return toolResultEvents(l.Message, at), nil
	case "result":
		return []timeline.Event{{Kind: timeline.KindTurnEnd, At: at, SessionID: l.SessionID, IsError: l.IsError, Text: l.Result}}, nil
	case "control_request":
		if l.Request.Subtype == "can_use_tool" {
			return []timeline.Event{{Kind: timeline.KindPermission, At: at, RequestID: l.RequestID, ToolName: l.Request.ToolName, Input: l.Request.Input}}, nil
		}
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

type interruptLine struct {
	Type      string           `json:"type"`
	RequestID string           `json:"request_id"`
	Request   interruptRequest `json:"request"`
}

type interruptRequest struct {
	Subtype string `json:"subtype"`
}

// EncodeInterrupt は現在のターンを中断する行。
func EncodeInterrupt(requestID string) []byte {
	return encode(interruptLine{Type: "control_request", RequestID: requestID, Request: interruptRequest{Subtype: "interrupt"}})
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
