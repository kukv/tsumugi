# ハーネス段 4b: 文言の対照表

設計 `2026-12-27-org-harness-4b-wording-design.md` の付録。「今 → 新」は決まった(利用者の判断。判断の分かれたものは「決めたこと」の節)。
行番号は `feat/harness-stage4b`(559ef72)の時点のもの。

## 語の対応

| 今の語 | 新しい語 | 使う所の数 | 備考 |
|---|---|---|---|
| 返事待ち | 対応待ち | 画面 7、docs 12 | 質問の待ちも含む。docs の spec の「承認待ち」はそのまま |
| 閉じた(PR の状態) | クローズ | 画面 1、docs 1 | |
| タスクを閉じる / 閉じる(タスク) | タスクを終了 / 終了 | 画面 12、backend 2、docs 3 | |
| ワークスペースを閉じる | ワークスペースを削除 | 画面 4、docs 3 | |
| 道具 | ツール | backend 3、docs 1 | |
| 欄(右の欄、成果欄) | パネル(右のパネル、成果パネル) | 画面 1、docs 8 | 「入力欄」は残す |
| 枚 | カード | 0 | 画面の文言には無い |
| リポ | リポジトリ | backend 5 | 今の決まり(「リポジトリ」と書く)に合わせる |
| 足す | 追加 | 画面 4、backend 4、docs 2 | |
| 作る | 作成 | 画面 10、backend 2、docs 1 | 地の文も揃える。空の画面の題は文のまま |
| 止める / 止まる | 停止 | 画面 7、backend 3、docs 1 | |
| 消す | 削除 | 画面 4 | |
| 選ぶ | 選択 | 画面 6 | |
| 答える | 回答 | 画面 2、backend 2 | |
| 答えない | スキップ | 画面 2 | 質問カードのボタンと、その結果の文 |
| 送る / 送れない | 送信 / 送信できない | 画面 4 | |
| 変える | 変更 | 画面 3、docs 2 | |
| 確かめる / 調べる(進行中の表示) | 確認中 | 画面 2 | |
| 探す | 検索 | 画面 1 | |
| 始める | 開始 | 画面 3、backend 1 | |
| 元にするブランチ | ベースブランチ | 画面 2 | |
| 知らせ(画面の見出し) | 通知 | 画面 1 | |
| つなぐ(許可) | 接続 | 画面 1、OS の通知 1 | |
| やり取り(外との通信) | 通信 | backend 4 | |
| 版(Claude Code の) | バージョン | backend 1 | |
| 指揮(読み上げ) | リード | 画面 1、docs 2 | 4a の改名の取りこぼし |
| 縛り | ガード | backend 1 | |
| 済み(チェックボックス) | 完了 | 画面 1 | |
| 名前を変える | 名前を変更 | 画面 1、docs 2 | |
| ブランチを切る | ブランチを作成 | backend 2 | 作業の行の名前とエラー |
| 求める / 求めない、使う / 使わない(切り替え) | 〜: オン / 〜: オフ | 画面 2、docs 2 | 今の状態を出す形 |

数は、下の表の行に並べた場所の数(同じ文が何か所にもあれば、その数)。

## ラベル

