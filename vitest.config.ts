import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.spec.ts"],
    setupFiles: ["test/setup.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // The HAP-touching layer is deliberately kept thin and untested — see the
      // Development section of the README. All the logic it calls lives in
      // src/util/ and src/api/, which are covered exhaustively.
      exclude: ["src/index.ts", "src/settings.ts", "src/platform.ts", "src/accessories/**"],
    },
  },
});
