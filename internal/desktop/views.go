package desktop

import (
	"path/filepath"
	"strings"
	"time"

	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/command"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/outcome"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

// 画面向けの型。JSON の名前(= 生成される TS の名前)は lowerCamelCase にそろえる。
// 一覧は空でも nil にしない(JSON で null にならないように)。

// AgentView はエージェントかオーケストレーター。Role は "agent" か "orchestrator"。
// Repo はリポジトリの置き場所からの見出し、RepoPath は本体の絶対パス(リポを選ぶ画面と突き合わせる)。
// オーケストレーターの Repo と RepoPath と Branch は空、Worktree はタスクのディレクトリ。
type AgentView struct {
	ID       string `json:"id"`
	Role     string `json:"role"`
	Name     string `json:"name"`
	Repo     string `json:"repo"`
	RepoPath string `json:"repoPath"`
	Branch   string `json:"branch"`
	Worktree string `json:"worktree"`
	Status   string `json:"status"`
}

// TaskView はタスク。Name は作ったときのタスク名、Title は画面に出す表示名(付けていなければ Name と同じ)。
// Agents はオーケストレーター(いれば先頭)とエージェント。
type TaskView struct {
	ID        string      `json:"id"`
	Name      string      `json:"name"`
	Title     string      `json:"title"`
	Workspace string      `json:"workspace"`
	Solo      bool        `json:"solo"`
	Agents    []AgentView `json:"agents"`
}

// WorkspaceView はワークスペース。Dir は記録にあるディレクトリ(今の置き場所から組み立てない)。
type WorkspaceView struct {
	Name  string     `json:"name"`
	Dir   string     `json:"dir"`
	Repos []string   `json:"repos"`
	Tasks []TaskView `json:"tasks"`
}

// WorkspaceClosedView はワークスペースを閉じた結果。Dir は消さなかったときだけ、そのパス(消したら空)。
type WorkspaceClosedView struct {
	DirKept bool   `json:"dirKept"`
	Dir     string `json:"dir"`
}

// ToolView は作業の中の 1 行。Name は CLI の道具の名前、Label は画面に出す名前、Input は JSON の文字列。
// Peer と Text は、オーケストレーターの会話のエージェントとのやり取りの行だけが持つ(相手と本文)。
type ToolView struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Label   string `json:"label"`
	Input   string `json:"input"`
	Output  string `json:"output"`
	IsError bool   `json:"isError"`
	Done    bool   `json:"done"`
	Peer    string `json:"peer"`
	Text    string `json:"text"`
}

// OptionView は質問の選択肢。
type OptionView struct {
	Label       string `json:"label"`
	Description string `json:"description"`
}

// QuestionView は質問の項目の 1 つの質問。Answer は答えたあとの答え(まだなら空)。
type QuestionView struct {
	Text        string       `json:"text"`
	Header      string       `json:"header"`
	MultiSelect bool         `json:"multiSelect"`
	Options     []OptionView `json:"options"`
	Answer      string       `json:"answer"`
}

// ItemView は時系列の 1 項目。Kind ごとに使う項目は timeline.Item と同じ。At は RFC 3339、Input は JSON の文字列。
// From は送り手(空なら利用者)、To は宛先。Outgoing はその会話の持ち主へ送った側の発言(右に出す)か。
// Failure は ws_msg で送ろうとした文が送れなかったときの理由(送れたか、結果がまだなら空)。
type ItemView struct {
	Kind       string         `json:"kind"`
	At         string         `json:"at"`
	Role       string         `json:"role"`
	Text       string         `json:"text"`
	From       string         `json:"from"`
	To         string         `json:"to"`
	Outgoing   bool           `json:"outgoing"`
	RequestID  string         `json:"requestId"`
	ToolName   string         `json:"toolName"`
	Input      string         `json:"input"`
	Permission string         `json:"permission"`
	Tools      []ToolView     `json:"tools"`
	Questions  []QuestionView `json:"questions"`
	Failure    string         `json:"failure"`
}

// CommandView は入力欄の「/」の候補になるスラッシュコマンドかスキル。Name は先頭の「/」を含まない。
type CommandView struct {
	Name         string `json:"name"`
	Description  string `json:"description"`
	ArgumentHint string `json:"argumentHint"`
}

// AnswerInput は 1 つの質問への答え。Labels は選んだ選択肢、Other は「その他」に書いた文(空なら無し)。
type AnswerInput struct {
	Question string   `json:"question"`
	Labels   []string `json:"labels"`
	Other    string   `json:"other"`
}

// BlockerView はタスクを閉じるのを妨げる worktree。Agent は worktree の名前(エージェント名か、誰も使っていないチェックアウトの名前)。
type BlockerView struct {
	Agent       string   `json:"agent"`
	Worktree    string   `json:"worktree"`
	Uncommitted []string `json:"uncommitted"`
	Unpushed    int      `json:"unpushed"`
}

