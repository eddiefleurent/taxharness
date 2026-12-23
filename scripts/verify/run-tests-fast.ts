import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { isIsolatedTest } from "../../vitest-projects.js";

declare const Bun: { Transpiler: new (options: { loader: string }) => { scanImports(source: string): { path: string }[] } };

const supportedMethods = new Set([
  "toBe",
  "toBeCloseTo",
  "toBeGreaterThan",
  "toBeGreaterThanOrEqual",
  "toBeLessThan",
  "toBeLessThanOrEqual",
  "toBeNull",
  "toBeUndefined",
  "toContain",
  "toEqual",
  "toHaveLength",
  "toMatch",
  "toMatchObject",
  "toThrow",
  "toFixed",
  "toISOString",
  "toLocaleString",
  "toLowerCase",
  "toUpperCase",
]);

export function eligible(file: string, source: string): boolean {
  if (!file.endsWith(".test.ts") || isIsolatedTest(file)) return false;
  const rest = source.replace(/^import \{ (?:describe, )?(?:expect, )?(?:it|test) \} from ["']vitest["'];?$/m, "");
  if (
    rest === source ||
    /vitest|\b(?:vi|onTestFinished|onTestFailed|require|process|Bun|jest|jsdom|window(?=\s*\.)|document|fetch|setTimeout|setInterval|setImmediate|queueMicrotask|MessageChannel)\b|\bimport\s*\(|\b(?:describe|test|it|expect)\s*(?:\.|\[)|\b(?:it|test)\s*\([^\n]*,\s*(?:async\s*)?\(\s*[^)\s]|\.(?:resolves|rejects|soft|poll)\b/.test(
      rest,
    )
  )
    return false;
  for (const [, method] of rest.matchAll(/\.\s*(to[A-Z]\w*)\b/g)) {
    if (!method || !supportedMethods.has(method)) return false;
  }
  try {
    return new Bun.Transpiler({ loader: "ts" })
      .scanImports(rest)
      .every((item) =>
        /^(?:\.\.\/(?:\.\.\/)?src\/(?:(?:tax|security|export|pipeline|ai)\/|ui\/(?:shared\/)?record-keys\.js$)|\.?\.\/helpers\/property-harness\.js$)/.test(
          item.path,
        ),
      );
  } catch {
    return false;
  }
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<boolean>((done) => {
    const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stdout.on("data", (chunk) => process.stderr.write(chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      console.error(error.message);
      done(false);
    });
    child.on("close", (code) => {
      if (command === "bun") {
        const report =
          /^([.]+)\n\n(\d+) pass\n0 fail\n(?:\d+ expect\(\) calls\n)?Ran (\d+) tests? across (\d+) files?\. \[[\d.]+m?s\]\n$/.exec(stderr);
        if (
          code === 0 &&
          report &&
          report[1]?.length === Number(report[2]) &&
          report[2] === report[3] &&
          Number(report[4]) === args.length - 2
        )
          return done(true);
      } else if (code === 0 && !stderr) return done(true);
      console.error(stderr || "Missing test report");
      done(false);
    });
  });
}

const VITEST_BATCH_SIZE = 200;

export function chunkTestFiles(files: readonly string[], batchSize: number): string[][] {
  if (!Number.isInteger(batchSize) || batchSize <= 0) throw new RangeError(`batchSize must be a positive integer: ${batchSize}`);
  const batches: string[][] = [];
  for (let i = 0; i < files.length; i += batchSize) batches.push(files.slice(i, i + batchSize));
  return batches;
}

async function execute(files: string[], fast: boolean) {
  const env = { ...process.env, TAXHARNESS_FAIL_ON_STDERR: "1", NO_COLOR: "1" };
  if (fast)
    return run(
      "bun",
      ["test", "--dots", ...files.map((file) => `./${file}`)],
      Object.fromEntries(Object.entries(env).filter(([key]) => key !== "GITHUB_ACTIONS")),
    );
  const dir = mkdtempSync(join(tmpdir(), "taxharness-vite-"));
  try {
    const config = join(dir, "config.mts");
    writeFileSync(
      config,
      `import config from ${JSON.stringify(resolve("vitest.config.ts"))};
      const original = config.test.onConsoleLog;
      config.test.onConsoleLog = (log, type) => {
        if (original(log, type) === false) return false;
        if (type === "stderr") {
          process.stderr.write(log);
          return false;
        }
      };
      export default {...config,cacheDir:${JSON.stringify(dir)}}`,
    );
    const vitest = resolve("node_modules/vitest/vitest.mjs");
    for (const batch of chunkTestFiles(files, VITEST_BATCH_SIZE)) {
      if (!(await run("node", [vitest, "run", "--config", config, "--no-cache", "--silent=false", "--maxWorkers=2", ...batch], env)))
        return false;
    }
    return true;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main(args: string[]) {
  const paths: string[] = [];
  let json = false;
  while (args.length) {
    const arg = args.shift();
    if (arg === "--json") json = true;
    else if (arg === "--files-from" || arg === "-") {
      const input = arg === "-" ? "-" : args.shift();
      if (!input) throw new Error("Missing file list");
      paths.push(
        ...readFileSync(input === "-" ? 0 : input, "utf8")
          .split(/\s+/)
          .filter(Boolean),
      );
    } else if (arg) paths.push(arg);
  }
  const files = [...new Set(paths.map((file) => relative(process.cwd(), resolve(file))))];
  if (!files.length) throw new Error("Expected test paths or --files-from <path|->");
  for (const file of files)
    if (!/^tests\/(?:[\w-]+\/)*[\w.-]+\.test\.tsx?$/.test(file) || !statSync(file).isFile()) throw new Error(`Invalid test path: ${file}`);
  const entries = files.map((file) => ({ file, fast: eligible(file, readFileSync(file, "utf8")) }));
  const lanes = await Promise.all(
    [true, false].map(async (fast) => {
      const paths = entries.filter((e) => e.fast === fast).map((e) => e.file);
      const passed = !paths.length || (await execute(paths, fast));
      return { paths, passed };
    }),
  );
  const passed = lanes.every((l) => l.passed);
  if (json) console.log(JSON.stringify({ passed, bunFast: lanes[0]?.paths, vitestFallback: lanes[1]?.paths }));
  if (!passed) process.exitCode = 1;
}
if (import.meta.main) await main(process.argv.slice(2));
