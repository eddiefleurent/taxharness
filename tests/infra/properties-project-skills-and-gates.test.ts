import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { missingPaths } from "../../scripts/verify/check-active-docs.js";

const REPO_ROOT = process.cwd();
const REQUIRED_PROJECT_SKILLS = ["design-principles", "project-goals", "empirical-research"] as const;
const MAX_AGENTS_BYTES = 2_500;
const MAX_SKILL_BYTES = 6_000;
const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function trackedRepoFiles(root: string): ReadonlySet<string> {
  const output = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" });
  return new Set(output.split("\0").filter((file) => file.length > 0 && existsSync(join(root, file))));
}

function parseFrontmatter(markdown: string): Record<string, unknown> | null {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const parsed: unknown = parse(match[1] ?? "");
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
}

function auditProjectGovernance(root: string, knownRepoFiles: ReadonlySet<string>): string[] {
  const violations: string[] = [];

  const agentsPath = join(root, "AGENTS.md");
  if (!existsSync(agentsPath)) {
    violations.push("AGENTS.md: missing");
  } else {
    const agents = readFileSync(agentsPath, "utf8");
    const agentsBytes = Buffer.byteLength(agents, "utf8");
    if (agentsBytes > MAX_AGENTS_BYTES) {
      violations.push(`AGENTS.md: ${agentsBytes} bytes exceeds ${MAX_AGENTS_BYTES}-byte ceiling`);
    }
    for (const skill of REQUIRED_PROJECT_SKILLS) {
      if (!agents.includes(skill)) violations.push(`AGENTS.md: missing reference to project skill ${skill}`);
    }
    const requiredRules: readonly { label: string; pattern: RegExp }[] = [
      { label: "separate feature and perf PRs", pattern: /feature\b[^\n]*\bperf(?:ormance)?\b[^\n]*\bseparate/i },
      { label: "minimal failing repro for bugs", pattern: /repro\b[^\n]*\bbug/i },
      { label: "fresh blind reviewer without builder explanation", pattern: /fresh reviewer[^\n]*diff/i },
      { label: "merge queue requirement", pattern: /merge queue/i },
    ];
    for (const rule of requiredRules) {
      if (!rule.pattern.test(agents)) violations.push(`AGENTS.md: missing rule for ${rule.label}`);
    }
  }

  for (const skill of REQUIRED_PROJECT_SKILLS) {
    const rel = `.agents/skills/${skill}/SKILL.md`;
    const full = join(root, rel);
    if (!existsSync(full)) {
      violations.push(`${rel}: missing`);
      continue;
    }
    const content = readFileSync(full, "utf8");
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > MAX_SKILL_BYTES) {
      violations.push(`${rel}: ${bytes} bytes exceeds ${MAX_SKILL_BYTES}-byte ceiling`);
    }
    const fm = parseFrontmatter(content);
    if (!fm) {
      violations.push(`${rel}: missing YAML frontmatter`);
    } else {
      if (fm.name !== skill) violations.push(`${rel}: frontmatter name ${String(fm.name)} !== ${skill}`);
      if (typeof fm.description !== "string" || fm.description.trim().length === 0) {
        violations.push(`${rel}: missing non-empty frontmatter description`);
      }
    }
    for (const issue of missingPaths(rel, content, knownRepoFiles)) {
      violations.push(issue);
    }
    if (skill === "project-goals" && !content.includes("MISSING TARGET")) {
      violations.push(`${rel}: must explicitly flag unmeasured goals with MISSING TARGET`);
    }
    if (skill === "empirical-research" && (!content.includes("design-principles") || !content.includes("project-goals"))) {
      violations.push(`${rel}: must require reading both design-principles and project-goals`);
    }
  }

  const ciPath = join(root, ".github/workflows/ci.yml");
  if (!existsSync(ciPath)) {
    violations.push(".github/workflows/ci.yml: missing");
  } else {
    const ci = parse(readFileSync(ciPath, "utf8")) as { on?: Record<string, unknown>; jobs?: Record<string, { if?: string }> };
    if (!ci.on || !Object.hasOwn(ci.on, "merge_group")) {
      violations.push(".github/workflows/ci.yml: missing on.merge_group trigger for merge queue verification");
    }
    if (ci.jobs?.["pr-check"]?.if !== "github.event_name == 'pull_request' && !cancelled()") {
      violations.push(".github/workflows/ci.yml: pr-check must stay scoped to pull_request so merge_group runs the full suite");
    }
    if (ci.jobs?.build?.if !== "github.event_name != 'pull_request' && needs.last-passed.outputs.skip != 'true'") {
      violations.push(".github/workflows/ci.yml: build job must run on non-pull_request events including merge_group");
    }
  }

  return violations;
}

