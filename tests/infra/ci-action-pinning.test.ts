import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const WORKFLOWS_DIR = ".github/workflows";
const ACTIONS_DIR = ".github/actions";
const WORKFLOW_FILE = /\.ya?ml$/;
const ACTION_FILE = /^action\.ya?ml$/;
const BLOCK_SCALAR_HEADER = /^([ \t]*)(?:-\s+)?[^#\n]+:\s*[>|][0-9+-]*\s*(?:#.*)?$/;
const USES_LINE = /^[ \t]*(?:-\s+)?uses:\s*(.+?)\s*$/;
const LOCAL_OR_DOCKER_REF = /^(?:['"])?(?:\.\/|docker:\/\/)/;
const PINNED_ACTION_REF = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*@[0-9a-f]{40}\s+#\s*v\S+$/;

interface UsesReference {
  line: number;
  value: string;
}

function indentWidth(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === " ") width += 1;
    else if (ch === "\t") width += 2;
    else break;
  }
  return width;
}

function extractUsesReferences(yaml: string): UsesReference[] {
  const refs: UsesReference[] = [];
  const lines = yaml.split(/\r\n|\r|\n/);
  let blockIndent: number | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (blockIndent !== null) {
      if (trimmed.length === 0 || indentWidth(line) > blockIndent) continue;
      blockIndent = null;
    }

    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;

    const usesMatch = USES_LINE.exec(line);
    if (usesMatch) {
      refs.push({ line: i + 1, value: usesMatch[1]! });
      continue;
    }

    const blockMatch = BLOCK_SCALAR_HEADER.exec(line);
    if (blockMatch) {
      blockIndent = indentWidth(blockMatch[1]!);
    }
  }

  return refs;
}

function findUnpinnedUses(file: string, yaml: string): string[] {
  const violations: string[] = [];
  for (const ref of extractUsesReferences(yaml)) {
    if (LOCAL_OR_DOCKER_REF.test(ref.value)) continue;
    if (!PINNED_ACTION_REF.test(ref.value)) {
      violations.push(`${file}:${ref.line}: uses: ${ref.value}`);
    }
  }
  return violations;
}

function listWorkflowFiles(): string[] {
  return readdirSync(join(ROOT, WORKFLOWS_DIR))
    .filter((name) => WORKFLOW_FILE.test(name))
    .sort()
    .map((name) => join(WORKFLOWS_DIR, name));
}

function listCompositeActionFiles(dir: string = ACTIONS_DIR): string[] {
  const absolute = join(ROOT, dir);
  if (!existsSync(absolute)) {
    throw new Error(`${dir} is missing; composite action uses: pins would go unscanned`);
  }
  const files: string[] = [];
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listCompositeActionFiles(path));
    else if (ACTION_FILE.test(entry.name)) files.push(path);
  }
  return files.sort();
}

function listPinnedActionFiles(): string[] {
  return [...listWorkflowFiles(), ...listCompositeActionFiles()].sort();
}

describe("CI workflow invariants: external GitHub Actions are pinned to commit SHAs", () => {
  it("pins every external uses: step across workflows and composite actions to a 40-char lowercase SHA with a version comment", () => {
    const files = listPinnedActionFiles();
    expect(files.length).toBeGreaterThan(0);

    let externalUsesCount = 0;
    const violations: string[] = [];

    for (const file of files) {
      const content = readFileSync(join(ROOT, file), "utf8");
      for (const ref of extractUsesReferences(content)) {
        if (!LOCAL_OR_DOCKER_REF.test(ref.value)) externalUsesCount += 1;
      }
      violations.push(...findUnpinnedUses(file, content));
    }

    expect(externalUsesCount).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it("scans composite action.yml files, not only .github/workflows/*.yml", () => {
    const actionFiles = listCompositeActionFiles();
    expect(actionFiles).toContain(".github/actions/setup-bun/action.yml");

    const externalRefs = actionFiles.flatMap((file) =>
      extractUsesReferences(readFileSync(join(ROOT, file), "utf8")).filter((ref) => !LOCAL_OR_DOCKER_REF.test(ref.value)),
    );
    expect(externalRefs.length).toBeGreaterThan(0);
  });

  it("rejects mutable tags, uppercase or short SHAs, and missing version comments while allowing local and docker references", () => {
    const sample = [
      "jobs:",
      "  test:",
      "    steps:",
      "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
      "      - uses: ./local/action",
      "      - uses: docker://alpine:3.20",
      "      # - uses: actions/checkout@v7",
      "      - name: Script mentioning uses",
      "        run: |",
      "          echo 'uses: actions/checkout@v7'",
      "      - uses: actions/checkout@v7",
      "      - uses: actions/cache@55CC8345863C7CC4C66A329AEC7E433D2D1C52A9 # v6.1.0",
      "      - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
      "      - uses: oven-sh/setup-bun@0c5077e51419 # v2.2.0",
    ].join("\n");

    expect(findUnpinnedUses("sample.yml", sample)).toEqual([
      "sample.yml:11: uses: actions/checkout@v7",
      "sample.yml:12: uses: actions/cache@55CC8345863C7CC4C66A329AEC7E433D2D1C52A9 # v6.1.0",
      "sample.yml:13: uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
      "sample.yml:14: uses: oven-sh/setup-bun@0c5077e51419 # v2.2.0",
    ]);
  });
});
