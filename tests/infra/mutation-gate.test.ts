import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  checkEquivalenceCategoryCeilings,
  EQUIVALENCE_CATEGORY_CEILINGS,
  EQUIVALENT_MUTANT_ENTRIES,
  type EquivalenceEntry,
} from "../../formal/mutation/equivalent-mutants.ts";
import {
  AST_CHECK_KILL_CEILINGS,
  checkAstCheckCeilingManifest,
  checkDocContent,
  checkGlobalKillRatchets,
  checkMutationFloors,
  evaluateCoverageManifest,
  MUTATION_COVERAGE_FLOORS,
  type MutationSummary,
  UNCOVERED_ANCHORED_ALLOWLIST,
} from "../../formal/mutation/manifest-allowlist.ts";
import { MUTATION_TARGETS, type Mutant } from "../../formal/mutation/mutants.ts";
import { evaluateReport, type Outcome, report, reportMutationRun } from "../../formal/mutation/report.ts";
import {
  buildReverseTaxImportGraph,
  selectTargetsByOnlyFilters,
  selectTargetsForChangedFiles,
} from "../../formal/mutation/target-selection.ts";
import { allShippedTaxParams, checkYearTableCoincidences } from "../../formal/mutation/year-coincidence-guards.ts";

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

  it("walks multi-hop transitive reverse imports across src/tax/ with cycle protection", () => {
    const graph = buildReverseTaxImportGraph(ROOT);
    const multiHop = selectTargetsForChangedFiles(["src/tax/form-1116-warnings.ts"], MUTATION_TARGETS, graph);
    expect(multiHop.targets.length).toBeGreaterThan(0);

    const form8615 = selectTargetsForChangedFiles(["src/tax/form-8615.ts"], MUTATION_TARGETS, graph);
    expect(form8615.targets.length).toBeGreaterThan(0);

    const syntheticGraph = new Map<string, Set<string>>([
      ["src/tax/core/deep-leaf.ts", new Set(["src/tax/core/mid-a.ts"])],
      ["src/tax/core/mid-a.ts", new Set(["src/tax/core/mid-b.ts", "src/tax/core/deep-leaf.ts"])],
      ["src/tax/core/mid-b.ts", new Set(["src/tax/core/mid-b.ts", "src/tax/schedule-a.ts"])],
    ]);
    const cyclic = selectTargetsForChangedFiles(["src/tax/core/deep-leaf.ts"], MUTATION_TARGETS, syntheticGraph);
    expect(cyclic.targets.map((t) => t.rel)).toEqual(["src/tax/schedule-a.ts"]);
  });

  it("indexes src/pipeline/ and src/ai/native-pdf/ imports while excluding src/redaction/", () => {
    const graph = buildReverseTaxImportGraph(ROOT);
    expect([...graph.keys()].some((k) => k.startsWith("src/pipeline/"))).toBe(true);
    expect([...graph.keys()].some((k) => k.startsWith("src/ai/native-pdf/"))).toBe(true);
    expect([...graph.keys()].some((k) => k.startsWith("src/redaction/"))).toBe(false);
    for (const dependents of graph.values()) {
      expect([...dependents].some((d) => d.startsWith("src/redaction/"))).toBe(false);
    }

    const syntheticGraph = new Map<string, Set<string>>([
      ["src/pipeline/crossfoot.ts", new Set(["src/ai/native-pdf/native-pdf-crossfoot.ts"])],
      ["src/ai/native-pdf/native-pdf-crossfoot.ts", new Set(["src/tax/core/tapers.ts"])],
      ["src/redaction/tax-ids.ts", new Set(["src/tax/core/tapers.ts"])],
    ]);
    const viaPipeline = selectTargetsForChangedFiles(["src/pipeline/crossfoot.ts"], MUTATION_TARGETS, syntheticGraph);
    expect(viaPipeline.targets.map((t) => t.rel)).toEqual(["src/tax/core/tapers.ts"]);

    const viaRedaction = selectTargetsForChangedFiles(["src/redaction/tax-ids.ts"], MUTATION_TARGETS, syntheticGraph);
    expect(viaRedaction.targets).toEqual([]);
  });

  it("escalates to all MUTATION_TARGETS on formal/mutation/ or unmatched formal/z3/ helper edits", () => {
    const graph = buildReverseTaxImportGraph(ROOT);
    const harnessEdit = selectTargetsForChangedFiles(["formal/mutation/oracles.ts"], MUTATION_TARGETS, graph);
    expect(harnessEdit.targets).toHaveLength(MUTATION_TARGETS.length);
    expect(harnessEdit.targets.map((t) => t.rel)).toEqual(MUTATION_TARGETS.map((t) => t.rel));

    const combinedEdit = selectTargetsForChangedFiles(
      ["formal/mutation/equivalent-mutants.ts", "src/tax/core/salt-limit.ts"],
      MUTATION_TARGETS,
      graph,
    );
    expect(combinedEdit.targets).toHaveLength(MUTATION_TARGETS.length);

    const sharedZ3Helper = selectTargetsForChangedFiles(["formal/z3/anchor_mutants.py"], MUTATION_TARGETS, graph);
    expect(sharedZ3Helper.targets).toHaveLength(MUTATION_TARGETS.length);

    const scopedZ3Proof = selectTargetsForChangedFiles(["formal/z3/salt_limit.py"], MUTATION_TARGETS, graph);
    expect(scopedZ3Proof.targets.length).toBeGreaterThan(0);
    expect(scopedZ3Proof.targets.length).toBeLessThan(MUTATION_TARGETS.length);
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

  it("reports isolated AST contract probe kills separately from certified Z3 replay", () => {
    const target = firstTarget();
    const probeOutcome: Outcome = {
      mutant: sampleMutant({ rel: target.rel }),
      killer: "ast-check",
      detail: "probe failed RangeError",
      anchor: null,
    };
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...values: unknown[]) => {
      lines.push(values.map(String).join(" "));
    });
    try {
      expect(report([probeOutcome], [], true, [target])).toBe(0);
    } finally {
      spy.mockRestore();
    }
    const output = lines.join("\n");
    expect(output).toContain("killed[ast-check]");
    expect(output).toContain("0 by certified Z3 replay, 1 by isolated AST contract probes");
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
      [...MUTATION_TARGETS, { rel: firstAllowlisted.rel, slice: [firstAllowlisted.targetSlice] }],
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
      `Current result: **2,840/2,840** killable live mutants (**2,800** by certified Z3 replay, **40** by isolated \`ast-check\` probes) across **${MUTATION_COVERAGE_FLOORS.targetCount} modules** (257 equivalent, **0 anchor-only** kills; \`${MUTATION_COVERAGE_FLOORS.coveredAnchoredCount}/135\` anchored modules covered).`,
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
      killableLiveCount: 2820,
    };
    expect(checkMutationFloors(regressedSummary)).toHaveLength(4);
    expect(checkMutationFloors({ ...higherSummary, allowlistedCount: MUTATION_COVERAGE_FLOORS.maxAllowlistedCount + 1 })).toEqual([
      `allowlistedCount = ${MUTATION_COVERAGE_FLOORS.maxAllowlistedCount + 1}, expected <= ${MUTATION_COVERAGE_FLOORS.maxAllowlistedCount}`,
    ]);
    expect(checkDocContent("formal/README.md", doc, regressedSummary)).toHaveLength(3);

    const missingPolicyDoc =
      "Current result: **2,840/2,840** killable mutants (**2,800** by certified Z3 replay, **40** by isolated `ast-check` probes) across **64 modules** (`64/134` anchored modules).";
    expect(checkDocContent("formal/README.md", missingPolicyDoc, higherSummary)).toEqual([
      "formal/README.md: missing 0 anchor-only kill policy statement",
    ]);

    const combinedOnlyDoc =
      "Current result: **2,840/2,840** killable live mutants across **64 modules** (257 equivalent, **0 anchor-only** kills; `64/134` anchored modules covered).";
    expect(checkDocContent("formal/README.md", combinedOnlyDoc, higherSummary)).toEqual([
      "formal/README.md: missing separate Z3-certified kill count (combined-only claims are rejected)",
      "formal/README.md: missing separate ast-check probe kill count (combined-only claims are rejected)",
    ]);

    const mismatchedSplitDoc =
      "Current result: **2,840/2,840** killable live mutants (**2,700** by certified Z3 replay, **40** by isolated `ast-check` probes) across **64 modules** (**0 anchor-only** kills; `64/134` anchored modules covered).";
    expect(checkDocContent("formal/README.md", mismatchedSplitDoc, higherSummary)).toEqual([
      "formal/README.md: documented Z3-certified (2,700) + ast-check (40) counts do not equal documented killable total (2,840)",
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

describe("probe ceilings, Z3-replay ratchets, and equivalence tiers", () => {
  it("fails per-module ast-check ceiling checks when a target exceeds its ceiling", () => {
    const target = MUTATION_TARGETS.find((t) => t.rel === "src/tax/form-8801.ts");
    if (!target) throw new Error("expected src/tax/form-8801.ts in MUTATION_TARGETS");
    const probeOutcomes: Outcome[] = [1, 2, 3].map((idx) => ({
      mutant: sampleMutant({ id: `m-${idx}`, rel: target.rel, line: 10 + idx }),
      killer: "ast-check",
      detail: "probe failed",
      anchor: null,
    }));
    const within = evaluateReport(probeOutcomes, [], [target], { [target.rel]: 3 });
    expect(within.survivors).toBe(0);
    expect(within.astCheckKills).toBe(3);
    expect(within.ceilingViolations).toEqual([]);

    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...values: unknown[]) => {
      lines.push(values.map(String).join(" "));
    });
    try {
      const exceeded = reportMutationRun(probeOutcomes, [], false, [target], { [target.rel]: 2 });
      expect(exceeded.survivors).toBe(0);
      expect(exceeded.ceilingViolations).toEqual(["src/tax/form-8801.ts: ast-check kills 3 exceeded shrink-only ceiling 2"]);
    } finally {
      spy.mockRestore();
    }
    const output = lines.join("\n");
    expect(output).toContain("CEILING VIOLATION: src/tax/form-8801.ts: ast-check kills 3 exceeded shrink-only ceiling 2");
    expect(output).toContain("killed[ast-check] src/tax/form-8801.ts:11");
  });

  it("enforces global Z3-certified kill floor and maxAstCheckKills ceiling regressions", () => {
    expect(checkGlobalKillRatchets(MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills, MUTATION_COVERAGE_FLOORS.maxAstCheckKills)).toEqual([]);
    expect(
      checkGlobalKillRatchets(MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills - 1, MUTATION_COVERAGE_FLOORS.maxAstCheckKills + 1),
    ).toEqual([
      `astCheckKills = ${MUTATION_COVERAGE_FLOORS.maxAstCheckKills + 1}, expected <= ${MUTATION_COVERAGE_FLOORS.maxAstCheckKills}`,
      `z3CertifiedKills = ${MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills - 1}, expected >= ${MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills}`,
    ]);
    expect(checkAstCheckCeilingManifest()).toEqual([]);
    const inflated = { ...AST_CHECK_KILL_CEILINGS, "src/tax/form-8801.ts": (AST_CHECK_KILL_CEILINGS["src/tax/form-8801.ts"] ?? 0) + 1 };
    expect(checkAstCheckCeilingManifest(MUTATION_TARGETS, inflated, MUTATION_COVERAGE_FLOORS.maxAstCheckKills)).toEqual([
      `sum(AST_CHECK_KILL_CEILINGS) = ${MUTATION_COVERAGE_FLOORS.maxAstCheckKills + 1}, expected <= maxAstCheckKills (${MUTATION_COVERAGE_FLOORS.maxAstCheckKills})`,
    ]);
  });

  it("enforces shrink-only ceilings for js-sort-quirk and year-table-coincidence equivalences", () => {
    expect(checkEquivalenceCategoryCeilings(EQUIVALENT_MUTANT_ENTRIES)).toEqual([]);
    const extraSort: Record<string, EquivalenceEntry> = {
      ...EQUIVALENT_MUTANT_ENTRIES,
      "src/tax/fake.ts|sortFn|a - b|-->+#1": { category: "js-sort-quirk", reason: "synthetic sort quirk" },
    };
    expect(checkEquivalenceCategoryCeilings(extraSort)).toEqual([
      `js-sort-quirk equivalences = ${EQUIVALENCE_CATEGORY_CEILINGS["js-sort-quirk"] + 1}, expected <= ${EQUIVALENCE_CATEGORY_CEILINGS["js-sort-quirk"]}`,
    ]);
    const extraYear: Record<string, EquivalenceEntry> = {
      ...EQUIVALENT_MUTANT_ENTRIES,
      "src/tax/fake.ts|yearFn|x === 0|0->1#1": { category: "year-table-coincidence", reason: "synthetic year coincidence" },
    };
    expect(checkEquivalenceCategoryCeilings(extraYear)).toEqual([
      `year-table-coincidence equivalences = ${EQUIVALENCE_CATEGORY_CEILINGS["year-table-coincidence"] + 1}, expected <= ${EQUIVALENCE_CATEGORY_CEILINGS["year-table-coincidence"]}`,
    ]);
  });

  it("detects broken year-table-coincidence assumptions against shipped tax parameters", () => {
    const shipped = allShippedTaxParams();
    expect(checkYearTableCoincidences(shipped)).toEqual([]);

    const brokenRmd = shipped.map((p, idx) =>
      idx === 0 ? { ...p, federal: { ...p.federal, form5329: { ...p.federal.form5329, rmdReducedRateNum: 2n } } } : p,
    );
    const rmdErrors = checkYearTableCoincidences(brokenRmd);
    expect(rmdErrors).toHaveLength(1);
    expect(rmdErrors[0]).toContain("rmdReducedRateNum");
    expect(rmdErrors[0]).toContain("src/tax/form-5329-part9.ts|evaluateOwnerPartNine");

    const brokenForm461 = shipped.map((p, idx) =>
      idx === 0 ? { ...p, federal: { ...p.federal, excessBusinessLossThresholdCents: 30_500_002 } } : p,
    );
    const f461Errors = checkYearTableCoincidences(brokenForm461);
    expect(f461Errors).toHaveLength(2);
    expect(f461Errors[0]).toContain("src/tax/form-461.ts|calculateForm461");

    const unguarded: Record<string, EquivalenceEntry> = {
      ...EQUIVALENT_MUTANT_ENTRIES,
      "src/tax/fake.ts|unguarded|x === 0|0->1#1": { category: "year-table-coincidence", reason: "missing guard" },
    };
    expect(checkYearTableCoincidences(shipped, unguarded)).toEqual([
      "MISSING GUARD for year-table-coincidence equivalence: src/tax/fake.ts|unguarded|x === 0|0->1#1",
    ]);
  });
});
