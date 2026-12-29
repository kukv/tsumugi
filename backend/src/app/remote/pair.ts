import { ConflictError } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import type { Dialer } from "./channel";
import type { Clock, MachineRepository } from "./deps";
import { dialBox } from "./dial";
import * as handshake from "./handshake";
import { errorKind } from "./kind";

const pairLimitMs = 30_000;

const unreachable = "相手の PC につながりません";
// 相手が許可を記録したあとで切れると、相手の側にだけ許可が残る。どこで切れたかは、こちらからは分からない
const interrupted =
  "接続が途中で切れました。やり直さないときは、相手の PC の「この PC を操作できる PC」にこの PC が残っていないか確かめてください";

export type PairDeps = {
  readonly self: handshake.Self;
  readonly name: remote.DeviceName;
  readonly machines: MachineRepository;
  readonly clock: Clock;
};

// pairMachine は、相手の PC に出たコードで確かめ合い、つなぐ相手として記録する。もう記録した相手なら上書きする。
// つながらないことは infra のエラーのままだと画面に理由が出ないので、ConflictError に包む。
export async function pairMachine(d: PairDeps, dialer: Dialer, host: string, rawCode: string): Promise<remote.Machine> {
  const code = remote.Code.parse(rawCode);
  const abort = new AbortController();
  const stopLimit = d.clock.after(pairLimitMs, () => abort.abort());
  try {
    const box = await dialBox(dialer, abort.signal).catch((e: unknown) => {
      console.warn("ペアリングの相手につながりません", { kind: errorKind(e) });
      throw new ConflictError(unreachable, { cause: e });
    });
    if (box === undefined) throw new ConflictError(unreachable);
    const got = await handshake.pair(box, d.self, d.name, code);
    if (!got.ok) {
      console.warn("ペアリングできません", { reason: got.reason });
      throw new ConflictError(failureText(got.reason));
    }
    if (got.key === d.self.identity.publicKey) throw new ConflictError("この PC 自身は追加できません");
    const machine = remote.newMachine({ id: d.self.crypto.peerID(got.key), name: got.name, key: got.key, host });
    await d.machines.save(machine);
    console.info("つなぐ PC を追加しました", { peer: machine.id, name: machine.name });
    return machine;
  } finally {
    stopLimit();
    abort.abort();
  }
}

function failureText(reason: handshake.Failure): string {
  switch (reason) {
    case "denied":
      return "コードが違うか、期限が切れています";
    case "incompatible":
      return "tsumugi の版が違います。両方を更新してください";
    case "closed":
    case "malformed":
    case "signature":
    case "wrong_key":
      return interrupted;
    default:
      reason satisfies never;
      return interrupted;
  }
}
