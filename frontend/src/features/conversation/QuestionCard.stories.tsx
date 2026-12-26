import type { Meta, StoryObj } from "@storybook/react-vite";
import { ApiError, type ItemView, type QuestionView } from "../../api/client";
import { sampleAgent, sampleQuestion } from "../../testing/samples";
import { withApi } from "../../testing/StoryProviders";
import { QuestionCard } from "./QuestionCard";

const multi: QuestionView = {
  text: "PR に何を書きますか？",
  header: "PR の本文",
  multiSelect: true,
  options: [
    { label: "変更の要約", description: "何をなぜ変えたか" },
    { label: "確かめ方", description: "流したテストと手順" },
    { label: "残っている課題", description: "" },
  ],
  answer: "",
};

const item: ItemView = sampleQuestion;

const meta: Meta<typeof QuestionCard> = {
  title: "features/QuestionCard",
  component: QuestionCard,
  args: { agentId: sampleAgent.id, item },
  decorators: [
    (Story) => (
      <div className="w-[620px] p-6">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof QuestionCard>;

export const 返事待ち_1つ選ぶ: Story = { decorators: [withApi()] };

export const 返事待ち_複数選ぶ: Story = { args: { item: { ...item, questions: [multi] } }, decorators: [withApi()] };

export const 回答した: Story = {
  args: {
    item: {
      ...item,
      permission: "allow",
      questions: [
        { ...item.questions[0], answer: "push だけ" },
        { ...multi, answer: "変更の要約, 確かめ方" },
      ],
    },
  },
  decorators: [withApi()],
};

export const 答えなかった: Story = { args: { item: { ...item, permission: "deny" } }, decorators: [withApi()] };

export const 無効になった: Story = { args: { item: { ...item, permission: "expired" } }, decorators: [withApi()] };

// 選んで回答すると、送れなかった文が下に出る
export const 回答を送れない: Story = {
  decorators: [withApi({ answerQuestion: () => Promise.reject(new ApiError("not_found", "見つかりません")) })],
};
