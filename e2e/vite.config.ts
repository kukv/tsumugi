// E2E の画面のビルド。入口と出力だけを変え、ほかは配るビルドと同じにする
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type UserConfig } from "vite";
import base from "../frontend/vite.config";

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  ...(base as UserConfig),
  // Tailwind は root の下からクラスを探すので、frontend/ を含むリポの直下にする
  root: path.dirname(here),
  build: {
    outDir: path.join(here, "dist"),
    emptyOutDir: true,
    rolldownOptions: { input: path.join(here, "frontend/index.html") },
  },
});
