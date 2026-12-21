import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { type AgentView, errorMessage } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { TextArea } from "../../ui/TextArea";
import { agentLabel } from "../workspace/agentStatus";

// 会話の入力欄。Enter で改行、⌘Enter で送信。ターミナルで操作中は送れない
export function Composer({ agent }: { agent: AgentView }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const send = useMutation({
    mutationFn: (body: string) => api.send(agent.id, body),
    onSuccess: () => {
      // 送れたときだけ空にする(失敗したら書いたものを残す)
      setText("");
      void queryClient.invalidateQueries({ queryKey: ["timeline", agent.id] });
      void queryClient.invalidateQueries({ queryKey: ["tree"] });
    },
  });
  // Go の CanSend(terminal 以外)と同じ。判定の正本は Go
  const disabled = agent.status === "terminal";
  const ready = !disabled && text.trim() !== "" && !send.isPending;
  const submit = () => {
    if (ready) send.mutate(text);
  };
  return (
    <form
      className="flex shrink-0 items-end gap-2.5 border-t border-line px-6 pt-3.5 pb-[18px]"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="min-w-0 flex-1">
        <TextArea
          label={`あなたとして ${agentLabel(agent)} に送る`}
          rows={3}
          placeholder={disabled ? "ターミナルで操作中は送れません" : "指示を書く(⌘Enter で送信)"}
          value={text}
          disabled={disabled}
          error={send.isError ? errorMessage(send.error) : undefined}
          className="resize-none"
          onChange={(e) => {
            setText(e.target.value);
            if (send.isError) send.reset();
          }}
          onKeyDown={(e) => {
            // 変換の確定の Enter では送らない(Safari は isComposing が偽で keyCode 229)
            if (e.key === "Enter" && e.metaKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              submit();
            }
          }}
        />
      </div>
      <Button variant="primary" type="submit" disabled={!ready} loading={send.isPending}>
        送信
      </Button>
    </form>
  );
}
