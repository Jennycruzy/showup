import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  root: resolve(import.meta.dirname, "src"),
  publicDir: resolve(import.meta.dirname, "public"),
  build: {
    outDir: resolve(import.meta.dirname, "dist"),
    emptyOutDir: true,
    // The wallet library loads its signer with a top-level await.
    target: "esnext",
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, "src/index.html"),
        probe: resolve(import.meta.dirname, "src/probe/index.html"),
        app: resolve(import.meta.dirname, "src/app/index.html"),
      },
    },
  },
  optimizeDeps: { exclude: ["fiber-lsp-sdk"] },
  server: { proxy: { "/api": "http://127.0.0.1:8080", "/lsp": "http://127.0.0.1:8227" } },
});
