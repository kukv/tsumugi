import { UnavailableError, UnknownOutcomeError } from "../app/remote/errors";
// サービスのメソッドが投げたエラーを画面に返す形にする。
// エラーと code の対応はここ 1 か所に置く。
import type * as settingsService from "../app/settings/service";
import { FetchFailedError, NeedBaseError } from "../app/task/errors";
import { ConflictError, errorText, findError, NotFoundError, ValidationError } from "../domain/errors";
import type * as fspath from "../domain/fspath/fspath";
import * as repo from "../domain/repo/repo";
import type { ApiErrorBody } from "../rpc/schema";

const notFoundMessage = "見つかりません";
const internalMessage = "予期しないエラーが起きました";

// errorMarshaler は画面への受け手が使う変換を返す。
// need_base の見出しを作るため、呼ばれるたびに設定からリポジトリの置き場所を読む(読めなければ見出しは絶対パスになる)。
// 返す関数は投げない(reject しない)。
export function errorMarshaler(st: settingsService.Service): (e: unknown) => Promise<ApiErrorBody> {
  return async (e) => {
    let roots: readonly fspath.Abs[] = [];
    try {
      roots = (await st.get()).locations?.repoRoots ?? [];
    } catch (loadErr) {
      console.error("エラーの見出しに使う設定を読めません", { err: errorText(loadErr) });
    }
    return marshalError(e, roots);
  };
}

// marshalError はサービスのメソッドが投げたものを ApiErrorBody にする。roots はリポジトリの置き場所で、need_base の見出しに使う。
// cause と AggregateError.errors をたどって種類を見る。Error でない値も internal にし、投げない。
export function marshalError(e: unknown, roots: readonly fspath.Abs[]): ApiErrorBody {
  try {
    return classify(e, roots);
  } catch {
    // 変換の途中で投げても(壊れた値など)、画面には internal を返す
    console.error("予期しないエラー", { err: errorText(e) });
    return { code: "internal", message: internalMessage };
  }
}

function classify(e: unknown, roots: readonly fspath.Abs[]): ApiErrorBody {
  // NeedBaseError、FetchFailedError、UnavailableError、UnknownOutcomeError は ConflictError の子なので、ConflictError より先に見る
  const needBase = findError(e, NeedBaseError);
  if (needBase !== undefined) {
    return {
      code: "need_base",
      message: errorText(e),
      repo: repo.label(needBase.repo, roots),
      repoPath: needBase.repo.toString(),
      candidates: needBase.candidates.map((c) => c.toString()),
    };
  }
  const fetchFailed = findError(e, FetchFailedError);
  if (fetchFailed !== undefined) {
    return {
      code: "fetch_failed",
      message: errorText(e),
      repos: fetchFailed.repos.map((r) => r.toString()),
      reasons: fetchFailed.repos.map((_, i) => errorText(fetchFailed.causes[i])),
    };
  }
  // この 2 つは送ったあとの結果を画面が見分けるためのもので、文は決まっている
  const unavailable = findError(e, UnavailableError);
  if (unavailable !== undefined) return { code: "unavailable", message: unavailable.message };
  const unknownOutcome = findError(e, UnknownOutcomeError);
  if (unknownOutcome !== undefined) return { code: "unknown_outcome", message: unknownOutcome.message };
  if (findError(e, ValidationError) !== undefined) return { code: "validation", message: errorText(e) };
  if (findError(e, ConflictError) !== undefined) return { code: "conflict", message: errorText(e) };
  if (findError(e, NotFoundError) !== undefined) return { code: "not_found", message: notFoundMessage };
  // OS や外部コマンドのエラー文は画面に出さず、ログにだけ残す
  console.error("予期しないエラー", { err: errorText(e) });
  return { code: "internal", message: internalMessage };
}
