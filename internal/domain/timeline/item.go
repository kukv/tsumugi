package timeline

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/kukv/tsumugi/internal/domain"
)

// ItemKind は画面の項目の種類。
type ItemKind string

const (
	ItemMessage    ItemKind = "message"
	ItemWork       ItemKind = "work"
	ItemPermission ItemKind = "permission"
	ItemQuestion   ItemKind = "question"
	ItemError      ItemKind = "error"
)

func ParseItemKind(raw string) (ItemKind, error) {
	switch k := ItemKind(raw); k {
	case ItemMessage, ItemWork, ItemPermission, ItemQuestion, ItemError:
		return k, nil
	}
	return "", fmt.Errorf("%w: 時系列の項目の種類 %q が正しくありません", domain.ErrValidation, raw)
}

func (k ItemKind) IsMessage() bool    { return k == ItemMessage }
func (k ItemKind) IsWork() bool       { return k == ItemWork }
func (k ItemKind) IsPermission() bool { return k == ItemPermission }
func (k ItemKind) IsQuestion() bool   { return k == ItemQuestion }
func (k ItemKind) IsError() bool      { return k == ItemError }

// PermissionStatus は許可確認の項目の状態。
type PermissionStatus string

const (
	PermissionPending PermissionStatus = "pending"
	PermissionAllowed PermissionStatus = "allow"
	PermissionDenied  PermissionStatus = "deny"
	PermissionExpired PermissionStatus = "expired"
)

func ParsePermissionStatus(raw string) (PermissionStatus, error) {
	switch s := PermissionStatus(raw); s {
	case PermissionPending, PermissionAllowed, PermissionDenied, PermissionExpired:
		return s, nil
	}
	return "", fmt.Errorf("%w: 許可確認の状態 %q が正しくありません", domain.ErrValidation, raw)
}

func (s PermissionStatus) IsPending() bool { return s == PermissionPending }
func (s PermissionStatus) IsAllowed() bool { return s == PermissionAllowed }
func (s PermissionStatus) IsDenied() bool  { return s == PermissionDenied }
func (s PermissionStatus) IsExpired() bool { return s == PermissionExpired }

// Tool は work の中の 1 回の道具の呼び出し。
type Tool struct {
	ID      string
	Name    string
	Input   json.RawMessage
	Output  string
	IsError bool
	Done    bool
}

// Label は画面に出す道具の名前。tsumugi の ws の道具は利用者向けの名前にし、ほかは CLI の名前のまま。
func (t Tool) Label() string {
	if l, ok := toolLabels[t.Name]; ok {
		return l
	}
	return t.Name
}

// tsumugi の ws の道具の名前(プラグイン tsumugi の MCP サーバー ws が出す)。
const (
	// ToolWsMsg はエージェントとオーケストレーターがメッセージを送る道具。
	ToolWsMsg = "mcp__plugin_tsumugi_ws__ws_msg"
	// ToolWsLs は同じタスクのエージェントの一覧を見る道具。
	ToolWsLs = "mcp__plugin_tsumugi_ws__ws_ls"
	// ToolWsSpawn はオーケストレーターがエージェントを作る道具。
	ToolWsSpawn = "mcp__plugin_tsumugi_ws__ws_spawn"
)

// toolLabels は ws の道具の、画面に出す名前。ws_msg が作業に残るのは入力が読めなかったときだけ。
var toolLabels = map[string]string{
	ToolWsMsg:   "メッセージを送る",
	ToolWsLs:    "エージェントの一覧",
	ToolWsSpawn: "エージェントを作る",
}

// Item は画面に並べる 1 項目。Kind ごとに使うフィールドが決まる。
type Item struct {
	Kind       ItemKind
	At         time.Time
	Role       Role              // message
	Text       string            // message、error
	From       string            // message の user。"" は利用者
	To         string            // message。user のときは利用者の宛先、ws_msg 由来の assistant のときは送り先
	Tools      []Tool            // work
	RequestID  string            // permission、question
	ToolName   string            // permission、question
	Input      json.RawMessage   // permission、question
	Permission PermissionStatus  // permission、question
	Questions  []Question        // question
	Answers    map[string]string // question で答えたあと。質問の文 → 答え
	Failure    string            // ws_msg 由来の assistant の message が送れなかったときの理由。送れたか、結果がまだなら空
}

// Failed は、ws_msg で送ろうとした文が送れなかった(アプリが断った、届けられなかった)か。
func (i Item) Failed() bool { return i.Failure != "" }

// IsOutgoing は、その会話の持ち主が送った側(右に出す側)の発言か。利用者かオーケストレーターの user の message が当たる。
func (i Item) IsOutgoing() bool {
	return i.Kind.IsMessage() && i.Role.IsUser() && (i.From == "" || i.From == FromOrchestrator)
}

