import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // e2e/ talks to a real Render account (`npm run e2e`); test/ runs against a fake SDK.
    include: ["test/**/*.test.ts"],
  },
});
