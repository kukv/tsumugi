import { useMutation, useQueryClient } from "@tanstack/react-query";
import { SquareTerminal } from "lucide-react";
import { type AgentView, errorMessage } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { showNotice } from "../../app/notice";
import { Button } from "../../ui/Button";

// ターミナルで操作中に、入力欄の代わりに出す戻し方
export function TerminalBar({ agent }: { agent: AgentView }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const back = useMutation({
    mutationFn: () => api.returnFromTerminal(agent.id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["tree"] }),
    onError: (e: unknown) => showNotice(errorMessage(e)),
  });
  return (
    <div className="flex items-center gap-3 rounded-[18px] border border-edge bg-surface-2 px-4 py-3">
      <SquareTerminal aria-hidden="true" className="size-5 shrink-0 text-ink-sub" strokeWidth={1.7} />
      <div className="min-w-0 flex-1">
        <p className="m-0 text-ui font-medium">ターミナルで操作中</p>
        {/* 終了せずに戻すと、ターミナルとアプリの両方が同じセッションを動かしてしまう */}
        <p className="m-0 text-xs text-ink-sub">ターミナルの claude を終了してから戻してください。</p>
      </div>
      <Button variant="primary" loading={back.isPending} onClick={() => back.mutate()}>
        アプリに戻す
      </Button>
    </div>
  );
}
