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
		if !ev.Kind.IsMessage() {
			continue
		}
		var head string
		switch {
		case ev.Role.IsUser() && ev.From == "" && ev.To == "":
			head = "【利用者】"
		case ev.Role.IsAssistant():
			head = "【" + agentName + "】"
		default:
			continue
		}
		blocks = append(blocks, head+"\n"+truncate(ev.Text, digestItemLimit))
	}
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
