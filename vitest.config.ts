import { defineConfig } from "vitest/config";
import { resolve } from "path";

export default defineConfig({
  test: {
    environment: "node",
    include: ["**/__tests__/**/*.test.ts", "**/*.test.ts"],
    // `.claude/**` ignora cópias de worktrees de outras sessões aninhadas aqui.
    exclude: ["node_modules", ".next", "**/.claude/**"],
  },
  resolve: {
    alias: {
      "@": resolve(__dirname, "."),
    },
  },
});
