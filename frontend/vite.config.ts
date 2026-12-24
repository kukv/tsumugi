/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import wails from "@wailsio/runtime/plugins/vite";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  // Electrobun 向け(mode = electrobun)は views:// から読むので相対パスにし、Wails の出力とは別の場所に出す
  ...(mode === "electrobun" && {
    base: "./",
    build: { outDir: "dist-electrobun", rollupOptions: { input: "electrobun.html" } },
  }),
  server: {
    host: "127.0.0.1",
    port: Number(process.env.WAILS_VITE_PORT) || 9245,
    strictPort: true,
  },
  plugins: [react(), tailwindcss(), ...(mode === "electrobun" ? [] : [wails("./bindings")])],
  test: {
    environment: "jsdom",
    setupFiles: ["src/testing/setup.ts"],
  },
}));
