package guard

import (
	"path"
	"strings"
)

// PathStyle はパスの書き方。動いている OS ではなく、worktree のパスの形で決める(Mac 上のテストで Windows の書き方を確かめるため)。
// 保存しないので ParseXxx は置かない。
type PathStyle string

const (
	// StyleUnix は / で区切り、大文字と小文字を区別する書き方。
	StyleUnix PathStyle = "unix"
	// StyleWindows は \ と / を同じに扱い、大文字と小文字を区別しない書き方。Git Bash の /c/... は C:/... とみなす。
	StyleWindows PathStyle = "windows"
)

// IsWindows は Windows の書き方かを返す。
func (s PathStyle) IsWindows() bool { return s == StyleWindows }

// StyleOf は worktree がドライブ文字(C:\、C:/)か UNC(\\)で始まれば Windows の書き方、それ以外は Unix の書き方を返す。
func StyleOf(worktree string) PathStyle {
	if strings.HasPrefix(worktree, `\\`) || (hasDrive(worktree) && len(worktree) > 2 && (worktree[2] == '\\' || worktree[2] == '/')) {
		return StyleWindows
	}
	return StyleUnix
}

// Canon は区切りをそろえた形を返す。Windows: \ を / にし、先頭の /c/ か /c だけを C:/ にする。
// Git Bash の書き方かは置き換える前の字面で見る(\c\... は今のドライブの根からのパスで、C:/... ではない)。
// .. はたたまない(resolve がリンクの先で .. をたどるため)。Unix: そのまま。
func (s PathStyle) Canon(p string) string {
	if !s.IsWindows() {
		return p
	}
	gitBash := len(p) >= 2 && p[0] == '/' && isLetter(p[1]) && (len(p) == 2 || p[2] == '/' || p[2] == '\\')
	p = strings.ReplaceAll(p, `\`, "/")
	if gitBash {
		rest := ""
		if len(p) > 3 {
			rest = p[3:]
		}
		return strings.ToUpper(p[1:2]) + ":/" + rest
	}
	return p
}

// Key は比べるための形を返す。Canon して、連続する / をたたみ、path.Clean し、Windows なら ASCII の A-Z だけを小文字にする
// (strings.ToLower は U+212A などの ASCII でない文字も k などにしてしまい、NTFS の比べ方と食い違うため)。
// ドライブの根は X: 相対と区別するため x:/ にする。
func (s PathStyle) Key(p string) string {
	c := s.Canon(p)
	for strings.Contains(c, "//") {
		c = strings.ReplaceAll(c, "//", "/")
	}
	c = path.Clean(c)
	if !s.IsWindows() {
		return c
	}
	if len(c) == 2 && hasDrive(c) {
		c += "/"
	}
	return asciiLower(c)
}

// asciiLower は A-Z だけを a-z にする。
func asciiLower(s string) string {
	return strings.Map(func(r rune) rune {
		if 'A' <= r && r <= 'Z' {
			return r + ('a' - 'A')
		}
		return r
	}, s)
}

// IsAbs は p が絶対パスかを返す。Windows: Canon したものが X:/ か // で始まる。Unix: / で始まる。
func (s PathStyle) IsAbs(p string) bool {
	if !s.IsWindows() {
		return strings.HasPrefix(p, "/")
	}
	c := s.Canon(p)
	return strings.HasPrefix(c, "//") || (hasDrive(c) && len(c) > 2 && c[2] == '/')
}

// isRelative は p が Cwd につないでよい相対パスかを返す。
// Windows では、/ で始まって絶対でないもの(/tmp/x、\Users\...)と、ドライブの相対(C:x)は相対とみなさない(分からない書き方として通さない)。
func (s PathStyle) isRelative(p string) bool {
	if !s.IsWindows() {
		return !strings.HasPrefix(p, "/")
	}
	c := s.Canon(p)
	return !strings.HasPrefix(c, "/") && !hasDrive(c)
}

// isGit はコマンドの語が git を指すかを返す。Windows では最後の要素(/ と \ で区切る)から .exe を除き、大文字と小文字を区別しない。
func (s PathStyle) isGit(word string) bool {
	if !s.IsWindows() {
		return path.Base(word) == "git"
	}
	base := word[strings.LastIndexAny(word, `/\`)+1:]
	if len(base) > 4 && strings.EqualFold(base[len(base)-4:], ".exe") {
		base = base[:len(base)-4]
	}
	return strings.EqualFold(base, "git")
}

// foldCommand は Bash のコマンドの写しを、foldKey の形のパスを探せる形にする。
// Windows: \ を / に、連続する / をたたみ、小文字にする。Unix: そのまま。
func (s PathStyle) foldCommand(command string) string {
	if !s.IsWindows() {
		return command
	}
	command = strings.ReplaceAll(command, `\`, "/")
	for strings.Contains(command, "//") {
		command = strings.ReplaceAll(command, "//", "/")
	}
	return strings.ToLower(command)
}

// foldKey は Key を、foldCommand と同じ小文字のそろえ方(Unicode 全体の strings.ToLower)にしたもの。
// Bash のコマンドの写しの中でパスを探すときに、両側のそろえ方を合わせるために使う。Unix: Key のまま。
func (s PathStyle) foldKey(p string) string {
	if !s.IsWindows() {
		return s.Key(p)
	}
	return strings.ToLower(s.Key(p))
}

// spellings は Key の形のディレクトリの前置き(c:/users/me/t/)を、コマンドの中で探す書き方の一覧にする。
// Windows のドライブ文字のものは、Git Bash の書き方(/c/users/me/t/)も加える。
func (s PathStyle) spellings(prefix string) []string {
	if !s.IsWindows() || !hasDrive(prefix) {
		return []string{prefix}
	}
	return []string{prefix, "/" + prefix[:1] + prefix[2:]}
}

func hasDrive(p string) bool { return len(p) >= 2 && isLetter(p[0]) && p[1] == ':' }

func isLetter(b byte) bool { return ('a' <= b && b <= 'z') || ('A' <= b && b <= 'Z') }
