import { defineConfig } from "vitest/config";

// One run for every workspace, so their test files share the cores instead of waiting for the workspace before.
export default defineConfig({
  test: {
    globalSetup: "./vitest.temp-folder.ts",
    projects: ["apps/desktop", { test: { name: "packages", include: ["packages/*/{src,test}/**/*.test.ts"], testTimeout: 20_000 } }],
  },
});