// ChangesView はエージェントのブランチの変更の量。Files / Added / Deleted はコミット済みの差分、Uncommitted は未コミットのファイルの数。
// CanOpenPullRequest は、PR にできる進んだコミットがあるか(PR がもうあるかは見ない)。
type ChangesView struct {
	Files              int  `json:"files"`
	Added              int  `json:"added"`
	Deleted            int  `json:"deleted"`
	Uncommitted        int  `json:"uncommitted"`
	CanOpenPullRequest bool `json:"canOpenPullRequest"`
}

// PullRequestView はエージェントのブランチの PR。Exists が false なら、ほかの項目は空。
// NotHosted は GitHub のリポジトリではないか(真なら Exists は偽)。
// State は "draft" / "open" / "merged" / "closed"、Review は "none" / "required" / "approved" / "changes_requested"、
// CI は "none" / "pending" / "success" / "failure"。
type PullRequestView struct {
	Exists    bool   `json:"exists"`
	NotHosted bool   `json:"notHosted"`
	Number    int    `json:"number"`
	URL       string `json:"url"`
	Title     string `json:"title"`
	State     string `json:"state"`
	Review    string `json:"review"`
	CI        string `json:"ci"`
}

// SettingsView は設定。DefaultTerminalCommand は「既定に戻す」で使う既定の値で、保存のときは見ない。
// RepoRoots と WorkspaceRoot は置き場所(未設定なら空)、Ready は置き場所が決まっていて、ワークスペースとタスクを作れるか。
// SaveSettings はターミナルのコマンドだけを保存する(置き場所は SaveLocations で保存する)。
type SettingsView struct {
	TerminalCommand        string   `json:"terminalCommand"`
	DefaultTerminalCommand string   `json:"defaultTerminalCommand"`
	RepoRoots              []string `json:"repoRoots"`
	WorkspaceRoot          string   `json:"workspaceRoot"`
	Ready                  bool     `json:"ready"`
}

// LocationsInput は置き場所を保存するときの入力。どれも絶対パス。
type LocationsInput struct {
	RepoRoots     []string `json:"repoRoots"`
	WorkspaceRoot string   `json:"workspaceRoot"`
}

// LocationView は置き場所の候補のフォルダを調べた結果。Repos はその下のリポジトリの数(選べないものも含む)。
type LocationView struct {
	Exists bool `json:"exists"`
	Repos  int  `json:"repos"`
}

// RepoOptionView はリポジトリを選ぶ画面の 1 行。Path は本体の絶対パス(CreateTaskInput の Repo に渡す)、
// Name はフォルダ名、Label は置き場所からの見出し。Problem は選べない理由の文で、選べるなら空。
type RepoOptionView struct {
	Path    string `json:"path"`
	Name    string `json:"name"`
	Label   string `json:"label"`
	Problem string `json:"problem"`
}

// CreateTaskInput はタスクを作るときの入力。Repos が 1 つならソロ、2 つ以上ならオーケストレーターのいるタスク。
// FirstMessage が空なら送らない。
type CreateTaskInput struct {
	Workspace    string      `json:"workspace"`
	Name         string      `json:"name"`
	Repos        []RepoInput `json:"repos"`
	FirstMessage string      `json:"firstMessage"`
}

// PromoteTaskInput はソロのタスクを昇格するときの入力。Repos は足すリポで、0 個でもよい(同じリポに 2 体目を頼む形)。
// FirstMessage は昇格したオーケストレーターへの最初の指示で、空なら送らない。
type PromoteTaskInput struct {
	TaskID       string      `json:"taskId"`
	Repos        []RepoInput `json:"repos"`
	FirstMessage string      `json:"firstMessage"`
}

// PromoteResultView は昇格の結果。Warning は、昇格はできたが引き継ぎを届けられなかったときの文(届いたなら空)。
type PromoteResultView struct {
	Task    TaskView `json:"task"`
	Warning string   `json:"warning"`
}

// RepoInput はタスクを作るときに選んだリポ。Repo は本体の絶対パス、Base が空ならデフォルトブランチ。
type RepoInput struct {
	Repo string `json:"repo"`
	Base string `json:"base"`
}

// treeView はワークスペースごとに、そこに属するタスクを ts の順で並べる。roots はリポジトリの置き場所(見出しに使う)。
func treeView(ws []workspace.Workspace, ts []task.Task, status func(agent.ID) agent.Status, roots []fspath.Abs) []WorkspaceView {
	out := make([]WorkspaceView, 0, len(ws))
	for _, w := range ws {
		repos := make([]string, 0, len(w.Repos))
		for _, r := range w.Repos {
			repos = append(repos, r.String())
		}
		tasks := []TaskView{}
		for _, t := range ts {
			if t.Workspace == w.Name {
				tasks = append(tasks, taskView(t, status, roots))
			}
		}
		out = append(out, WorkspaceView{Name: w.Name.String(), Dir: w.Dir.String(), Repos: repos, Tasks: tasks})
	}
	return out
}

