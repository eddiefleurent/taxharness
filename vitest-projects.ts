import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

export const TEST_TIMEOUT_MS = 30_000;
export const ISOLATED_TEST_GLOBS = ["tests/isolated/**/*.test.{ts,tsx}"];
export const SHARED_TEST_GLOBS = ["tests/**/*.test.{ts,tsx}"];
export const SHARED_TEST_EXCLUDES = ["tests/isolated/**"];

export function isIsolatedTest(testFile: string): boolean {
  const normalized = testFile.replace(/\\/g, "/").replace(/^\.\//, "");
  return normalized.startsWith("tests/isolated/");
}

export function allTestFiles(root = process.cwd()): string[] {
  const testsDir = path.join(path.resolve(root), "tests");
  if (!existsSync(testsDir)) return [];
  const files: string[] = [];
  const walk = (dir: string, relPrefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        walk(path.join(dir, entry.name), `${relPrefix}/${entry.name}`);
      } else if (entry.isFile() && /\.test\.tsx?$/.test(entry.name)) {
        files.push(`${relPrefix}/${entry.name}`);
      }
    }
  };
  walk(testsDir, "tests");
  return files.sort();
}

export function partitionTestFiles(root = process.cwd()): { isolated: string[]; shared: string[] } {
  const isolated: string[] = [];
  const shared: string[] = [];
  for (const file of allTestFiles(root)) {
    (isIsolatedTest(file) ? isolated : shared).push(file);
  }
  return { isolated, shared };
}