// Build は記録を画面の項目に組む。
//
// 続く tool_use は 1 つの work にまとめ、tool_result は ToolUseID が合う道具に付ける(閉じた work の道具にも付く。合う道具が無ければ捨てる)。
// ToolWsMsg の tool_use は、入力が読めれば作業に入れず、送った文の message(assistant)にする。読めなければ作業のまま。
// 対の tool_result がエラー(アプリが断った、届けられなかった)なら、その message に送れなかった理由を Failure として付ける。
// message、permission_request、error の項目を挟むと work は切れる。
// permission_request のうち AskUserQuestion として読めるものは question にし、答えたあとは答えも付ける。
// 許可確認の状態は、あとに同じ RequestID の permission_resolved があればその結果、
// なければ live(RequestID) が true なら pending、それ以外は expired。
// 項目が無いときも nil ではなく空のスライスを返す。live は nil にできない。
func Build(events []Event, live func(requestID string) bool) []Item {
	items := []Item{}
	work := -1               // items のうち、いま伸ばせる work の位置。無ければ -1
	sent := map[string]int{} // ws_msg の ToolUseID → その message の位置

	for i, ev := range events {
		switch {
		case ev.Kind.IsToolUse():
			if to, text, ok := wsMsgInput(ev); ok {
				items = append(items, Item{Kind: ItemMessage, At: ev.At, Role: RoleAssistant, To: to, Text: text})
				sent[ev.ToolUseID] = len(items) - 1
				work = -1
				continue
			}
			if work < 0 {
				items = append(items, Item{Kind: ItemWork, At: ev.At, Tools: []Tool{}})
				work = len(items) - 1
			}
			items[work].Tools = append(items[work].Tools, Tool{ID: ev.ToolUseID, Name: ev.ToolName, Input: ev.Input})
		case ev.Kind.IsToolResult():
			if at, ok := sent[ev.ToolUseID]; ok {
				if ev.IsError {
					items[at].Failure = failureReason(ev.Output)
				}
				continue
			}
			// 閉じた work の道具にも付けるため、後ろから全部の work を探す。work の切れ目は変えない。
			attachResult(items, ev)
		case ev.Kind.IsMessage():
			items = append(items, Item{Kind: ItemMessage, At: ev.At, Role: ev.Role, Text: ev.Text, From: ev.From, To: ev.To})
			work = -1
		case ev.Kind.IsPermission():
			status, answers := resolution(ev.RequestID, events[i+1:], live)
			it := Item{
				Kind:       ItemPermission,
				At:         ev.At,
				RequestID:  ev.RequestID,
				ToolName:   ev.ToolName,
				Input:      ev.Input,
				Permission: status,
			}
			// AskUserQuestion として読めるものは質問にする。読めなければ普通の許可確認のまま
			if qs, ok := ParseQuestions(ev.ToolName, ev.Input); ok {
				it.Kind, it.Questions, it.Answers = ItemQuestion, qs, answers
			}
			items = append(items, it)
			work = -1
		case ev.Kind.IsError():
			items = append(items, Item{Kind: ItemError, At: ev.At, Text: ev.Text})
			work = -1
		case ev.Kind.IsTurnEnd():
			if ev.IsError {
				items = append(items, Item{Kind: ItemError, At: ev.At, Text: ev.Text})
				work = -1
			}
		}
	}
	return items
}

// wsMsgInput は ws_msg の tool_use から宛先と本文を読む。別の道具、壊れた入力、to か text が空のときは false。
func wsMsgInput(ev Event) (to, text string, ok bool) {
	if ev.ToolName != ToolWsMsg {
		return "", "", false
	}
	var in struct {
		To   string `json:"to"`
		Text string `json:"text"`
	}
	if err := json.Unmarshal(ev.Input, &in); err != nil || in.To == "" || in.Text == "" {
		return "", "", false
	}
	return in.To, in.Text, true
}

// failureReason は送れなかった ws_msg の理由。道具の出力が空でも、送れなかったことは分かるようにする。
func failureReason(output string) string {
	if output == "" {
		return "理由は分かりません"
	}
	return output
}

// resolution は許可確認の状態を、後続の記録と live から決める。質問に答えていれば、その答えも返す。
func resolution(requestID string, later []Event, live func(string) bool) (PermissionStatus, map[string]string) {
	for _, ev := range later {
		if !ev.Kind.IsPermissionResolved() || ev.RequestID != requestID {
			continue
		}
		switch {
		case ev.Outcome.IsAllow():
			return PermissionAllowed, ev.Answers
		case ev.Outcome.IsDeny():
			return PermissionDenied, nil
		default:
			return PermissionExpired, nil
		}
	}
	if live(requestID) {
		return PermissionPending, nil
	}
	return PermissionExpired, nil
}

// attachResult は tool_result を、ToolUseID が合う道具に付けて Done にする。合う道具が無ければ何もしない。
func attachResult(items []Item, ev Event) {
	for i := len(items) - 1; i >= 0; i-- {
		tools := items[i].Tools
		for j := range tools {
			if tools[j].ID == ev.ToolUseID {
				tools[j].Output = ev.Output
				tools[j].IsError = ev.IsError
				tools[j].Done = true
				return
			}
		}
	}
}
