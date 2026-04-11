import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    exclude: ["dist/**", "e2e/**", "node_modules/**", "test-results/**"],
  },
});
