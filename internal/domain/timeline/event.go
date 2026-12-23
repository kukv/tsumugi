// Package timeline は claude CLI が出す記録(Event)と、それを画面の項目(Item)に組む規則を定義する。
package timeline

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/kukv/tsumugi/internal/domain"
)

// Kind は記録の種類。
type Kind string

const (
	KindSession            Kind = "session"
	KindMessage            Kind = "message"
	KindToolUse            Kind = "tool_use"
	KindToolResult         Kind = "tool_result"
	KindPermission         Kind = "permission_request"
	KindPermissionResolved Kind = "permission_resolved"
	KindTurnEnd            Kind = "turn_end"
	KindError              Kind = "error"
	// KindSessionLost は、再開しようとしたセッションの記録が CLI に残っていなかったこと。session.Manager への合図で、保存しない
	// (ParseKind は受け付けない)。
	KindSessionLost Kind = "session_lost"
)

func ParseKind(raw string) (Kind, error) {
	switch k := Kind(raw); k {
	case KindSession, KindMessage, KindToolUse, KindToolResult, KindPermission, KindPermissionResolved, KindTurnEnd, KindError:
		return k, nil
	}
	return "", fmt.Errorf("%w: 記録の種類 %q が正しくありません", domain.ErrValidation, raw)
}

func (k Kind) IsSession() bool            { return k == KindSession }
func (k Kind) IsMessage() bool            { return k == KindMessage }
func (k Kind) IsToolUse() bool            { return k == KindToolUse }
func (k Kind) IsToolResult() bool         { return k == KindToolResult }
func (k Kind) IsPermission() bool         { return k == KindPermission }
func (k Kind) IsPermissionResolved() bool { return k == KindPermissionResolved }
func (k Kind) IsTurnEnd() bool            { return k == KindTurnEnd }
func (k Kind) IsError() bool              { return k == KindError }
func (k Kind) IsSessionLost() bool        { return k == KindSessionLost }

// FromOrchestrator はオーケストレーターの名前（記録の送り手として使う）。
// agent は timeline を import するので、文字列の定数をここに置き、agent.OrchestratorName が使う。
const FromOrchestrator = "orchestrator"

// FromApp はアプリ自身が送った文の送り手(昇格の引き継ぎなど)。
// `@` はエージェント名に使えない文字なので、同じ名前のエージェントとぶつからない。
const FromApp = "@tsumugi"

// FromAppToUser はアプリが利用者に向けて会話に残す知らせの送り手。FromApp と違い、CLI には流さず、オーケストレーターの会話でもたたまない。
const FromAppToUser = "@tsumugi:user"

// SessionRestarted は、前のセッションの記録が消えていて新しく始めたときに、会話に残すアプリからの知らせの本文。
const SessionRestarted = "前の会話の記録が Claude Code から消えていたので、これまでのやり取りの要約を渡して、新しい会話で続けます。"

// Role はメッセージの話し手。
type Role string

const (
	RoleUser      Role = "user"
	RoleAssistant Role = "assistant"
)

func ParseRole(raw string) (Role, error) {
	switch r := Role(raw); r {
	case RoleUser, RoleAssistant:
		return r, nil
	}
	return "", fmt.Errorf("%w: 記録の話し手 %q が正しくありません", domain.ErrValidation, raw)
}

func (r Role) IsUser() bool      { return r == RoleUser }
func (r Role) IsAssistant() bool { return r == RoleAssistant }

// Outcome は許可確認の結果。
type Outcome string

const (
	OutcomeAllow   Outcome = "allow"
	OutcomeDeny    Outcome = "deny"
	OutcomeExpired Outcome = "expired"
)

func ParseOutcome(raw string) (Outcome, error) {
	switch o := Outcome(raw); o {
	case OutcomeAllow, OutcomeDeny, OutcomeExpired:
		return o, nil
	}
	return "", fmt.Errorf("%w: 許可確認の結果 %q が正しくありません", domain.ErrValidation, raw)
}

func (o Outcome) IsAllow() bool   { return o == OutcomeAllow }
func (o Outcome) IsDeny() bool    { return o == OutcomeDeny }
func (o Outcome) IsExpired() bool { return o == OutcomeExpired }

// Event は claude CLI の出力から起こした 1 件の記録。中身は CLI の都合で決まるので生の値のまま持つ。
type Event struct {
	Kind      Kind
	At        time.Time
	Role      Role              // message のとき
	Text      string            // message、turn_end、error
	From      string            // message の user。"" は利用者、それ以外は orchestrator かエージェント名
	To        string            // message の user。利用者がエージェントに書いたことをオーケストレーターに知らせるときの宛先
	SessionID string            // session、turn_end
	ToolUseID string            // tool_use、tool_result
	ToolName  string            // tool_use、permission_request
	Input     json.RawMessage   // tool_use、permission_request
	Output    string            // tool_result
	IsError   bool              // tool_result、turn_end
	RequestID string            // permission_request、permission_resolved
	Outcome   Outcome           // permission_resolved
	Answers   map[string]string // permission_resolved で質問に答えたとき。質問の文 → 答え
}

// SameMessage は、e と o が同じメッセージの記録か。溜め置きと時系列に入れた、同じ文を見分ける。
func (e Event) SameMessage(o Event) bool {
	return e.Kind.IsMessage() && o.Kind.IsMessage() && e.At.Equal(o.At) && e.Role == o.Role && e.From == o.From && e.To == o.To && e.Text == o.Text
}

// Prompt は CLI に流す文。アプリからなら「［tsumugi アプリより］」、送り手がいれば「［<From> より］」、宛先があれば「［利用者 → <To>］」を本文の前に付ける。
func (e Event) Prompt() string {
	switch {
	case e.From == FromApp:
		return "［tsumugi アプリより］" + e.Text
	case e.From != "":
		return "［" + e.From + " より］" + e.Text
	case e.To != "":
		return "［利用者 → " + e.To + "］" + e.Text
	}
	return e.Text
}