func taskView(t task.Task, status func(agent.ID) agent.Status, roots []fspath.Abs) TaskView {
	members := t.Members()
	agents := make([]AgentView, 0, len(members))
	for _, a := range members {
		v := AgentView{
			ID:       a.ID.String(),
			Role:     string(a.Role),
			Name:     a.Name.String(),
			Branch:   a.Branch.String(),
			Worktree: a.Worktree.String(),
			Status:   string(status(a.ID)),
		}
		// オーケストレーターのリポはゼロ値で、String は空にならないので入れない
		if a.Role.IsAgent() {
			v.Repo = repo.Label(a.Repo, roots)
			v.RepoPath = a.Repo.String()
		}
		agents = append(agents, v)
	}
	return TaskView{ID: t.ID.String(), Name: t.Name.String(), Title: t.DisplayName(), Workspace: t.Workspace.String(), Solo: t.IsSolo(), Agents: agents}
}

func itemViews(items []timeline.Item) []ItemView {
	out := make([]ItemView, 0, len(items))
	for _, it := range items {
		tools := make([]ToolView, 0, len(it.Tools))
		for _, tl := range it.Tools {
			tools = append(tools, ToolView{ID: tl.ID, Name: tl.Name, Label: tl.Label(), Input: string(tl.Input), Output: tl.Output, IsError: tl.IsError, Done: tl.Done, Peer: tl.Peer, Text: tl.Text})
		}
		out = append(out, ItemView{
			Kind:       string(it.Kind),
			At:         it.At.Format(time.RFC3339Nano),
			Role:       string(it.Role),
			Text:       it.Text,
			From:       it.From,
			To:         it.To,
			Outgoing:   it.IsOutgoing(),
			RequestID:  it.RequestID,
			ToolName:   it.ToolName,
			Input:      string(it.Input),
			Permission: string(it.Permission),
			Tools:      tools,
			Questions:  questionViews(it.Questions, it.Answers),
			Failure:    it.Failure,
		})
	}
	return out
}

func commandViews(cmds []command.Command) []CommandView {
	out := make([]CommandView, 0, len(cmds))
	for _, c := range cmds {
		out = append(out, CommandView{Name: c.Name, Description: c.Description, ArgumentHint: c.ArgumentHint})
	}
	return out
}

func questionViews(qs []timeline.Question, answers map[string]string) []QuestionView {
	out := make([]QuestionView, 0, len(qs))
	for _, q := range qs {
		opts := make([]OptionView, 0, len(q.Options))
		for _, o := range q.Options {
			opts = append(opts, OptionView{Label: o.Label, Description: o.Description})
		}
		out = append(out, QuestionView{Text: q.Text, Header: q.Header, MultiSelect: q.MultiSelect, Options: opts, Answer: answers[q.Text]})
	}
	return out
}

// answerMap は画面の答えを、CLI に返す形(質問の文 → 答え)にする。
// 選んだ選択肢は ", " でつなぎ、「その他」に書いた文があれば後ろに足す(選択肢を選んでいなければその文だけ)。
func answerMap(in []AnswerInput) map[string]string {
	out := make(map[string]string, len(in))
	for _, a := range in {
		parts := append([]string{}, a.Labels...)
		if other := strings.TrimSpace(a.Other); other != "" {
			parts = append(parts, other)
		}
		out[a.Question] = strings.Join(parts, ", ")
	}
	return out
}

func blockerViews(bs []task.Blocker) []BlockerView {
	out := make([]BlockerView, 0, len(bs))
	for _, b := range bs {
		uncommitted := make([]string, 0, len(b.Dirtiness.Uncommitted))
		uncommitted = append(uncommitted, b.Dirtiness.Uncommitted...)
		out = append(out, BlockerView{
			Agent:       b.Name.String(),
			Worktree:    b.Worktree.String(),
			Uncommitted: uncommitted,
			Unpushed:    b.Dirtiness.Unpushed,
		})
	}
	return out
}

func repoOptionViews(cs []repo.Candidate, roots []fspath.Abs) []RepoOptionView {
	out := make([]RepoOptionView, 0, len(cs))
	for _, c := range cs {
		out = append(out, RepoOptionView{
			Path:    c.Dir.String(),
			Name:    filepath.Base(c.Dir.String()),
			Label:   c.Label(roots),
			Problem: c.Problem.Message(),
		})
	}
	return out
}

func changesView(c outcome.Changes) ChangesView {
	return ChangesView{Files: c.Files, Added: c.Added, Deleted: c.Deleted, Uncommitted: c.Uncommitted, CanOpenPullRequest: c.CanOpenPullRequest()}
}

// pullRequestView は PR があるときだけ中身を詰める。GitHub のリポジトリでなければ NotHosted を立てる。
func pullRequestView(pr outcome.PullRequest, presence outcome.Presence) PullRequestView {
	if presence.IsNotHosted() {
		return PullRequestView{NotHosted: true}
	}
	if !presence.IsPresent() {
		return PullRequestView{}
	}
	return PullRequestView{
		Exists: true,
		Number: pr.Number,
		URL:    pr.URL,
		Title:  pr.Title,
		State:  string(pr.State),
		Review: string(pr.Review),
		CI:     string(pr.CI),
	}
}