| 場所 | 今 | 新 | 理由 |
|---|---|---|---|
| frontend/src/app/Shell.tsx:315、features/workspace/WaitingMenu.tsx:18、WaitingMenu.tsx:19、features/workspace/agentStatus.ts:8 | 返事待ち | 対応待ち | 現場の語 |
| features/workspace/Sidebar.tsx:85、features/workspace/WorkspaceMenu.tsx:116 | 返事待ち {n} | 対応待ち {n} | 現場の語 |
| app/Shell.tsx:373 | 右の欄 | 右のパネル | 現場の語(欄 → パネル) |
| app/Shell.tsx:268 | ワークスペースを作る | ワークスペースを作成 | 体言止め |
| features/conversation/Composer.tsx:122 | あなたとして {agent} に送る | あなたとして {agent} に送信 | 体言止め |
| features/conversation/Composer.tsx:127(入力欄の placeholder) | {agent} に指示を書く | {agent} への指示を入力 | 体言止め |
| features/conversation/Composer.tsx:170、171 | 止める | 停止 | 体言止め、現場の語 |
| features/conversation/ConversationHeader.tsx:76 | タスクの名前 | タスク名 | 同じ意味の語を揃える(NewTaskDialog は「タスク名」) |
| features/conversation/Markdown.tsx:53 | 済み | 完了 | 「未完了」と対にする |
| features/conversation/Outcomes.tsx:11 | 閉じた | クローズ | 現場の語 |
| features/conversation/Outcomes.tsx:117 | {name} の PR を作る | {name} の PR を作成 | 体言止め |
| features/conversation/Outcomes.tsx:122 | PR を作る | PR を作成 | 体言止め |
| features/conversation/QuestionCard.tsx:76 | 回答する | 回答 | 体言止め |
| features/conversation/QuestionCard.tsx:79 | 答えない | スキップ | 体言止め |
| features/settings/LocationsFields.tsx:138 | 置き場所を足す | 置き場所を追加 | 体言止め、現場の語 |
| features/settings/LocationsFields.tsx:175 | ワークスペースの置き場所を選ぶ | ワークスペースの置き場所を選択 | 体言止め |
| features/settings/LocationsFields.tsx:180 | 選ぶ | 選択 | 体言止め |
| features/settings/SetupScreen.tsx:65 | 始める | 開始 | 体言止め |
| features/task/CloseTaskDialog.tsx:69、77、features/task/TaskMenu.tsx:26 | タスクを閉じる | タスクを終了 | 現場の語、体言止め |
| features/task/CloseTaskDialog.tsx:44(Spinner) | 確かめています | 確認中 | 体言止め |
| features/task/NewTaskDialog.tsx:98、features/workspace/NewWorkspaceDialog.tsx:47 | 作る | 作成 | 体言止め |
| features/task/NewTaskDialog.tsx:139 | 外して作る | 外して作成 | 体言止め |
| features/task/RepoPicker.tsx:57(placeholder) | 名前で探す / ほかのリポジトリも足す | 名前で検索 / ほかのリポジトリを追加 | 体言止め、現場の語 |
| features/task/RepoPicker.tsx:70 | 選んだリポジトリ | 選択したリポジトリ | 語を揃える |
| features/task/RepoPicker.tsx:151、159 | 元にするブランチ | ベースブランチ | 現場の語 |
| features/task/TaskMenu.tsx:22 | 名前を変える | 名前を変更 | 体言止め |
| features/workspace/CloseWorkspaceSheet.tsx:152 | {dir} も消す | {dir} も削除 | 体言止め |
| features/workspace/CloseWorkspaceSheet.tsx:178 | 閉じられる {n} 件だけ閉じる | 終了できる {n} 件だけ終了 | 現場の語、体言止め |
| features/workspace/CloseWorkspaceSheet.tsx:189、features/workspace/WorkspaceMenu.tsx:72 | ワークスペースを閉じる / {name} を閉じる | ワークスペースを削除 / {name} を削除 | 体言止め |
| features/workspace/CloseWorkspaceSheet.tsx:86(シートの題) | {name} を閉じますか? | {name} を削除しますか? | 語を揃える |
| features/workspace/WorkspaceMenu.tsx:62 | spec の承認を求める / spec の承認を求めない | spec の承認: オン / spec の承認: オフ(今の状態を出す) | 体言止め |
| features/workspace/WorkspaceMenu.tsx:69 | サンドボックスを使う / サンドボックスを使わない | サンドボックス: オン / サンドボックス: オフ(今の状態を出す。「サンドボックスなし」はそのまま) | 体言止め |
| features/workspace/WorkspaceMenu.tsx:95 | 絞り込む | 絞り込み | 体言止め |
| features/workspace/Sidebar.tsx:83(読み上げ) | 指揮 | リード | 4a の呼び名に揃える |

(ここの `features/` `app/` `ui/` は `frontend/src/` の下)

## 通知・エラー(frontend)

