import type { localMachine as contractLocalMachine } from "../../../backend/src/rpc/remote";
import type { MachineView } from "../api/client";

// 手元の PC の ID。画面は backend の値を読まないので、同じ値をここにも持つ(型が、ずれを見つける)
export const localMachine: typeof contractLocalMachine = "local";

// リモートの依存が無いときの、手元の PC
export const onlyLocal: MachineView = {
  id: localMachine,
  kind: "local",
  name: "",
  via: "",
  state: "online",
  version: "",
};

export const isLocal = (machine: MachineView): boolean => machine.id === localMachine;

// 要求が届くか。手元の PC はいつも届く
export const isOnline = (machine: MachineView): boolean => isLocal(machine) || machine.state === "online";

// 見出しと一覧に出す PC の名前
export const machineName = (machine: MachineView): string => (isLocal(machine) ? "この PC" : machine.name);

// 手元だけのときの localStorage のキーは今までと同じで、手元以外は PC の ID を付けて分ける
export const storageKey = (key: string, machine: string): string =>
  machine === localMachine ? key : `${key}:${machine}`;

// 手元以外の PC のものを扱うダイアログの題に、PC の名前を添える
export const withMachine = (title: string, machine: MachineView): string =>
  isLocal(machine) ? title : `${title}（${machine.name}）`;

// 一覧に出す状態。つながっていれば ""
export function machineStateLabel(state: MachineView["state"]): string {
  switch (state) {
    case "online":
      return "";
    case "connecting":
      return "接続中";
    case "offline":
      return "接続できません";
    case "incompatible":
      return "アップデートが必要です";
    case "denied":
      return "許可されていません";
    default:
      state satisfies never;
      return "";
  }
}

// アプリの版が違ってつながらないときの、両方の版。どちらかが分からなければ ""
export const versionGap = (local: MachineView, machine: MachineView): string =>
  machine.state === "incompatible" && local.version !== "" && machine.version !== ""
    ? `この PC: ${local.version}、${machine.name}: ${machine.version}`
    : "";