function makeDisposableGovernanceCopy(): string {
  const copy = mkdtempSync(join(tmpdir(), "taxharness-governance-"));
  tempDirs.push(copy);
  const files = ["AGENTS.md", ".github/workflows/ci.yml", ...REQUIRED_PROJECT_SKILLS.map((skill) => `.agents/skills/${skill}/SKILL.md`)];
  for (const rel of files) {
    const dest = join(copy, rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(REPO_ROOT, rel), dest);
  }
  return copy;
}

describe("project skills, AGENTS.md, and merge-queue CI governance", () => {
  const tracked = trackedRepoFiles(REPO_ROOT);

  it("passes every project-skill, instruction, and merge-queue CI invariant on the active root", () => {
    const targetRoot = process.env.TAXHARNESS_GOVERNANCE_ROOT ?? REPO_ROOT;
    expect(auditProjectGovernance(targetRoot, tracked)).toEqual([]);
  });

  it("fails on deliberate mistakes in disposable copies without modifying the repository", () => {
    const cases: readonly { label: string; mutate: (dir: string) => void; expectedFragment: string }[] = [
      {
        label: "broken frontmatter name in project skill",
        mutate: (dir) => {
          const p = join(dir, ".agents/skills/design-principles/SKILL.md");
          writeFileSync(p, readFileSync(p, "utf8").replace("name: design-principles", "name: wrong-skill-name"));
        },
        expectedFragment: "frontmatter name wrong-skill-name !== design-principles",
      },
      {
        label: "stale repo path cited in project skill",
        mutate: (dir) => {
          const p = join(dir, ".agents/skills/project-goals/SKILL.md");
          writeFileSync(p, `${readFileSync(p, "utf8")}\nSee src/tax/does-not-exist-anywhere.ts.\n`);
        },
        expectedFragment: "missing src/tax/does-not-exist-anywhere.ts",
      },
      {
        label: "AGENTS.md drops blind-review rule",
        mutate: (dir) => {
          const p = join(dir, "AGENTS.md");
          writeFileSync(p, readFileSync(p, "utf8").replace(/give a fresh reviewer[^.]*\./i, "review PRs normally."));
        },
        expectedFragment: "missing rule for fresh blind reviewer",
      },
      {
        label: "ci.yml drops merge_group trigger",
        mutate: (dir) => {
          const p = join(dir, ".github/workflows/ci.yml");
          writeFileSync(p, readFileSync(p, "utf8").replace(/^\s*merge_group:\s*$/m, ""));
        },
        expectedFragment: "missing on.merge_group trigger",
      },
    ];

    for (const testCase of cases) {
      const disposable = makeDisposableGovernanceCopy();
      expect(auditProjectGovernance(disposable, tracked), `${testCase.label}: baseline copy should pass`).toEqual([]);
      testCase.mutate(disposable);
      const violations = auditProjectGovernance(disposable, tracked);
      expect(
        violations.some((msg) => msg.includes(testCase.expectedFragment)),
        `${testCase.label}: expected violation matching "${testCase.expectedFragment}", got ${JSON.stringify(violations)}`,
      ).toBe(true);
    }
  });
});
