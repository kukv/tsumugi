import type { Preview } from "@storybook/react-vite";
import "../src/theme/index.css";

const preview: Preview = {
  // 実機では窓のぼかしが透けるので body は塗らない。Story では、それに近い暗い地を敷く
  decorators: [
    (Story) => (
      <div style={{ minHeight: "100vh", background: "#1e1e21" }}>
        <Story />
      </div>
    ),
  ],
  parameters: {
    layout: "fullscreen",
  },
};

export default preview;
