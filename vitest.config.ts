import path from "node:path";
import { configDefaults, defineConfig, mergeConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { longestFirst } from "./scripts/verify/test-weights.js";
import { resolveReporters } from "./scripts/verify/vitest-reporters.js";
import viteConfig from "./vite.config.js";
import { ISOLATED_TEST_GLOBS, SHARED_TEST_EXCLUDES, SHARED_TEST_GLOBS, TEST_TIMEOUT_MS } from "./vitest-projects.js";

const HARMLESS_TEST_LOGS = new Set([
  "Removing XFA form data as pdf-lib does not support reading or writing XFA",
  "Warning: Please use the `legacy` build in Node.js environments.",
  "Warning: Indexing all PDF objects",
]);
const HARMLESS_TEST_LOG_PATTERNS = [/^Trying to parse invalid object: /, /^Invalid object ref: /];

function isHarmlessTestLogLine(line: string): boolean {
  return HARMLESS_TEST_LOGS.has(line) || HARMLESS_TEST_LOG_PATTERNS.some((pattern) => pattern.test(line));
}

function suppressHarmlessTestLog(log: string): false | undefined {
  const lines = log
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.length > 0 && lines.every(isHarmlessTestLogLine) ? false : undefined;
}

class LongestFirstSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const ordered = longestFirst(await super.sort(files), (spec) => path.relative(this.ctx.config.root, spec.moduleId));
    if (ordered.length !== files.length || new Set(ordered).size !== new Set(files).size)
      throw new Error("Reordering changed the test files");
    return ordered;
  }
}

export default mergeConfig(
  viteConfig,
  defineConfig({
    cacheDir: ".cache/vitest",
    test: {
      execArgv: ["--disable-warning=ExperimentalWarning"],
      fsModuleCachePath: ".cache/vitest-modules",
      setupFiles: ["./tests/setup-fast-check.ts"],
      testTimeout: TEST_TIMEOUT_MS,
      reporters: resolveReporters(configDefaults.reporters, { isTTY: Boolean(process.stdout.isTTY), term: process.env.TERM }),
      sequence: { sequencer: LongestFirstSequencer },
      onConsoleLog: suppressHarmlessTestLog,
      projects: [
        {
          extends: true,
          test: {
            name: "shared",
            include: SHARED_TEST_GLOBS,
            exclude: [...configDefaults.exclude, ...SHARED_TEST_EXCLUDES],
            isolate: false,
          },
        },
        { extends: true, test: { name: "isolated", include: ISOLATED_TEST_GLOBS, isolate: true } },
      ],
    },
  }),
);
