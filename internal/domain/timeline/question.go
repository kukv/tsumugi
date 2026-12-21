package timeline

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/kukv/tsumugi/internal/domain"
)

const (
	// askTool は利用者に質問する道具の名前。許可確認として届くが、許可ではなく答えを返す。
	askTool = "AskUserQuestion"
	// denyMessage は許可確認を拒否したときに CLI へ返す理由。
	denyMessage = "利用者が拒否しました"
	// declineMessage は質問に答えないときに CLI へ返す理由(Agent SDK の文書の例と同じ文言)。
	declineMessage = "User declined"
)

// Option は質問の選択肢。
type Option struct {
	Label       string
	Description string
}

// Question は AskUserQuestion の 1 つの質問。Text は答えを返すときのキーになる。
type Question struct {
	Text        string
	Header      string
	MultiSelect bool
	Options     []Option
}

// askInputRow は AskUserQuestion の入力の形。
type askInputRow struct {
	Questions []struct {
		Question    string `json:"question"`
		Header      string `json:"header"`
		MultiSelect bool   `json:"multiSelect"`
		Options     []struct {
			Label       string `json:"label"`
			Description string `json:"description"`
		} `json:"options"`
	} `json:"questions"`
}

// ParseQuestions は AskUserQuestion の入力から質問を読む。
// ほかの道具、JSON として読めない入力、質問が無い、文の空な質問や同じ文の質問があるときは false(普通の許可確認として扱う)。
// 答えは質問の文をキーにして返すので、文が空や重複では答えを返せない。
func ParseQuestions(toolName string, input json.RawMessage) ([]Question, bool) {
	if toolName != askTool {
		return nil, false
	}
	var row askInputRow
	if json.Unmarshal(input, &row) != nil || len(row.Questions) == 0 {
		return nil, false
	}
	qs := make([]Question, 0, len(row.Questions))
	seen := make(map[string]bool, len(row.Questions))
	for _, q := range row.Questions {
		if q.Question == "" || seen[q.Question] {
			return nil, false
		}
		seen[q.Question] = true
		opts := make([]Option, 0, len(q.Options))
		for _, o := range q.Options {
			opts = append(opts, Option{Label: o.Label, Description: o.Description})
		}
		qs = append(qs, Question{Text: q.Question, Header: q.Header, MultiSelect: q.MultiSelect, Options: opts})
	}
	return qs, true
}

// AnsweredInput は質問への答えを返すときの updatedInput(元の入力に answers を足したもの)を返す。
// answers のキーは質問の文、値は答え。どの質問にも空でない答えが要り、知らない質問への答えは受けない。
// 質問として読めない入力と、答えが合わないときは domain.ErrValidation。
func AnsweredInput(toolName string, input json.RawMessage, answers map[string]string) (json.RawMessage, error) {
	qs, ok := ParseQuestions(toolName, input)
	if !ok {
		return nil, fmt.Errorf("%w: 質問ではない確認には答えられません", domain.ErrValidation)
	}
	asked := make(map[string]bool, len(qs))
	for _, q := range qs {
		asked[q.Text] = true
		if strings.TrimSpace(answers[q.Text]) == "" {
			return nil, fmt.Errorf("%w: 「%s」に答えてください", domain.ErrValidation, q.Text)
		}
	}
	for text := range answers {
		if !asked[text] {
			return nil, fmt.Errorf("%w: 「%s」という質問はありません", domain.ErrValidation, text)
		}
	}
	// 元の入力の知らない項目も落とさないよう、構造体に読み直さずに answers だけを足す
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(input, &fields); err != nil {
		return nil, fmt.Errorf("%w: 質問の入力が読めません", domain.ErrValidation)
	}
	b, err := json.Marshal(answers)
	if err != nil {
		return nil, err
	}
	fields["answers"] = b
	return json.Marshal(fields)
}

// DenyMessage は許可確認を拒否したときに CLI へ返す理由。質問には、答えなかったことを表す文言を返す。
func DenyMessage(toolName string) string {
	if toolName == askTool {
		return declineMessage
	}
	return denyMessage
}
