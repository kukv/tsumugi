package timeline

import (
	"strconv"
	"strings"
)

const (
	// digestItemLimit は要約に入れる 1 件の長さの上限(rune)。
	digestItemLimit = 2000
	// digestLimit は要約全体の長さの上限(rune)。
	digestLimit = 16000

	digestCut   = "…（以下略）"
	digestEmpty = "（まだ会話はありません）"
	digestSep   = "\n\n"
)

// Digest は昇格の引き継ぎに使う、ソロのエージェントとの会話の要約。
// 利用者の発言(From も To も空の user の message)とエージェントの発言(assistant の message)の本文だけを古い順に並べる。
// 作業、許可確認、エラーなどは入れない。
// 1 件は digestItemLimit までにし、超えた分は「…（以下略）」にする。
// 全体は digestLimit までにし、新しい発言から残して、省いた件数を先頭に書く。
func Digest(events []Event, agentName string) string {
	var blocks []string
	for _, ev := range events {
		switch {
		case !ev.Kind.IsMessage():
		case ev.Role.IsUser() && ev.From == "" && ev.To == "":
			blocks = append(blocks, digestBlock("利用者", ev.Text))
		case ev.Role.IsAssistant():
			blocks = append(blocks, digestBlock(agentName, ev.Text))
		}
	}
	return joinDigest(blocks)
}

// Recap は、セッションの記録が消えた name に渡す、それまでの自分のやり取りの要約。長さの上限は Digest と同じ。
// Digest と違い、オーケストレーターやエージェント、アプリから届いた文と、ws_msg や ws_spawn で送った文も入れる
// (利用者と直接話すのはタスクの一部だけなので、無いと何を頼まれ、何を頼んだかが分からなくなる)。
func Recap(events []Event, name string) string {
	var blocks []string
	for _, ev := range events {
		switch {
		case ev.Kind.IsToolUse():
			if peer, text := relayInput(ev); text != "" {
				blocks = append(blocks, digestBlock(name+" → "+peer, text))
			}
		case !ev.Kind.IsMessage() || ev.From == FromAppToUser:
		case ev.Role.IsAssistant():
			blocks = append(blocks, digestBlock(name, ev.Text))
		case ev.From == FromApp:
			blocks = append(blocks, digestBlock("tsumugi アプリ", ev.Text))
		case ev.From != "":
			blocks = append(blocks, digestBlock(ev.From, ev.Text))
		case ev.To != "":
			blocks = append(blocks, digestBlock("利用者 → "+ev.To, ev.Text))
		default:
			blocks = append(blocks, digestBlock("利用者", ev.Text))
		}
	}
	return joinDigest(blocks)
}

func digestBlock(head, text string) string {
	return "【" + head + "】\n" + truncate(text, digestItemLimit)
}

// joinDigest は古い順の blocks を、全体の上限に収まるよう新しい方から残してつなぐ。
func joinDigest(blocks []string) string {
	if len(blocks) == 0 {
		return digestEmpty
	}

	// 新しい方から、全体の上限に収まる分だけ残す。
	kept, size := 0, 0
	for i := len(blocks) - 1; i >= 0; i-- {
		add := runeLen(blocks[i])
		if kept > 0 {
			add += runeLen(digestSep)
		}
		if size+add > digestLimit {
			break
		}
		size += add
		kept++
	}
	// 省いた件数の行も上限に含める。入らなければ、さらに古い方から減らす。
	for omitted := len(blocks) - kept; omitted > 0 && kept > 0; omitted = len(blocks) - kept {
		if size+runeLen(omittedLine(omitted)+digestSep) <= digestLimit {
			break
		}
		size -= runeLen(blocks[omitted]) + runeLen(digestSep)
		kept--
	}

	out := strings.Join(blocks[len(blocks)-kept:], digestSep)
	if omitted := len(blocks) - kept; omitted > 0 {
		out = omittedLine(omitted) + digestSep + out
	}
	return out
}

func omittedLine(n int) string {
	return "（これより前の " + strconv.Itoa(n) + " 件は省きました）"
}

func runeLen(s string) int { return len([]rune(s)) }

// truncate は s を limit 文字(rune)までにし、超えた分は「…（以下略）」に置き換える。
func truncate(s string, limit int) string {
	r := []rune(s)
	if len(r) <= limit {
		return s
	}
	return string(r[:limit]) + digestCut
}
