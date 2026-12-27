// claude の版の確かめ。
import { ConflictError } from "../../../domain/errors";
import type { Maybe } from "../../../domain/maybe";
import { isSpace } from "../../../domain/strings";
import { exitStatus, message, run, withTimeout } from "../../proc/proc";

// 動作を確かめた Claude Code の版(SDK 0.3.358 が同梱する版)。
export const testedVersion = "2.1.358";

// エージェントを起動できる最も古い Claude Code の版。
// 設定(サンドボックスを含む)を stdin の initialize で渡す(settingsDelivery: "initialize")のに 2.1.327 以降が要る。
// 古い claude は知らない引数として起動の時点で終わるので、先に分かる理由で断る。
// ガードのフックの onFailure: "block"(hook.ts)は、前の版で 2.1.295 以降に応じると決めたので、この版でも足りる。
export const minVersion = "2.1.327";

// requireMinVersion で claude --version が答えるのを待つ上限(10 秒)。
const versionTimeout = 10_000;

// parseVersion は `claude --version` の出力(例: "2.1.358 (Claude Code)")から版の部分を取り出す。無ければ空。
export function parseVersion(out: string): string {
  let start = -1;
  let i = 0;
  for (const r of out) {
    if (isSpace(r)) {
      if (start >= 0) return out.slice(start, i);
    } else if (start < 0) {
      start = i;
    }
    i += r.length;
  }
  return start < 0 ? "" : out.slice(start);
}

// checkVersion は bin の版を調べる。testedVersion と違うときは warning を返す(起動は止めない)。
// 版を読み取れなければ version の ok が false。起動できない・0 でない終了コードのときは投げ、取り消しは signal.reason で投げる。
export async function checkVersion(
  bin: string,
  signal?: AbortSignal,
): Promise<{ version: Maybe<string>; warning: string }> {
  let res;
  try {
    res = await run(bin, ["--version"], { signal });
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    throw new Error(`${bin} --version: ${message(e)}`, { cause: e });
  }
  if (res.code !== 0) throw new Error(`${bin} --version: ${exitStatus(res.code)}`);
  const got = parseVersion(res.stdout);
  if (got === "") {
    return {
      version: { ok: false },
      warning: `Claude Code の版を読み取れませんでした。動作を確認したのは ${testedVersion} です。`,
    };
  }
  const warning =
    got === testedVersion
      ? ""
      : `動作を確認した Claude Code は ${testedVersion} です（いまは ${got}）。動きが違うかもしれません。`;
  return { version: { ok: true, value: got }, warning };
}

// requireMinVersion は bin の版が minVersion 以上かを確かめる。古いか読めなければ ConflictError を投げる。
// 起動できない・待ちきれない・0 でない終了コードのときは、版が古いではなく実行できない旨の ConflictError を投げる。
// signal が取り消されていれば signal.reason を投げる(版が古いとは言わない)。
export async function requireMinVersion(bin: string, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw signal.reason;
  let res;
  try {
    res = await run(bin, ["--version"], { signal: withTimeout(signal, versionTimeout) });
  } catch (e) {
    // 呼び出し元の取り消しだけをそのまま投げる
    if (signal?.aborted) throw signal.reason;
    throw cannotRun(`${bin} --version: ${message(e)}`);
  }
  if (signal?.aborted) throw signal.reason;
  if (res.code !== 0) throw cannotRun(`${bin} --version: ${exitStatus(res.code)}`);
  const got = parseVersion(res.stdout);
  if (atLeast(got, minVersion)) return;
  const shown = versionParts(got).ok ? got : "分かりません";
  throw new ConflictError(
    `Claude Code の版が古いため、エージェントを起動しません(${minVersion} 以降が要ります。今は ${shown})。claude update で更新してください。`,
  );
}

// cannotRun は claude を実行できないときの ConflictError(起動時の警告と言い回しをそろえる)。
function cannotRun(cause: string): ConflictError {
  return new ConflictError(
    `Claude Code（claude）を実行できません。インストールされていて PATH が通っているかを確かめてください: ${cause}`,
  );
}

// atLeast は v が minimum 以上の版か。どちらかが数字を . でつないだ形でなければ偽。
function atLeast(v: string, minimum: string): boolean {
  const a = versionParts(v);
  const b = versionParts(minimum);
  if (!a.ok || !b.ok) return false;
  for (let i = 0; i < Math.max(a.value.length, b.value.length); i++) {
    const x = a.value[i] ?? 0;
    const y = b.value[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

// versionParts は "2.1.358" を [2, 1, 358] にする。数字を . でつないだ形でなければ ok が false。
// 各部分は符号を受け付け、負の数は断る。
function versionParts(v: string): Maybe<number[]> {
  if (v === "") return { ok: false };
  const out: number[] = [];
  for (const f of v.split(".")) {
    if (!/^[+-]?[0-9]+$/.test(f)) return { ok: false };
    const n = Number(f);
    if (n < 0) return { ok: false };
    out.push(n);
  }
  return { ok: true, value: out };
}
