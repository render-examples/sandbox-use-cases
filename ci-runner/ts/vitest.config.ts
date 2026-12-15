import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // app/e2e is Playwright's; ci/test holds the runner's own tests (`make test-ci`).
    include: ["app/test/**/*.test.ts", "ci/test/**/*.test.ts"],
  },
});
