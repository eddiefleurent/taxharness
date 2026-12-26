import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { isBiomeConfiguredPath } from "../../scripts/verify/pr-check-biome.js";
import { planPrCheck } from "../../scripts/verify/pr-check-plan.js";

const workspaces: string[] = [];

afterAll(() => {
  for (const root of workspaces) rmSync(root, { recursive: true, force: true });
});

function workspace(files: readonly string[]): string {
  const root = mkdtempSync(join(tmpdir(), "taxharness-biome-pattern-"));
  workspaces.push(root);
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "");
  }
  return root;
}

describe("biome configured path wildcard properties", () => {
  const cases: Array<{ includes: readonly string[]; file: string; expected: boolean }> = [
    { includes: ["src/**/*.ts"], file: "src/engine.ts", expected: true },
    { includes: ["src/**/*.ts"], file: "src/tax/core/engine.ts", expected: true },
    { includes: ["src/**/*.ts"], file: "src/engine.js", expected: false },
    { includes: ["src/**/*.ts"], file: "scripts/engine.ts", expected: false },
    { includes: ["src/**/*.ts"], file: "src/tax/readme.md", expected: false },
    { includes: ["src/*.ts"], file: "src/engine.ts", expected: true },
    { includes: ["src/*.ts"], file: "src/tax/engine.ts", expected: false },
    { includes: ["src/*/index.ts"], file: "src/tax/index.ts", expected: true },
    { includes: ["src/*/index.ts"], file: "src/tax/core/index.ts", expected: false },
    { includes: ["*.ts"], file: "vite.config.ts", expected: true },
    { includes: ["*.ts"], file: "scripts/tool.ts", expected: false },
    { includes: ["**/*.json"], file: "package.json", expected: true },
    { includes: ["**/*.json"], file: "config/biome.json", expected: true },
    { includes: ["**/*.json"], file: "config/biome.jsonc", expected: false },
    { includes: ["tests/**/properties-*.test.ts"], file: "tests/infra/properties-x.test.ts", expected: true },
    { includes: ["tests/**/properties-*.test.ts"], file: "tests/properties-x.test.ts", expected: true },
    { includes: ["tests/**/properties-*.test.ts"], file: "tests/tax/x.test.ts", expected: false },
    { includes: ["src/**/*.ts", "!**/*.md"], file: "README.md", expected: false },
    { includes: ["src/**/*.ts", "!**/*.md"], file: "docs/notes.md", expected: false },
    { includes: ["src/**/*.ts", "!src/tax/**"], file: "src/core/tapers.ts", expected: true },
    { includes: ["src/**/*.ts", "!src/tax/**"], file: "src/tax/engine.ts", expected: false },
    { includes: ["./src/**/*.ts"], file: "src/tax/engine.ts", expected: true },
    { includes: ["scripts/pr-check-?iome.ts"], file: "scripts/pr-check-biome.ts", expected: true },
    { includes: ["scripts/pr-check-?iome.ts"], file: "scripts/pr-check-xxiome.ts", expected: false },
    { includes: ["vite.config.ts", "vitest.config.ts"], file: "vite.config.ts", expected: true },
    { includes: ["vite.config.ts", "vitest.config.ts"], file: "viteXconfig.ts", expected: false },
  ];

  it("matches wildcard, negation, and literal includes independently for each case", () => {
    for (const { includes, file, expected } of cases) {
      expect(isBiomeConfiguredPath(file, "/nonexistent-root", includes), `${includes.join(",")} :: ${file}`).toBe(expected);
    }
  });

  it("lints every Z3 replay script in the repository", () => {
    const scripts = readdirSync("formal/z3", { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".js"));
    expect(scripts.length).toBeGreaterThan(50);
    const files = scripts.map((file) => join("formal/z3", file));
    expect(files.filter((file) => !isBiomeConfiguredPath(file, process.cwd()))).toEqual([]);
    expect(files.filter((file) => !isBiomeConfiguredPath(file, "/nonexistent-root"))).toEqual([]);
  });

  it("uses configured includes when selecting changed files for pr-check", () => {
    const files = ["src/tax/engine.ts", "src/tax/readme.md", "src/tax/nested/tool.ts", "scripts/keep.ts", "scripts/skip.js"];
    const root = workspace(files);
    writeFileSync(join(root, "biome.json"), JSON.stringify({ files: { includes: ["./src/**/*.ts", "scripts/keep.ts", "!**/*.md"] } }));
    const plan = planPrCheck({ base: "origin/main", changed: files, root });
    const biome = plan.steps.find((step) => step.name === "biome");
    expect(biome?.skipped).toBe(false);
    expect(biome?.commands).toEqual([
      {
        command: "bunx",
        args: [
          "biome",
          "check",
          "--error-on-warnings",
          "--no-errors-on-unmatched",
          "scripts/keep.ts",
          "src/tax/engine.ts",
          "src/tax/nested/tool.ts",
        ],
      },
    ]);
  });
});
