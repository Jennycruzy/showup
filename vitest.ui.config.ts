import { defineConfig } from "vitest/config";

// The screens in a real browser, with the server's answers replaced by fixed ones. Needs a browser: pnpm exec playwright install chromium
export default defineConfig({
  test: { include: ["apps/web/ui/**/*.ui.test.ts"], testTimeout: 60_000, hookTimeout: 60_000 },
});
