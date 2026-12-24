import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkDocContent,
  checkMutationFloors,
  evaluateCoverageManifest,
  MUTATION_COVERAGE_FLOORS,
  type MutationSummary,
  UNCOVERED_ANCHORED_ALLOWLIST,
} from "../../formal/mutation/manifest-allowlist.ts";
import { MUTATION_TARGETS, type Mutant } from "../../formal/mutation/mutants.ts";
import { type Outcome, report } from "../../formal/mutation/report.ts";
import {
  buildReverseTaxImportGraph,
  selectTargetsByOnlyFilters,
  selectTargetsForChangedFiles,
} from "../../formal/mutation/target-selection.ts";

const ROOT = process.cwd();

function sampleMutant(overrides: Partial<Mutant> = {}): Mutant {
  return {
    id: "m1",
    rel: "src/tax/core/tapers.ts",
    fn: "linearPhaseoutCents",
    line: 10,
    operator: "binary",
    before: ">",
    after: ">=",
    lineText: "if (x > 0) {",
    occurrence: 1,
    text: "",
    ...overrides,
  };
}

describe("mutation gate target selection", () => {
  it("accepts comma-separated and repeated --only filters and deduplicates matches", () => {
    const selected = selectTargetsByOnlyFilters(["tapers,schedule-a", "tapers", "obbb-deductions"], MUTATION_TARGETS);
    expect(selected.map((t) => t.rel)).toEqual(["src/tax/core/tapers.ts", "src/tax/schedule-a.ts", "src/tax/obbb-deductions.ts"]);
  });

  it("throws when any --only filter matches no mutation target", () => {
    expect(() => selectTargetsByOnlyFilters(["tapers,nonexistent-tax-module"], MUTATION_TARGETS)).toThrow(
      /--only "nonexistent-tax-module" matched no mutation targets/,
    );
  });

  it("maps changed files plus direct tax dependents to matching MUTATION_TARGETS", () => {
    const graph = buildReverseTaxImportGraph(ROOT);
    const directTapers = selectTargetsForChangedFiles(["src/tax/core/tapers.ts"], MUTATION_TARGETS, graph);
    const directRels = directTapers.targets.map((t) => t.rel);
    expect(directRels).toContain("src/tax/core/tapers.ts");
    expect(directRels).toContain("src/tax/core/form-8863.ts");

    const fromSaltHelper = selectTargetsForChangedFiles(["src/tax/core/salt-limit.ts"], MUTATION_TARGETS, graph);
    expect(fromSaltHelper.targets.map((t) => t.rel)).toContain("src/tax/core/salt-limit.ts");
    expect(fromSaltHelper.targets.map((t) => t.rel)).toContain("src/tax/schedule-a.ts");

    const unrelated = selectTargetsForChangedFiles(["docs/README.md"], MUTATION_TARGETS, graph);
    expect(unrelated.targets).toEqual([]);
  });
});

function firstTarget() {
  const target = MUTATION_TARGETS[0];
  if (!target) throw new Error("MUTATION_TARGETS must not be empty");
  return target;
}

describe("mutation gate strict semantic kill policy", () => {
  it("counts anchor-only matches as survived", () => {
    const target = firstTarget();
    const anchorOnlyOutcome: Outcome = {
      mutant: sampleMutant({ rel: target.rel }),
      killer: null,
      detail: "",
      anchor: "tapers.linearPhaseoutCents",
    };
    const survived = report([anchorOnlyOutcome], [], false, [target]);
    expect(survived).toBe(1);
  });

  it("returns zero survived only when every non-equivalent live mutant has a semantic killer", () => {
    const target = firstTarget();
    const killedOutcome: Outcome = {
      mutant: sampleMutant({ rel: target.rel }),
      killer: "z3-replay",
      detail: "mismatch tapers[0]",
      anchor: "tapers.linearPhaseoutCents",
    };
    expect(report([killedOutcome], [], false, [target])).toBe(0);
  });

  it("does not count declared equivalent mutants as survived", () => {
    const target = firstTarget();
    const equivOutcome: Outcome = { mutant: sampleMutant({ rel: target.rel }), killer: null, detail: "", anchor: null };
    expect(report([], [equivOutcome], false, [target])).toBe(0);
  });
});

