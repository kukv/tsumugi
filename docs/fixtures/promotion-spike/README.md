# `--resume` と `--append-system-prompt` の試作（Claude Code 2.1.353、2026-12-21）

昇格（Task 5）で、停止中のエージェントを `--resume` で起動し直すときに、新しい役割の指示（`--append-system-prompt`）が効くかを、本物の claude で確かめた記録。

## 中身

| ファイル | 内容 |
|---|---|
| `run.py` | 試作のスクリプト。`python3 -I run.py`。`mktemp -d` 相当の一時ディレクトリに使い捨ての git リポを作り、そこで claude を 2 回起動して、終わったら一時ディレクトリを消す |

共通の引数は `claude -p --input-format stream-json --output-format stream-json --verbose --model haiku`。1 回目は `--append-system-prompt "合言葉は りんご"` で「こんにちは。短く挨拶して。」と送り、`session_id` を控えて stdin を閉じる。2 回目は `--resume <session_id> --append-system-prompt "合言葉は みかん"` で「合言葉は？」と聞く。`--permission-mode` は渡さない。

## 結果

### `--resume` に渡した新しい `--append-system-prompt` は効くか → 効かない（前回の値が残る）

2 回目の assistant の答えは「みかん」でなく「りんご」だった。

```
== 1 回目: --append-system-prompt 合言葉は りんご
  init session_id=<uuid>
  assistant: こんにちは。何かお手伝いできることはありますか?
== 2 回目 (--resume): --append-system-prompt 合言葉は みかん --resume <uuid>
  init session_id=<uuid>
  assistant: 合言葉は「りんご」です。
```

`session_id` は 2 回で同じ。1 回目の会話に「りんご」は出てこないので、答えは会話の履歴でなく、セッションに残った前回のシステムプロンプトから来ている。

2 回目の質問を「システムプロンプトに書かれている合言葉を、あればすべて列挙して」に替えて 1 回確かめると、次の答えだった。「みかん」は足されず、置き換えでもない。

```
assistant: システムプロンプトにある合言葉は「りんご」の1つだけです。冒頭の「合言葉は りんご」という一文がそれにあたります。
```

### 設計への影響

`--resume` で起動し直しても、役割の指示は最初の `--append-system-prompt` のまま変わらない。昇格で既存のエージェントに「報告は `ws_msg`」を知らせるには、起動時の引数では足りない。停止中の宛先には、起動せずに記録して溜める `session.Manager.Enqueue(ctx, id, ev) error` で知らせを溜める形に、Task 5 を変える（今の `Deliver` は停止中の宛先を起動してしまう）。
