# 許可確認の取り下げと macOS の通知の試作（Claude Code 2.1.354、macOS 27.2.1、Wails v3.1.0、2026-12-22）

返事待ちの通知と Dock のバッジ（作る順番 2c）の前提を、本物の claude と本物の通知で確かめた記録。

## 中身

| ファイル | 内容 |
|---|---|
| `run.py` | 1 と 2 の試作。`python3 -I run.py`。一時ディレクトリに使い捨ての git リポを作り、そこで claude を 3 回起動して、終わったら消す |
| `app/main.go` | 3 の試作。許可を求め、通知を 1 件出し、バッジを 2 にし、押されたら標準エラーに ID を出して終わる |

`run.py` の引数は `claude -p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio --permission-mode default --model haiku --no-session-persistence`。

## 結果

1 と 2 に引いた行は、どちらも `run.py` の 2 回目の実行のもの。1 回目の実行には Read の確認が無い（あとから足した）。

### 1. 許可を待っているあいだに `interrupt` を送ると、`control_cancel_request` は出るか → 出る

`can_use_tool` の 3 秒あとに、答えないまま `interrupt` を送った。2 回動かして、行の順は同じだった（`>>` が送った行、`<<` が届いた行。`…` は省略）。

```
  1.25s << {"type": "control_request", "request_id": "d64cfdf3-8a16-4f33-8d64-e81fc708ce02", "request": {"subtype": "can_use_tool", "tool_name": "Bash", …}}
  4.25s >> {"type": "control_request", "request_id": "int-1", "request": {"subtype": "interrupt"}}
  4.26s << {"type": "control_cancel_request", "request_id": "d64cfdf3-8a16-4f33-8d64-e81fc708ce02"}
  4.26s << {"type": "control_response", "response": {"subtype": "success", "request_id": "int-1", "response": {"still_queued": []}}}
  4.26s << {"type": "user", "message": {"content": [{"type": "tool_result", "content": "The user doesn't want to proceed with this tool use. …", "is_error": true, …}]}}
  4.26s << {"type": "user", "message": {"content": [{"type": "text", "text": "[Request interrupted by user for tool use]"}]}}
  4.27s << {"type": "result", "subtype": "error_during_execution", "is_error": true, "result": null, "terminal_reason": "aborted_tools"}
```

`request_id` は取り下げる `can_use_tool` のもので、いちばん上の階層にある。`result` のあと 8 秒読んでも、何も届かなかった。

### 2. 確認の要る道具を 2 つ呼ぶと、`can_use_tool` は同時に届くか → 道具による

1 件目に答えずに 15 秒待った。

- **Bash 2 つ（`touch`）は 1 件ずつ**（2 回とも）。2 つ目の `tool_use` の行はすぐ届くが、`can_use_tool` は 1 件目に答えて、その `tool_result` が届いてから来る。
- **Read 2 つ（作業場所の外のファイル）は 2 件とも届く**（1 回）。1 件目だけに答えても、2 件目は待ちのまま残った。

```
（Bash）
  1.80s << can_use_tool touch b.txt
  1.97s << assistant tool_use touch c.txt
 16.81s >> control_response（b.txt を許可）
 17.33s << user tool_result（b.txt）
 17.33s << can_use_tool touch c.txt
（Read）
  1.86s << can_use_tool d.txt
  2.15s << assistant tool_use e.txt
  2.16s << can_use_tool e.txt
 16.86s >> control_response（d.txt を許可）
 16.88s << user tool_result（d.txt）
 21.87s >> control_response（e.txt を許可）
```

違いの理由は、CLI が並列に実行できる道具かどうかと見られるが、確かめていない。

### 3. ad-hoc 署名の `.app` で、通知とバッジは動くか → 通知は動く。バッジは許可待ちの 1 回では見えず、許可のあとは未確認

