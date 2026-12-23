// Package command は入力欄の「/」の候補になる、スラッシュコマンドとスキルを定義する。
package command

// Command は CLI が知らせるスラッシュコマンドかスキル。Name は先頭の「/」を含まない。
type Command struct {
	Name, Description, ArgumentHint string
}

// screenOnly は CLI の端末の画面でしか意味を持たないコマンドの名前。
var screenOnly = map[string]bool{"doctor": true, "color": true, "focus": true, "reload-plugins": true}

// IsUsable は入力欄から送って使えるコマンドかを返す。
func (c Command) IsUsable() bool { return !screenOnly[c.Name] }

// Usable は使えるコマンドだけを元の順で返す。0 件でも nil にしない。
func Usable(cmds []Command) []Command {
	usable := make([]Command, 0, len(cmds))
	for _, c := range cmds {
		if c.IsUsable() {
			usable = append(usable, c)
		}
	}
	return usable
}

// Prefer は own が 1 件以上なら own を、無ければ fallback を返す。どちらも空でも nil にしない。
func Prefer(own, fallback []Command) []Command {
	switch {
	case len(own) > 0:
		return own
	case len(fallback) > 0:
		return fallback
	}
	return []Command{}
}