| 場所 | 今 | 新 | 理由 |
|---|---|---|---|
| frontend/src/app/Shell.tsx:264(空の画面の題) | ワークスペースを作りましょう | ワークスペースを作成しましょう | 語を揃える(題は文のまま) |
| app/Shell.tsx:278 | タスクを作ると、リポジトリごとにエージェントが動きます。左上の鉛筆のボタンから作れます。 | タスクを作成すると、リポジトリごとにエージェントが動きます。左上の鉛筆のボタンから作成できます。 | 語を揃える |
| features/conversation/ConversationPane.tsx:89 | 下の入力欄から指示を送ると始まります。 | 下の入力欄から指示を送信すると始まります。 | 語を揃える |
| features/conversation/ConversationPane.tsx:213(案内の見出し) | アプリからエージェントへの知らせ | アプリからエージェントへの通知 | 現場の語 |
| features/conversation/PermissionCard.tsx:13、QuestionCard.tsx:18 | プロセスが止まったため無効になりました | プロセスが停止したため無効になりました | 語を揃える |
| features/conversation/PermissionCard.tsx:41 | つなぐ許可を求めています | 接続の許可を求めています | 現場の語 |
| features/conversation/QuestionCard.tsx:17 | 答えませんでした | スキップしました | ボタン(スキップ)と揃える |
| features/conversation/QuestionCard.tsx:31 | 質問に答えてください | 質問に回答してください | 語を揃える |
| features/settings/SettingsDialog.tsx:81 | 保存するときに作ります | 保存時に作成します | 語を揃える、短く |
| features/settings/SetupScreen.tsx:55 | 始めるときに作ります | 開始時に作成します | 語を揃える、短く |
| features/settings/SetupScreen.tsx:41 | …を決めます。あとから設定で変えられます。 | …を決めます。あとから設定で変更できます。 | 語を揃える |
| features/task/NewTaskDialog.tsx:117 | ブランチ名は、コードを変えるときに AI が付けます | ブランチ名は、コードを変更するときに AI が付けます | 語を揃える |
| features/task/NewTaskDialog.tsx:132 | 選ばずに作ると、リードが要るリポジトリを足しながら進めます | 選択せずに作成すると、リードが必要なリポジトリを追加しながら進めます | 語を揃える |
| features/task/CloseTaskDialog.tsx:60–61 | {title} を閉じます。エージェントを止め、worktree とタスクのディレクトリを消します。push 済みのブランチと PR はそのまま残ります。 | {title} を終了します。エージェントを停止し、worktree とタスクのディレクトリを削除します。push 済みのブランチと PR は残ります。 | 現場の語 |
| features/task/CloseTaskDialog.tsx:99 | 未コミットの変更か、push していないコミットがあるため閉じられません。片付けてから閉じてください。 | 未コミットの変更か未 push のコミットがあるため、終了できません。 | 短く(下に一覧が出るので次の手は分かる) |
| features/workspace/CloseWorkspaceSheet.tsx:89–91 | 閉じると、すべてのエージェントを止め、worktree とタスクの記録を消します。消すのはコミットのないブランチとマージ済みのローカルブランチだけで、push 済みのブランチと PR には触りません。 | 削除すると、すべてのエージェントを停止し、worktree とタスクの記録を削除します。削除するのはコミットのないブランチとマージ済みのローカルブランチだけで、push 済みのブランチと PR には触れません。 | 語を揃える |
| features/workspace/CloseWorkspaceSheet.tsx:105 | 閉じられます | 終了できます | 語を揃える |
| features/workspace/CloseWorkspaceSheet.tsx:115 | {agent} が作業中です。閉じると止めます | {agent} が作業中です。終了すると停止します | 語を揃える |
| features/workspace/CloseWorkspaceSheet.tsx:153 | 中身がリポジトリへのリンクと空の tasks/ だけのときに消します | 中身がリポジトリへのリンクと空の tasks/ だけのときに削除します | 語を揃える |
| features/workspace/WaitingMenu.tsx:20 | いまは誰も待っていません。 | 対応待ちはありません | 短く、語を揃える |
| features/workspace/closeWorkspace.ts:10 | 調べています | 確認中 | 語を揃える |
| ui/Message.tsx:64 | 送れませんでした: {failure} | 送信できませんでした: {failure} | 語を揃える |
| ui/SearchList.tsx:66(読み上げ) | {label} を外しました / {label} を選びました | {label} の選択を解除しました / {label} を選択しました | 語を揃える |
| ui/SearchList.tsx:74 | ほかにもあります。続けて打つと絞り込めます | ほかにもあります。続けて入力すると絞り込めます | 現場の語 |

## バックエンドのエラー文

画面への経路: `ValidationError`/`ConflictError` は RPC の `ApiError.message`(`種類の文: 詳細`)のまま `ErrorState`・`NoticeHost`・各ダイアログの文に出る。`NotFoundError` と素の `Error` は決まった文(「見つかりません」「予期しないエラーが起きました」)になり詳細は出ない。`ws_*` などの道具の失敗は、時系列のたたんだ作業(`WorkGroup`)に 1 行目が赤字で出る。起動時の警告(`compose.ts` の warnings、`checkVersion`)は `WarningBanner` に出る。

