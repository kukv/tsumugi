/// <reference types="vitest/config" />
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";

// https://vitejs.dev/config/
export default defineConfig({
  // views:// から読むので相対パスにする
  base: "./",
  // electrobun/view は Hutch が用意する devkit から読む。テストと Storybook は electrobun/view を読まないので、devkit が無くても通る
  resolve: {
    alias: {
      "electrobun/view": path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        "../backend/.hutch/devkit/api/browser/index.ts",
      ),
    },
  },
  plugins: [react(), tailwindcss()],
  test: {
    environment: "jsdom",
    setupFiles: ["src/testing/setup.ts"],
  },
});
