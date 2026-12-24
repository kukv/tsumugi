import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // bindings は Wails の生成物なので見ない
  { ignores: ["node_modules", "dist", "dist-electrobun", "bindings", "storybook-static"] },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // electrobun/view は Hutch の devkit にしか無いので、読むのは Electrobun 版の入口だけにする
      "no-restricted-imports": ["error", { paths: [{ name: "electrobun/view", message: "main.electrobun.tsx だけが import する" }] }],
    },
  },
  { files: ["src/main.electrobun.tsx"], rules: { "no-restricted-imports": "off" } },
);