| 場所 | 今 | 新 | 理由 |
|---|---|---|---|
| backend/src/domain/task/checkout.ts:49 | ソロのタスクにはリポを足せません | ソロのタスクにはリポジトリを追加できません | 「リポジトリ」、現場の語 |
| domain/task/branch.ts:59、domain/task/checkout.ts:122 | このタスクのリポではありません: {x} | このタスクのリポジトリではありません: {x} | 「リポジトリ」 |
| app/orchestration/service.ts:263(ws_spawn の失敗。WorkGroup) | {理由}\nリポ {name} はタスクに足したままです。 | {理由}\nリポジトリ {name} はタスクに追加したままです。 | 「リポジトリ」、現場の語 |
| app/task/add.ts:84 | {repo} のリモートにブランチがありません。空のリポジトリなら、最初のコミットを push してから足してください | {repo} のリモートにブランチがありません。空のリポジトリなら、最初のコミットを push してから追加してください | 現場の語 |
| app/session/manager.ts:23 | 閉じているタスクです | 終了したタスクです | 現場の語 |
| app/session/manager.ts:26、main/rpc.ts:12 | アプリを終えています | アプリを終了しています | 現場の語 |
| app/task/service.ts:138 | 途中で止まりました。もう一度閉じてください: | 途中で停止しました。もう一度終了してください: | 現場の語 |
| domain/timeline/question.ts:76 | 質問ではない確認には答えられません | 質問ではない確認には回答できません | 語を揃える |
| domain/timeline/question.ts:82 | 「{q}」に答えてください | 「{q}」に回答してください | 語を揃える |
| domain/repo/candidate.ts:81 | 同じ名前のリポジトリが複数あります。フルパスで指定してください: {paths} | 同じ名前のリポジトリが複数あります。絶対パスで指定してください: {paths} | 同じ意味の語を揃える(ほかは「絶対パス」) |
| domain/task/branch.ts:37 | リードはブランチを切れません | リードはブランチを作成できません | 語を揃える |
| infra/agent/claude/version.ts:79、81(警告の帯) | Claude Code の版が古いため、エージェントを起動しません({min} 以降が要ります。今は {got})。claude update で更新してください。/ 分かりません | Claude Code のバージョンが古いため、エージェントを起動できません({min} 以降が必要です。現在は {got})。claude update で更新してください。/ 不明 | 現場の語 |
| infra/agent/claude/version.ts:88、main/compose.ts:310(警告の帯) | Claude Code（claude）を実行できません(でした)。インストールされていて PATH が通っているかを確かめてください: {cause} | Claude Code（claude）を実行できません。インストールと PATH を確認してください: {cause} | 短く、2 か所を揃える |
| infra/agent/claude/adapter.ts:36 | Git Bash が見つからないため、エージェントを起動しません。Git for Windows を入れるか、環境変数 CLAUDE_CODE_GIT_BASH_PATH に bash.exe の場所を設定して、tsumugi を起動し直してください。Scoop で入れた Git なら、場所は %USERPROFILE%\scoop\apps\git\current\bin\bash.exe です。 | Git Bash が見つからないため、エージェントを起動できません。Git for Windows をインストールするか、環境変数 CLAUDE_CODE_GIT_BASH_PATH に bash.exe のパスを設定して、tsumugi を再起動してください。Scoop で入れた Git なら、パスは %USERPROFILE%\scoop\apps\git\current\bin\bash.exe です。 | 現場の語(Scoop の文は残す) |
| main/compose.ts:298(警告の帯) | 同梱プラグインを設置できませんでした。エージェントの縛りが効かない可能性があります: {e} | 同梱プラグインをインストールできませんでした。ガードが効かない可能性があります: {e} | 現場の語 |
| infra/github/github.ts:83、88 | GitHub とやり取りできませんでした: {reason} | GitHub と通信できませんでした: {reason} | 現場の語 |
| infra/github/github.ts:86(上の reason) | 時間内に返事がありませんでした（タイムアウト） | タイムアウトしました | 短く |
| infra/git/git.ts:196、202 | git の置き場を引けません: {reason} | git ディレクトリを取得できません: {reason} | 現場の語 |
| infra/workspacedir/workspacedir.ts:226、infra/plugin/plugin.ts:129(警告の帯の中) | ディレクトリを作れません: {e} | ディレクトリを作成できません: {e} | 語を揃える |
| infra/agent/guard.ts:17(道具の拒否の理由。WorkGroup) | tsumugi: 道具の入力が読めません。 | tsumugi: ツールの入力が読めません。 | 現場の語 |
| infra/agent/guard.ts:19 | tsumugi: 道具の呼び出しを確かめられませんでした。 | tsumugi: ツールの呼び出しを確認できませんでした。 | 現場の語 |
| domain/guard/parts.ts:12 | tsumugi: PowerShell の道具は使えません。Bash を使ってください。 | tsumugi: PowerShell のツールは使えません。Bash を使ってください。 | 現場の語 |

