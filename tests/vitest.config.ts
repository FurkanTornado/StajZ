import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@stajz/contracts": `${rootDir}packages/contracts/src/index.ts`,
      "@stajz/ai-core": `${rootDir}packages/ai-core/src/index.ts`,
      "@stajz/rules": `${rootDir}packages/modules/rules/src/index.ts`,
      "@stajz/testkit": `${rootDir}packages/testkit/src/index.ts`,
    },
  },
  test: {
    include: ["tests/integration/**/*.test.ts", "tests/security/**/*.test.ts"],
    environment: "node",
    clearMocks: true,
  },
});
