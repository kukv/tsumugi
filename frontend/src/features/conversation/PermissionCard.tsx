import type { ReactNode } from "react";
import { errorMessage, type ItemView } from "../../api/client";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Disclosure } from "../../ui/Disclosure";
import { ErrorText } from "../../ui/ErrorText";
import { inputPretty, inputText, inputValue } from "./summary";
import { useRespondPermission } from "./useConversationActions";

// 許可確認の状態の文言。空は許可確認でない項目で、ここには来ない
export const permissionStatusLabels: Record<ItemView["permission"], string> = {
  pending: "実行の許可を求めています",
  allow: "許可しました",
  deny: "拒否しました",
  expired: "プロセスが停止したため無効になりました",
  "": "",
};

// サンドボックスが許可リストに無い先へつなぐ前の確認の道具の名前。入力は { host }
const networkTool = "SandboxNetworkAccess";
// サンドボックスの外でアプリを起動する前の確認の道具の名前。入力は { command, worktree }
const launchTool = "mcp__tsumugi__ws_launch";
// どの AI も使用率が高いときに、エージェントを作る前の確認の道具の名前。入力は { title, reason, ai }
const spawnTool = "mcp__tsumugi__ws_spawn";

// 許可確認を、道具の名前でなく利用者の言葉で見せる道具。title は返事待ちの文、label は入力の前に付ける名前
const known: Readonly<Record<string, { title: string; label: string }>> = {
  [networkTool]: { title: "接続の許可を求めています", label: "ネットワーク" },
  [launchTool]: { title: "サンドボックスの外でアプリを起動する許可を求めています", label: "起動" },
  [spawnTool]: {
    title: "どの AI も使用率が高くなっています。エージェントを作る許可を求めています",
    label: "エージェント",
  },
};

// 許可確認の枠と、状態の文、道具の呼び名と要約の行。返事を送る部品は持たない
export function PermissionSummary({
  status,
  toolName,
  summary,
  children,
}: {
  status: string;
  toolName: string;
  summary: string;
  children?: ReactNode;
}) {
  return (
    <Card tone="warning">
      <div className="flex flex-col gap-2.5">
        <p className="m-0 text-xs text-waiting">{status}</p>
        {/* 要約は入力の最初の文字列の値だけなので、切らずに出す */}
        <p className="m-0 font-mono text-ui break-all whitespace-pre-wrap">{`${known[toolName]?.label ?? toolName} ${summary}`}</p>
        {children}
      </div>
    </Card>
  );
}

// 許可確認の項目。返事待ち(pending)のときだけ「許可」「拒否」を出す
export function PermissionCard({ agentId, item }: { agentId: string; item: ItemView }) {
  const respond = useRespondPermission(agentId, item.requestId);
  const pending = item.permission === "pending";
  // 送れたあとは、取り直して項目が済んだ形になるまで押せなくする(2 回目の返事を送らない)
  const locked = respond.isPending || respond.isSuccess;
  const shown = known[item.toolName];
  return (
    <PermissionSummary
      status={pending && shown !== undefined ? shown.title : permissionStatusLabels[item.permission]}
      toolName={item.toolName}
      summary={inputText(item.input)}
    >
      {item.toolName === spawnTool && <p className="m-0 text-ui">{inputValue(item.input, "reason")}</p>}
      {/* 要約だけでは分からないので、入力の全体も開いて見られるようにする */}
      <Disclosure summary={<span>入力の全体</span>}>
        <pre className="m-0 font-mono text-xs break-all whitespace-pre-wrap text-ink">{inputPretty(item.input)}</pre>
      </Disclosure>
      {pending && item.toolName === launchTool && (
        <p className="m-0 text-xs text-ink-sub">許可すると、このリポジトリの同じコマンドは次から確認なしで起動します</p>
      )}
      {pending && item.toolName === spawnTool && (
        <p className="m-0 text-xs text-ink-sub">{`許可すると ${inputValue(item.input, "ai")} で作ります`}</p>
      )}
      {pending && (
        <div className="flex gap-2">
          <Button
            variant="primary"
            loading={respond.isPending && respond.variables}
            disabled={locked}
            onClick={() => respond.mutate(true)}
          >
            許可
          </Button>
          <Button
            variant="secondary"
            loading={respond.isPending && !respond.variables}
            disabled={locked}
            onClick={() => respond.mutate(false)}
          >
            拒否
          </Button>
        </div>
      )}
      {respond.isError && <ErrorText>{errorMessage(respond.error)}</ErrorText>}
    </PermissionSummary>
  );
}
