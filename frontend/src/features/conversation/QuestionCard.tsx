import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { errorMessage, type ItemView, type QuestionView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { CheckboxGroup } from "../../ui/CheckboxGroup";
import { RadioGroup } from "../../ui/RadioGroup";
import { TextField } from "../../ui/TextField";

// 1 つの質問への書きかけの答え。labels は選んだ選択肢、other は「その他」に書いた文
type Draft = { labels: string[]; other: string };

// 返事を済ませた質問の文言。pending は答える欄を出す
const resolved: Record<string, string> = {
  allow: "回答しました",
  deny: "答えませんでした",
  expired: "プロセスが止まったため無効になりました",
};

// 答えになっているか(ボタンを押せるようにするための即時チェック。判定の正本はバックエンド)
const answered = (d: Draft) => d.labels.length > 0 || d.other.trim() !== "";

// エージェントからの質問(AskUserQuestion)。返事待ち(pending)のときだけ答える欄と「回答する」「答えない」を出す
export function QuestionCard({ agentId, item }: { agentId: string; item: ItemView }) {
  const pending = item.permission === "pending";
  return (
    <Card tone="warning">
      <div className="flex flex-col gap-3">
        <p className="m-0 text-xs text-waiting">
          {pending ? "質問に答えてください" : (resolved[item.permission] ?? item.permission)}
        </p>
        {pending ? <QuestionForm agentId={agentId} item={item} /> : <Answers item={item} />}
      </div>
    </Card>
  );
}

function QuestionForm({ agentId, item }: { agentId: string; item: ItemView }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const [drafts, setDrafts] = useState<Draft[]>(() => item.questions.map(() => ({ labels: [], other: "" })));
  const onSuccess = () => {
    void queryClient.invalidateQueries({ queryKey: ["timeline", agentId] });
    void queryClient.invalidateQueries({ queryKey: ["tree"] });
  };
  const answer = useMutation({
    mutationFn: () =>
      api.answerQuestion(
        agentId,
        item.requestId,
        item.questions.map((q, i) => ({ question: q.text, labels: drafts[i].labels, other: drafts[i].other })),
      ),
    onSuccess,
  });
  const decline = useMutation({ mutationFn: () => api.respondPermission(agentId, item.requestId, false), onSuccess });
  // 送れたあとは、取り直して項目が済んだ形になるまで押せなくする(2 回目の返事を送らない)
  const locked = answer.isPending || answer.isSuccess || decline.isPending || decline.isSuccess;
  const error = answer.error ?? decline.error;

  const update = (i: number, next: Draft) => setDrafts((ds) => ds.map((d, j) => (j === i ? next : d)));

  return (
    <>
      {item.questions.map((q, i) => (
        // 同じ文の質問は来ない(バックエンドの timeline.parseQuestions が許可確認に戻す)
        <QuestionField key={q.text} question={q} draft={drafts[i]} disabled={locked} onChange={(d) => update(i, d)} />
      ))}
      <div className="flex gap-2">
        <Button
          variant="primary"
          loading={answer.isPending}
          disabled={locked || !drafts.every(answered)}
          onClick={() => answer.mutate()}
        >
          回答する
        </Button>
        <Button variant="secondary" loading={decline.isPending} disabled={locked} onClick={() => decline.mutate()}>
          答えない
        </Button>
      </div>
      {error && (
        <p role="alert" className="m-0 text-xs text-danger">
          {errorMessage(error)}
        </p>
      )}
    </>
  );
}

// 1 つの質問の欄。1 つだけ選ぶ質問では、選択肢と「その他」のどちらか一方だけを答えにする
function QuestionField({
  question,
  draft,
  disabled,
  onChange,
}: {
  question: QuestionView;
  draft: Draft;
  disabled: boolean;
  onChange: (d: Draft) => void;
}) {
  const options = question.options.map((o) => ({ value: o.label, label: o.label, description: o.description }));
  return (
    <div className="flex flex-col gap-2">
      {question.header && <span className="text-2xs text-ink-sub">{question.header}</span>}
      {question.multiSelect ? (
        <CheckboxGroup
          label={question.text}
          options={options}
          value={draft.labels}
          disabled={disabled}
          onValueChange={(labels) => onChange({ ...draft, labels })}
        />
      ) : (
        <RadioGroup
          label={question.text}
          options={options}
          value={draft.labels[0] ?? ""}
          disabled={disabled}
          onValueChange={(label) => onChange({ labels: [label], other: "" })}
        />
      )}
      <TextField
        label="その他"
        value={draft.other}
        disabled={disabled}
        onChange={(e) => onChange({ labels: question.multiSelect ? draft.labels : [], other: e.target.value })}
      />
    </div>
  );
}

// 済んだ質問。答えたときは質問ごとの答えを出し、答えなかった・無効になったときは質問だけを並べる
function Answers({ item }: { item: ItemView }) {
  if (item.permission !== "allow") {
    return (
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {item.questions.map((q) => (
          <li key={q.text} className="text-xs text-ink-sub">
            {q.text}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <dl className="m-0 flex flex-col gap-2">
      {item.questions.map((q) => (
        <div key={q.text} className="flex flex-col gap-0.5">
          <dt className="text-xs text-ink-sub">{q.text}</dt>
          <dd className="m-0 break-all text-ui text-ink">{q.answer}</dd>
        </div>
      ))}
    </dl>
  );
}
