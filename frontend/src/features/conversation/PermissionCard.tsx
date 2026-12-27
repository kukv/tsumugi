import { useMutation, useQueryClient } from "@tanstack/react-query";
import { errorMessage, type ItemView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Disclosure } from "../../ui/Disclosure";
import { inputPretty, inputText } from "./summary";

// 返事を済ませた許可確認の文言。pending はボタンを出す
const resolved: Record<string, string> = {
  allow: "許可しました",
  deny: "拒否しました",
  expired: "プロセスが停止したため無効になりました",
};

// サンドボックスが許可リストに無い先へつなぐ前の確認の道具の名前。入力は { host }
const networkTool = "SandboxNetworkAccess";

// 許可確認の項目。返事待ち(pending)のときだけ「許可」「拒否」を出す
export function PermissionCard({ agentId, item }: { agentId: string; item: ItemView }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const respond = useMutation({
    mutationFn: (allow: boolean) => api.respondPermission(agentId, item.requestId, allow),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["timeline", agentId] });
      void queryClient.invalidateQueries({ queryKey: ["tree"] });
    },
  });
  const pending = item.permission === "pending";
  // 送れたあとは、取り直して項目が済んだ形になるまで押せなくする(2 回目の返事を送らない)
  const locked = respond.isPending || respond.isSuccess;
  // つなぐ先の確認は道具の名前でなく、つなぐ先を見せる
  const network = item.toolName === networkTool;
  return (
    <Card tone="warning">
      <div className="flex flex-col gap-2.5">
        <p className="m-0 text-xs text-waiting">
          {pending
            ? network
              ? "接続の許可を求めています"
              : "実行の許可を求めています"
            : (resolved[item.permission] ?? item.permission)}
        </p>
        {/* 要約は入力の最初の文字列の値だけなので、切らずに出し、入力の全体も開いて見られるようにする */}
        <p className="m-0 font-mono text-ui break-all whitespace-pre-wrap">{`${network ? "ネットワーク" : item.toolName} ${inputText(item.input)}`}</p>
        <Disclosure summary={<span>入力の全体</span>}>
          <pre className="m-0 font-mono text-xs break-all whitespace-pre-wrap text-ink">{inputPretty(item.input)}</pre>
        </Disclosure>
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
        {respond.isError && (
          <p role="alert" className="m-0 text-xs text-danger">
            {errorMessage(respond.error)}
          </p>
        )}
      </div>
    </Card>
  );
}
