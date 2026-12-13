import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["apps/**/*.test.ts", "packages/**/*.test.ts", "scripts/**/*.test.ts"],
    exclude: ["apps/web/ui/**", "**/node_modules/**", "**/dist/**", "**/*.live.test.ts", "**/*.devnet.test.ts"],
  },
});