**一時ディレクトリに置いた `.app` では許可を求められない。** `/var/folders/…` と `/private/tmp/…` のどちらでも、ダイアログが出ずにすぐ断られた。同じ `.app` をリポの `bin/` に移すと、許可を求める表示が出た。

```
ServiceStartup err=<nil>
SetBadge(2) err=<nil>
CheckNotificationAuthorization granted=false err=<nil>
RequestNotificationAuthorization granted=false err=Error: Notifications are not allowed for this application
```

このときの `usernoted` のログには `kLSApplicationNotFoundErr`（-10814）と `Failed to find or validate client of identifier com.github.kukv.tsumugi.spike` が出ている。

**`bin/` での 1 回目**: 許可を求める表示が出た。約 170 秒後に表示が消え、`granted=false` と上と同じエラーが返った。`SetBadge` は `nil` を返したが、許可を待っているあいだの Dock のアイコンにバッジは見えなかった。

**`bin/` での 2 回目**（18 秒後に同じ `.app` を起動）: 許可済みになっていて、通知を押すとコールバックが呼ばれた。1 回目が `false` を返したのに許可済みになった経緯は分からない（利用者は、確かめている途中で「許可」を押し、そのあと通知を押したと言っている）。

```
10:31:32.433075 CheckNotificationAuthorization granted=true err=<nil>
10:31:32.433268 RequestNotificationAuthorization granted=true err=<nil>
10:31:32.434923 SendNotification err=<nil>
10:31:35.608336 OnNotificationResponse id="spike-1" action="DEFAULT_ACTION" data=map[requestId:r1] err=<nil>
```

**ビルドし直したあとの 1 回**（下の「組み立て方」のとおりに、同じバンドル ID、同じ場所で組み直した）: ダイアログは出ず、許可は残っていた。バイナリに埋まるコミットの ID が前回と違うので中身は変わっているが、前回の署名のハッシュは控えていない。

```
10:40:04.122944 SetBadge(2) err=<nil>
10:40:04.123363 CheckNotificationAuthorization granted=true err=<nil>
10:40:04.123576 RequestNotificationAuthorization granted=true err=<nil>
10:40:04.125462 SendNotification err=<nil>
```

この起動中に、Dock のアイコンのバッジをアクセシビリティ（`AXStatusLabel`）で読もうとしたが、`osascript` に補助アクセスの許可が無く、読めなかった。

```
63:68: execution error: System Eventsでエラーが起きました: osascriptには補助アクセスは許可されません。 (-1719)
```

確かめていないこと: 許可されたあとのバッジの見た目、許可を断ったあとのバッジ。

### 設計への影響

- `control_cancel_request` で待ちを外せる。`result` より前に届く。
- 1 体が 2 件待つことは実際にある。1 件に答えても、残りがあれば返事待ちのままにする。
- `SetBadge` が成功を返しても、バッジが見えるとは限らない。「許可が無くてもバッジは出る」は、この試作では裏付けられていない。
- 起動時の許可の結果が `false` でも、そのあと許可済みになりうる。結果を覚えて通知を止め続けない方がよい。
- 通知を手で確かめるときは、`.app` を一時ディレクトリに置かない。

## `app` の組み立て方

リポのルートで動かす。`bin/` は git の管理外。終わったら `.app` を消す。

```sh
A=bin/tsumugi-spike.app
LOG=$(mktemp -d)/spike.log
mkdir -p $A/Contents/MacOS
CGO_CFLAGS=-mmacosx-version-min=12.0 CGO_LDFLAGS=-mmacosx-version-min=12.0 MACOSX_DEPLOYMENT_TARGET=12.0 \
  go build -o $A/Contents/MacOS/tsumugi-spike ./docs/fixtures/notification-spike/app
sed -e 's#<string>tsumugi</string>#<string>tsumugi-spike</string>#' \
    -e 's#com.github.kukv.tsumugi<#com.github.kukv.tsumugi.spike<#' build/darwin/Info.plist > $A/Contents/Info.plist
codesign --force --deep --sign - $A
open --stderr $LOG $A
```