(ここの `domain/` `app/` `infra/` `main/` は `backend/src/` の下)

## タイムラインの知らせ

| 場所 | 今 | 新 | 理由 |
|---|---|---|---|
| backend/src/infra/agent/claude/process.ts:423、430(error の帯) | claude とのやり取りが止まりました: {e} | claude との通信が停止しました: {e} | 現場の語 |
| backend/src/app/session/recover.ts:67(error の帯) | 新しい会話を始められませんでした。次に送ったときに、続きから届けます。 | 新しい会話を開始できませんでした。次に送信したときに、続きから届けます。 | 語を揃える |
| backend/src/domain/timeline/item.ts:98(作業の行の名前) | メッセージを送る | メッセージを送信 | ラベルの体言止め |
| backend/src/domain/timeline/item.ts:100 | エージェントを作る | エージェントを作成 | ラベルの体言止め |
| backend/src/domain/timeline/item.ts:101 | リポを足す | リポジトリを追加 | 「リポジトリ」、体言止め |
| backend/src/domain/timeline/item.ts:102 | ブランチを切る | ブランチを作成 | ラベルの体言止め |
| backend/src/domain/timeline/item.ts:103 | メッセージが届く | メッセージを受信 | ラベルの体言止め |
| backend/src/domain/timeline/item.ts:346(送れなかった理由) | 理由は分かりません | 理由は不明です | 短く |

## OS の通知

| 場所 | 今 | 新 | 理由 |
|---|---|---|---|
| backend/src/domain/timeline/ask.ts:12 | {toolName} の実行の許可を求めています(ネットワークのときは「SandboxNetworkAccess の実行の許可を求めています」と出る) | ネットワーク(`SandboxNetworkAccess`)のときだけ「ネットワーク接続の許可を求めています」。ほかはそのまま | 画面のカードと揃える(分岐を 1 つ足す) |

題 `<タスク> / <名前>` と「質問があります: …」はそのまま。

## docs/design.md

画面のラベルを引いている所だけ。地の文の「閉じる」「欄」などは、ラベルを指していなければ直さない。spec の「承認待ち」(design.md:249)はそのまま。

| 場所 | 今 | 新 | 理由 |
|---|---|---|---|
| docs/design.md:261、262、264、288、292、297、300、303、305、314、334、363 | 返事待ち | 対応待ち | 画面に合わせる |
| docs/design.md:266 | 「<道具の名前> の実行の許可を求めています」 | 「<ツールの名前> の実行の許可を求めています」(ネットワークなら「ネットワーク接続の許可を求めています」) | 現場の語、OS の通知に合わせる |
| docs/design.md:267、272、314 | 「止める」 | 「停止」 | 画面に合わせる |
| docs/design.md:288、291、292、302、316、317、331、353 | 右の欄 / 欄を開閉 | 右のパネル / パネルを開閉 | 画面に合わせる |
| docs/design.md:302、331、341(見出し)、438 | 成果欄 | 成果パネル | 画面に合わせる |
| docs/design.md:285 | 指示を書く(図の入力欄) | 指示を入力 | 画面に合わせる |
| docs/design.md:297 | 指揮の状態 | リードの状態 | 4a の呼び名 |
| docs/design.md:301 | 「名前を変える」「タスクを閉じる」 | 「名前を変更」「タスクを終了」 | 画面に合わせる |
| docs/design.md:302 | 「名前を変える」で欄になり | 「名前を変更」で入力欄になり | 画面に合わせる |
| docs/design.md:303、307 | 「<名前> を閉じる」 / ワークスペースを閉じる | 「<名前> を削除」 / ワークスペースを削除 | 画面に合わせる |
| docs/design.md:178(6.3 の 4) | **閉じる** | **終了** | 画面に合わせる |
| docs/design.md:179(6.3 の 5) | **ワークスペースを閉じる** | **ワークスペースを削除** | 画面に合わせる |
| docs/design.md:246、249 | 「求める」「求めない」 | 「オン」「オフ」 | 画面に合わせる |
| docs/design.md:325 | 足す・外す / 「始める」 / 1 押しで足せる | 追加・外す / 「開始」 / 1 押しで追加できる | 画面に合わせる |
| docs/design.md:332、345、350、351、353 | 「PR を作る」 | 「PR を作成」 | 画面に合わせる |
| docs/design.md:333 | 「閉じた」 | 「クローズ」 | 画面に合わせる |

