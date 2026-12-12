/**
 * Vite+ settings for `@gadgets/swarm`: the `build` (the type check) and a hand-declared `test` task.
 *
 * `node --test`, not vitest, as in `scripts/` and `packages/api-cli`: the coordinator is a plain
 * Node program and its suites need nothing vitest adds. So this uses only the shared watchdog
 * (`withTestTimeout`), declaring its policy variables in `cache.env` so a cached run keeps them
 * (`scripts/vitest-task.test.ts` checks it).
 *
 * The suites write only under the OS temp directory: a suite writing in the workspace would be
 * writing its own cached input.
 */

import { TESTS_WITH_TIMEOUT_ENV, withTestTimeout } from "@gadgets/scripts/vitest-task";

export default {
  run: {
    tasks: {
      build: { command: "tsc" },
      test: {
        command: withTestTimeout("node --test 'src/**/*.test.ts'"),
        cache: {
          env: TESTS_WITH_TIMEOUT_ENV,
          input: [
            { auto: true },
            { pattern: "!**/node_modules/.vite/**", base: "workspace" },
            { pattern: "!**/node_modules/.vite-temp/**", base: "workspace" },
            { pattern: "!**/.wrangler/**", base: "workspace" },
          ],
          // No artifacts: the terminal output is still replayed on a hit.
          output: [],
        },
      },
    },
  },
};
