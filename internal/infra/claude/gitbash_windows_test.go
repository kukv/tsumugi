package claude

import (
	"errors"
	"os/exec"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
)

func TestFindGitBash(t *testing.T) {
	const (
		programFiles = `C:\Program Files\Git\bin\bash.exe`
		programX86   = `C:\Program Files (x86)\Git\bin\bash.exe`
		custom       = `D:\tools\git\bin\bash.exe`
		fromPath     = `D:\apps\git\bin\bash.exe`
	)
	tests := []struct {
		name   string
		env    string
		git    string // PATH の git。空なら見つからない
		exists []string
		want   string
	}{
		{"環境変数", custom, `D:\apps\git\cmd\git.exe`, []string{custom, programFiles, fromPath}, custom},
		{"環境変数が git-bash.exe なら使わない", `D:\tools\git\git-bash.exe`, "", []string{`D:\tools\git\git-bash.exe`, programFiles}, programFiles},
		{"環境変数のファイルが無ければ使わない", custom, "", []string{programFiles}, programFiles},
		{"既定の場所", "", `D:\apps\git\cmd\git.exe`, []string{programFiles, programX86, fromPath}, programFiles},
		{"既定の 2 つ目", "", `D:\apps\git\cmd\git.exe`, []string{programX86, fromPath}, programX86},
		{"PATH の git", "", `D:\apps\git\cmd\git.exe`, []string{fromPath}, fromPath},
		{"PATH の git が mingw64 の下", "", `D:\apps\git\mingw64\bin\git.exe`, []string{fromPath}, fromPath},
		{"node_modules の下の git は使わない", "", `D:\w\node_modules\git\cmd\git.exe`, []string{`D:\w\node_modules\git\bin\bash.exe`}, ""},
		{"どこにも無い", "", `D:\apps\git\cmd\git.exe`, nil, ""},
		{"git も無い", "", "", nil, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			getenv := func(k string) string {
				if k == "CLAUDE_CODE_GIT_BASH_PATH" {
					return tt.env
				}
				return ""
			}
			lookPath := func(string) (string, error) {
				if tt.git == "" {
					return "", exec.ErrNotFound
				}
				return tt.git, nil
			}
			exists := func(p string) bool {
				for _, e := range tt.exists {
					if strings.EqualFold(e, p) {
						return true
					}
				}
				return false
			}
			got, err := findGitBash(getenv, lookPath, exists)
			if tt.want == "" {
				if !errors.Is(err, domain.ErrConflict) {
					t.Fatalf("got %q, err = %v, want ErrConflict", got, err)
				}
				want := "Git Bash が見つからないため、エージェントを起動しません。Git for Windows を入れるか、環境変数 CLAUDE_CODE_GIT_BASH_PATH に bash.exe の場所を設定してください。"
				if msg := strings.TrimPrefix(err.Error(), domain.ErrConflict.Error()+": "); msg != want {
					t.Fatalf("message = %q", msg)
				}
				return
			}
			if err != nil || got != tt.want {
				t.Fatalf("got %q, err = %v, want %q", got, err, tt.want)
			}
		})
	}
}