## 決めたこと

| 印 | 何を決めたか | 決まった案 |
|---|---|---|
| J1 | 「返事待ち」の新しい語 | 対応待ち(質問の待ちも含む。docs の spec の「承認待ち」はそのまま) |
| J2 | ワークスペースを「閉じる」の新しい語 | 削除 |
| J3 | 「〜を開く」のラベル(そのタスクを開く、方針を開く) | 「〜を開く」のまま(体言止めの例外) |
| J4 | 切り替えのメニュー項目(spec の承認、サンドボックス) | 「〜: オン」/「〜: オフ」(今の状態を出す形) |
| J5 | 「方針」を言い換えるか | 「方針」のまま。メニューは今の「方針を開く」のまま |
| J6 | 「ブランチを切る」 | 「ブランチを作成」 |
| J7 | 質問カードの「答えない」ボタン | スキップ |
| J8 | RemovableList の「{label} を外す」 | 「{label} を外す」のまま |
| J9 | 「作る」→「作成」を地の文にも広げるか | 地の文も「作成」に揃え、空の画面の題は文のまま(体言止めの例外) |
| J10 | 「入力欄」 | 「入力欄」のまま |
| J11 | Git Bash のエラーの Scoop の場所の文 | 残す |
| J12 | OS の通知のネットワークの許可の文 | ask.ts で、ネットワークのときは「ネットワーク接続の許可を求めています」にする |
| J13 | エラーの頭の種類の文(「入力が正しくありません: 」など) | そのまま |
| J14 | エージェントへの指示を含む道具のエラー | 語だけ直し(道具 → ツール、リポ → リポジトリなど)、指示の文は残す |
| J15 | アプリからエージェントへの知らせ(引き継ぎ、spec の承認の知らせ) | 範囲の外 |

## 直さなかった数

範囲に入ると見て、決まりに照らして直さなくてよいとしたもの。

- frontend: 約 100 か所(「キャンセル」「保存」「許可」「拒否」「再試行」「設定」「新しいタスク」「コンテキスト」「成果」「下書き」「マージ済み」「レビュー待ち」「CI 実行中」「読み込み中」「見つかりません」「まだありません」「予期しないエラーが起きました」など)。決めたことで残したもの: 「そのタスクを開く」「方針を開く」(J3・J5)、「{label} を外す」(J8)、「入力欄」(J10)、空の画面の題(J9)。「閉じる」(ui/Banner.tsx:38、ui/Dialog.tsx:31。ダイアログと帯の × の名前)は、UI の決まり文句として残した。
- バックエンドのエラー文(画面に出得るもの): 約 60 か所(ID や状態の形の検証、`domain/errors.ts` の種類の文(J13)、タスク名とブランチ名の検証の理由、`outcome/service.ts` の PR の理由、方針ファイルのエラー(J5)、`compose.ts` のそのほかの警告など)。
- タイムラインの知らせ: 4 か所(process.ts:81 の終了コードの文、process.ts:429、event.ts:87 の始め直しの知らせ、question.ts:10)。
- OS の通知: 3 か所(watcher.ts:286、ask.ts:10、ask.ts:12 のネットワーク以外)。
- 範囲の外として見なかったもの: スキル、道具の説明と成功の結果(tools.ts の `ok(...)`)、プロンプト(spec.ts、handoff.ts、recover.ts の要約、policy.ts の雛形)、アプリからエージェントへの知らせ(J15)、コメント、ログ、テストの偽物の文、素の `Error` で画面には「予期しないエラーが起きました」だけが出るもの(filestore、plugin の manifest、claude の process.ts:243 など)。
