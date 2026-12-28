import { ConflictError } from "../../domain/errors";

// この 2 つは「種類の文: 詳細」の例外で、前置きを付けない。
// 前置きの「いまの状態ではできません」が付くと、届いたか分からないのに、できなかったと読めてしまうため。

// UnavailableError は、つながっていないので送っていないこと。
export class UnavailableError extends ConflictError {
  constructor() {
    super();
    this.message = "接続が切れているため、実行できません";
  }
}

// UnknownOutcomeError は、送ったあとに結果を受け取れなかったこと。実行されたかは分からない。
export class UnknownOutcomeError extends ConflictError {
  constructor() {
    super();
    this.message = "届いたか分かりません。画面を見て確かめてください";
  }
}
