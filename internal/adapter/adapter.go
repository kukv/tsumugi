// Package adapter は CLI エージェントの種類に依らない共通のイベント型とインターフェースを定める。
package adapter

import (
	"context"
	"encoding/json"
	"time"
)

type Kind string

const (
	KindSession            Kind = "session"             // SessionID
	KindMessage            Kind = "message"             // Role("user"|"assistant"), Text
	KindToolUse            Kind = "tool_use"            // ToolUseID, ToolName, Input
	KindToolResult         Kind = "tool_result"         // ToolUseID, Output, IsError
	KindPermission         Kind = "permission_request"  // RequestID, ToolName, Input
	KindPermissionResolved Kind = "permission_resolved" // RequestID, Outcome("allow"|"deny"|"expired")
	KindTurnEnd            Kind = "turn_end"            // SessionID, IsError, Text
	KindError              Kind = "error"               // Text
)

type Event struct {
	Kind      Kind            `json:"kind"`
	At        time.Time       `json:"at"`
	Role      string          `json:"role,omitempty"`
	Text      string          `json:"text,omitempty"`
	SessionID string          `json:"sessionId,omitempty"`
	ToolUseID string          `json:"toolUseId,omitempty"`
	ToolName  string          `json:"toolName,omitempty"`
	Input     json.RawMessage `json:"input,omitempty"`
	Output    string          `json:"output,omitempty"`
	IsError   bool            `json:"isError,omitempty"`
	RequestID string          `json:"requestId,omitempty"`
	Outcome   string          `json:"outcome,omitempty"`
}

type Role string

const RoleAgent Role = "agent" // RoleOrchestrator は 2 段目

type StartOptions struct {
	Cwd, SystemPrompt, Model, ResumeSessionID, PluginDir string
	Role                                                 Role
	Env                                                  []string // "K=V"。os.Environ() に足す分だけ
}

type Adapter interface {
	Start(ctx context.Context, opts StartOptions) (Process, error)
	TerminalArgv(opts StartOptions) []string
}

type Process interface {
	Events() <-chan Event // プロセスが終わると閉じる
	SendUser(text string) error
	Interrupt() error
	RespondPermission(requestID string, allow bool, input json.RawMessage, denyMessage string) error
	Stop(timeout time.Duration) error // 中断 → stdin を閉じる → timeout 後に kill
}
