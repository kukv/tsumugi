<!-- 種類は本文に書かず、ラベルで付ける。CI の merge-ready が読む。意味は docs/autonomous-dev.md の「ラベル」
例: gh pr create --label "Kind: Feature" --label "Decision: Not needed" …
- 必ず 1 つ以上: Kind: Bug Fix / Feature / Enhancement / Refactoring / Tests / Documentation / Dependencies / CI
- 修正だが、直す前のコードで落ちるテストを書けない: Allow: No failing test
- テストを消すか緩める: Allow: Test removal
- 保存データ、守り、検査の仕組みに触れた: 人と決めたなら Decision: Approved、人に聞く変更ではないなら Decision: Not needed
見出しは変えず、どれにも中身を書く。「なし」だけでよいのは、設計、AI が決めたこと、確かめられなかったこと、関連 -->

## 背景

## 変更内容

## 設計

<!-- 設計書の場所。小さな変更なら「こう操作したら、こう見える」を 1 行ずつ。利用者に見える動作、保存データ、守り、層の構造、判定の仕組みを変えたら、会話で決まったことと日付 -->
<!-- Decision: のラベルを付けたら必ず書く。Approved なら、決めた場所(設計書か、会話の日付と中身)。Not needed なら、人に聞く変更ではない理由 -->

## 確認したこと

<!-- 「設計」の 1 行ごとに、確かめるテストの名前。修正なら、直す前のコードで落ちるテストの名前 -->
<!-- Allow: のラベルを付けたら必ず書く。No failing test なら、理由と代わりの確かめ方。Test removal なら、消したか緩めた理由 -->

## AI が決めたこと

<!-- 会話で決まっていなかったことと、その理由。無ければ「なし」 -->

## 確かめられなかったこと

<!-- 無ければ「なし」 -->

## 関連
