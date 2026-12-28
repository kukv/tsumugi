// E2E の画面のビルド。入口と出力だけを変え、ほかは配るビルドと同じにする
import { defineConfig } from "vite";
import base from "./vite.config";

export default defineConfig({
  ...base,
  build: { outDir: "e2e/dist", rolldownOptions: { input: "e2e/index.html" } },
});
