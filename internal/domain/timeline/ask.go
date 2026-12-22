package timeline

// AskText は許可確認の記録を、通知に出す 1 文にする。質問なら 1 つ目の質問の文を出す。
// 道具の入力(コマンドなど)は、秘密の値が混ざりうるので載せない。
func (e Event) AskText() string {
	if qs, ok := ParseQuestions(e.ToolName, e.Input); ok {
		return "質問があります: " + qs[0].Text
	}
	return e.ToolName + " の実行の許可を求めています"
}
