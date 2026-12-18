import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Unit tests only. They use a fake SDK, so they need no Render account; scripts/e2e.sh covers the real thing.
    include: ["app/test/**/*.test.ts"],
  },
});