describe("shrink-only anchored coverage manifest", () => {
  it("rejects newly anchored uncovered modules, redundant allowlist entries, stale allowlist entries, and missing metadata", () => {
    const anchored = [...MUTATION_TARGETS.map((t) => t.rel), ...UNCOVERED_ANCHORED_ALLOWLIST.map((e) => e.rel)];
    const clean = evaluateCoverageManifest(anchored, MUTATION_TARGETS, UNCOVERED_ANCHORED_ALLOWLIST);
    expect(clean.ok).toBe(true);
    expect(clean.missingFromManifest).toEqual([]);
    expect(clean.redundantAllowlist).toEqual([]);
    expect(clean.staleAllowlist).toEqual([]);
    expect(clean.invalidAllowlistMetadata).toEqual([]);
    for (const entry of UNCOVERED_ANCHORED_ALLOWLIST) {
      expect(entry.wave.trim().length).toBeGreaterThan(0);
      expect(entry.targetSlice.trim().length).toBeGreaterThan(0);
    }

    const withNewAnchored = evaluateCoverageManifest(
      [...anchored, "src/tax/new-anchored-form.ts"],
      MUTATION_TARGETS,
      UNCOVERED_ANCHORED_ALLOWLIST,
    );
    expect(withNewAnchored.ok).toBe(false);
    expect(withNewAnchored.missingFromManifest).toEqual(["src/tax/new-anchored-form.ts"]);

    const firstAllowlisted = UNCOVERED_ANCHORED_ALLOWLIST[0];
    const newAnchored = "src/tax/new-anchored-form.ts";
    if (!firstAllowlisted) throw new Error("allowlist must not be empty");
    const swapped = evaluateCoverageManifest(
      [...anchored.filter((rel) => rel !== firstAllowlisted.rel), newAnchored],
      [...MUTATION_TARGETS, { rel: firstAllowlisted.rel, functions: ["calculateNewAnchoredForm"], slice: [firstAllowlisted.targetSlice] }],
      [
        ...UNCOVERED_ANCHORED_ALLOWLIST.filter((entry) => entry.rel !== firstAllowlisted.rel),
        { rel: newAnchored, wave: firstAllowlisted.wave, targetSlice: firstAllowlisted.targetSlice },
      ],
    );
    expect(swapped.ok).toBe(false);
    expect(swapped.disallowedAllowlistAdditions).toEqual([newAnchored]);
    expect(swapped.missingFromManifest).toEqual([newAnchored]);

    const withRedundant = evaluateCoverageManifest(anchored, MUTATION_TARGETS, [
      ...UNCOVERED_ANCHORED_ALLOWLIST,
      { rel: "src/tax/schedule-a.ts", wave: "wave-2-core-federal", targetSlice: "worksheets.scheduleA" },
    ]);
    expect(withRedundant.ok).toBe(false);
    expect(withRedundant.redundantAllowlist).toEqual(["src/tax/schedule-a.ts"]);

    const withStale = evaluateCoverageManifest(anchored, MUTATION_TARGETS, [
      ...UNCOVERED_ANCHORED_ALLOWLIST,
      { rel: "src/tax/deleted-module.ts", wave: "wave-2-core-federal", targetSlice: "worksheets.scheduleA" },
    ]);
    expect(withStale.ok).toBe(false);
    expect(withStale.staleAllowlist).toEqual(["src/tax/deleted-module.ts"]);

    const withInvalidMetadata = evaluateCoverageManifest([...anchored, "src/tax/untagged-module.ts"], MUTATION_TARGETS, [
      ...UNCOVERED_ANCHORED_ALLOWLIST,
      { rel: "src/tax/untagged-module.ts", wave: "wave-2-core-federal", targetSlice: "   " },
    ]);
    expect(withInvalidMetadata.ok).toBe(false);
    expect(withInvalidMetadata.invalidAllowlistMetadata).toEqual(["src/tax/untagged-module.ts"]);
  });

  it("treats mutation floors as monotonic lower bounds and maxAllowlistedCount as a hard ceiling", () => {
    const doc = [
      "Current result: **2,723/2,723** killable live mutants across **61 modules** (253 equivalent, **0 anchor-only** kills; `60/130` anchored modules covered).",
      "Reference: https://example.invalid/forms/2025/2025-540nr-booklet.html",
    ].join("\n");
    const higherSummary: MutationSummary = {
      targetCount: MUTATION_COVERAGE_FLOORS.targetCount + 1,
      anchoredCount: 130,
      coveredAnchoredCount: MUTATION_COVERAGE_FLOORS.coveredAnchoredCount + 1,
      allowlistedCount: MUTATION_COVERAGE_FLOORS.maxAllowlistedCount - 1,
      generatedCount: 3000,
      typeOnlyCount: 7,
      liveCount: 2993,
      equivalentCount: 254,
      killableLiveCount: MUTATION_COVERAGE_FLOORS.killableLiveCount + 16,
    };
    expect(checkMutationFloors(higherSummary)).toEqual([]);
    expect(checkDocContent("formal/README.md", doc, higherSummary)).toEqual([]);

    const regressedSummary: MutationSummary = {
      ...higherSummary,
      targetCount: MUTATION_COVERAGE_FLOORS.targetCount - 1,
      coveredAnchoredCount: MUTATION_COVERAGE_FLOORS.coveredAnchoredCount - 1,
      allowlistedCount: MUTATION_COVERAGE_FLOORS.maxAllowlistedCount + 1,
      killableLiveCount: 1460,
    };
    expect(checkMutationFloors(regressedSummary)).toHaveLength(4);
    expect(checkMutationFloors({ ...higherSummary, allowlistedCount: MUTATION_COVERAGE_FLOORS.maxAllowlistedCount + 1 })).toEqual([
      `allowlistedCount = ${MUTATION_COVERAGE_FLOORS.maxAllowlistedCount + 1}, expected <= ${MUTATION_COVERAGE_FLOORS.maxAllowlistedCount}`,
    ]);
    expect(checkDocContent("formal/README.md", doc, regressedSummary)).toHaveLength(3);

    const missingPolicyDoc = "Current result: **2,723/2,723** killable mutants across **61 modules** (`60/130` anchored modules).";
    expect(checkDocContent("formal/README.md", missingPolicyDoc, higherSummary)).toEqual([
      "formal/README.md: missing 0 anchor-only kill policy statement",
    ]);
  });

  it("verifies live manifest and docs floors via coverage-manifest.ts CLI", () => {
    const venvPython = path.join(ROOT, "formal/.venv/bin/python");
    const python = existsSync(venvPython) ? venvPython : "python3";
    const out = execFileSync("bun", ["formal/mutation/coverage-manifest.ts", "--python", python], { cwd: ROOT, encoding: "utf8" });
    expect(out).toContain("RESULT ok");
    expect(out).toContain("docs: formal/README.md and formal/TAX_PROOFS.md satisfy mutation coverage floors");
  });
});
