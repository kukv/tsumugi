import { useState } from "react";
import { errorMessage, type ItemView, type QuestionView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { CheckboxGroup } from "../../ui/CheckboxGroup";
import { ErrorText } from "../../ui/ErrorText";
import { RadioGroup } from "../../ui/RadioGroup";
import { TextField } from "../../ui/TextField";
import { useAnswerQuestion, useRespondPermission } from "./useConversationActions";

// 1 つの質問への書きかけの答え。labels は選んだ選択肢、other は「その他」に書いた文
type Draft = { labels: string[]; other: string };

// 質問の状態の文言。空は質問でない項目で、ここには来ない
const statusLabels: Record<ItemView["permission"], string> = {
  pending: "質問に回答してください",
  allow: "回答しました",
  deny: "スキップしました",
  expired: "プロセスが停止したため無効になりました",
  "": "",
};

// 答えになっているか(ボタンを押せるようにするための即時チェック。判定の正本はバックエンド)
const answered = (d: Draft) => d.labels.length > 0 || d.other.trim() !== "";

// エージェントからの質問(AskUserQuestion)。返事待ち(pending)のときだけ答える欄と「回答する」「答えない」を出す
export function QuestionCard({ agentId, item }: { agentId: string; item: ItemView }) {
  const pending = item.permission === "pending";
  return (
    <Card tone="warning">
      <div className="flex flex-col gap-3">
        <p className="m-0 text-xs text-waiting">{statusLabels[item.permission]}</p>
        {pending ? <QuestionForm agentId={agentId} item={item} /> : <Answers item={item} />}
      </div>
    </Card>
  );
}

function QuestionForm({ agentId, item }: { agentId: string; item: ItemView }) {
  const [drafts, setDrafts] = useState<Draft[]>(() => item.questions.map(() => ({ labels: [], other: "" })));
  const { online } = useApp();
  const answer = useAnswerQuestion(agentId, item.requestId);
  const decline = useRespondPermission(agentId, item.requestId);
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
          disabled={locked || !online || !drafts.every(answered)}
          onClick={() =>
            answer.mutate(
              item.questions.map((q, i) => ({ question: q.text, labels: drafts[i].labels, other: drafts[i].other })),
            )
          }
        >
          回答
        </Button>
        <Button
          variant="secondary"
          loading={decline.isPending}
          disabled={locked || !online}
          onClick={() => decline.mutate(false)}
        >
          スキップ
        </Button>
      </div>
      {error && <ErrorText>{errorMessage(error)}</ErrorText>}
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
          <dd className="m-0 text-ui break-all text-ink">{q.answer}</dd>
        </div>
      ))}
    </dl>
  );
}
