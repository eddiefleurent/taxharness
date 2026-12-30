import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  ALLOWLIST_CEILING_RELS,
  checkDocContent,
  checkMutationFloors,
  evaluateCoverageManifest,
  MUTATION_COVERAGE_FLOORS,
  type MutationSummary,
  UNCOVERED_ANCHORED_ALLOWLIST,
} from "../../formal/mutation/manifest-allowlist.ts";
import { MUTATION_TARGETS, type Mutant } from "../../formal/mutation/mutants.ts";
import { replayOracle, slicePayload } from "../../formal/mutation/oracles.ts";
import { type Outcome, report } from "../../formal/mutation/report.ts";
import {
  buildReverseTaxImportGraph,
  selectTargetsByOnlyFilters,
  selectTargetsForChangedFiles,
} from "../../formal/mutation/target-selection.ts";
import {
  evaluateZ3TargetManifest,
  listFormalZ3Files,
  loadAnchoredFileVerification,
  loadZ3PythonImports,
  loadZ3TaskModules,
  type Z3TargetManifestEvaluation,
} from "../../formal/mutation/z3-manifest-check.ts";
import { Z3_TARGET_MANIFEST, type Z3TargetManifestEntry } from "../../formal/mutation/z3-target-manifest.ts";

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
    at: 0,
    text: "",
    ...overrides,
  };
}

describe("mutation gate target selection", () => {
  it("accepts comma-separated and repeated --only filters and deduplicates matches", () => {
    const selected = selectTargetsByOnlyFilters(["tapers,schedule-a", "tapers", "obbb-deductions"], MUTATION_TARGETS);
    expect(selected.map((t) => t.rel)).toEqual([
      "src/tax/core/tapers.ts",
      "src/tax/schedule-a.ts",
      "src/tax/form-2210-schedule-ai.ts",
      "src/tax/obbb-deductions.ts",
    ]);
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

    const w2Evidence = selectTargetsForChangedFiles(["src/tax/core/w2-box12-evidence.ts"], MUTATION_TARGETS, graph);
    expect(w2Evidence.targets.map((t) => t.rel)).toContain("src/tax/core/elective-deferrals.ts");
    expect(w2Evidence.targets.map((t) => t.rel)).toContain("src/tax/special-adjustments.ts");

    const form8615 = selectTargetsForChangedFiles(["src/tax/form-8615.ts"], MUTATION_TARGETS, graph);
    expect(form8615.targets.map((t) => t.rel)).toEqual(["src/pipeline/dedupe.ts", "src/tax/core-engine.ts", "src/tax/form-8615.ts"]);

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
    expect(viaPipeline.targets.map((t) => t.rel).sort()).toEqual([
      "src/ai/native-pdf/native-pdf-crossfoot.ts",
      "src/pipeline/crossfoot.ts",
      "src/tax/core/tapers.ts",
    ]);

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
    expect(sharedZ3Helper.reason).toBe("full suite (formal harness changed)");

    const scopedZ3Proof = selectTargetsForChangedFiles(["formal/z3/federal_worksheet_gaps.py"], MUTATION_TARGETS, graph);
    expect(scopedZ3Proof.reason).toBe("diff-scoped targets");
    expect(scopedZ3Proof.targets.length).toBeGreaterThan(0);
    expect(scopedZ3Proof.targets.length).toBeLessThan(MUTATION_TARGETS.length);
    expect(scopedZ3Proof.targets.map((t) => t.rel)).toContain("src/tax/form-6251.ts");
    expect(scopedZ3Proof.targets.map((t) => t.rel)).toContain("src/tax/form-1116-vintages.ts");

    const shardSpecEdit = selectTargetsForChangedFiles(["scripts/verify/shard-spec.ts"], MUTATION_TARGETS, graph);
    expect(shardSpecEdit.reason).toBe("full suite (formal harness changed)");
    expect(shardSpecEdit.targets).toHaveLength(MUTATION_TARGETS.length);
  });

  it("maps collision-prone, multi-module, shared, unmapped, and stale formal/z3 files fail-closed via explicit manifest", () => {
    const graph = buildReverseTaxImportGraph(ROOT);
    const venvPython = path.join(ROOT, "formal/.venv/bin/python");
    const python = existsSync(venvPython) ? venvPython : "python3";
    const pythonImports = loadZ3PythonImports(python, ROOT);

    const continuity = selectTargetsForChangedFiles(["formal/z3/continuity.py"], MUTATION_TARGETS, graph);
    expect(continuity.reason).toBe("diff-scoped targets");
    expect(continuity.targets.map((t) => t.rel).sort()).toEqual([
      "src/tax/carryover-credits.ts",
      "src/tax/form-8396.ts",
      "src/tax/individual-credits.ts",
    ]);

    const businessLossQbi = selectTargetsForChangedFiles(["formal/z3/bun_sync_business_loss_qbi_credit.js"], MUTATION_TARGETS, graph);
    const businessLossRels = businessLossQbi.targets.map((t) => t.rel);
    expect(businessLossQbi.reason).toBe("diff-scoped targets");
    expect(businessLossRels).toContain("src/tax/qbi-shared-deductions.ts");
    expect(businessLossRels).toContain("src/tax/form-461.ts");
    expect(businessLossRels).toContain("src/tax/schedule-8812-worksheet-b.ts");
    expect(businessLossRels).not.toContain("src/tax/form-8995a.ts");

    const stateOnly = selectTargetsForChangedFiles(["formal/z3/state_cliffs.py"], MUTATION_TARGETS, graph);
    expect(stateOnly.reason).toBe("diff-scoped targets");
    expect(stateOnly.targets).toEqual([]);

    const reconcilerTargets = selectTargetsForChangedFiles(["formal/z3/reconciler_tasks.py"], MUTATION_TARGETS, graph).targets.map(
      (t) => t.rel,
    );
    const reconcilerDeps = pythonImports["formal/z3/reconciler_tasks.py"] ?? [];
    expect(reconcilerDeps.length).toBeGreaterThanOrEqual(7);
    for (const dep of reconcilerDeps) {
      const selected = selectTargetsForChangedFiles([dep], MUTATION_TARGETS, graph);
      const selectedRels = new Set(selected.targets.map((t) => t.rel));
      for (const target of reconcilerTargets) {
        expect(selectedRels.has(target), `${dep} -> ${target}`).toBe(true);
      }
    }

    for (const sharedFile of [
      "formal/z3/export_worksheet_params.js",
      "formal/z3/worksheet_params.py",
      "formal/z3/anchor_mutants.py",
      "formal/z3/bun_sync.py",
      "formal/z3/bun_sync_composed.js",
      "formal/z3/bun_sync_payload.py",
      "formal/z3/common.py",
      "formal/z3/form_2210.py",
      "formal/z3/mutation_hsa_amt_passive_cases.py",
      "formal/z3/state_anchor_definitions.py",
      "formal/z3/state_casualty_loss.py",
      "formal/z3/state_brackets.py",
      "formal/z3/brand_new_unmapped_proof.py",
    ]) {
      const escalated = selectTargetsForChangedFiles([sharedFile], MUTATION_TARGETS, graph);
      expect(escalated.reason).toBe("full suite (formal harness changed)");
      expect(escalated.targets).toHaveLength(MUTATION_TARGETS.length);
    }

    const staleTargetEscalated = selectTargetsForChangedFiles(["formal/z3/tapers.py"], MUTATION_TARGETS, graph, {
      "formal/z3/tapers.py": ["src/tax/renamed-module.ts"],
    });
    expect(staleTargetEscalated.reason).toBe("full suite (formal harness changed)");
    expect(staleTargetEscalated.targets).toHaveLength(MUTATION_TARGETS.length);
  });

  it("validates Z3_TARGET_MANIFEST completeness and rejects invalid, stale, unmapped, and omitted runner or task entries", () => {
    const venvPython = path.join(ROOT, "formal/.venv/bin/python");
    const python = existsSync(venvPython) ? venvPython : "python3";
    const anchoredFileVerification = loadAnchoredFileVerification(python, ROOT);
    const taskModules = loadZ3TaskModules(python, ROOT);
    const pythonImports = loadZ3PythonImports(python, ROOT);
    const diskFiles = listFormalZ3Files(ROOT);

    expect(Object.keys(Z3_TARGET_MANIFEST).sort()).toEqual(diskFiles);

    const liveEval: Z3TargetManifestEvaluation = evaluateZ3TargetManifest({
      repoRoot: ROOT,
      manifest: Z3_TARGET_MANIFEST,
      targets: MUTATION_TARGETS,
      diskFiles,
      anchoredFileVerification,
      taskModules,
      pythonImports,
    });
    expect(liveEval.ok).toBe(true);
    expect(liveEval.invalidKeys).toEqual([]);
    expect(liveEval.missingFiles).toEqual([]);
    expect(liveEval.unmappedFiles).toEqual([]);
    expect(liveEval.emptyEntries).toEqual([]);
    expect(liveEval.unknownTargets).toEqual([]);
    expect(liveEval.duplicateTargets).toEqual([]);
    expect(liveEval.omittedRunnerTargets).toEqual([]);
    expect(liveEval.omittedTaskTargets).toEqual([]);
    expect(liveEval.omittedPythonImportTargets).toEqual([]);

    const missingFileEval = evaluateZ3TargetManifest({
      repoRoot: ROOT,
      manifest: { "formal/z3/nonexistent_proof.py": ["src/tax/core/tapers.ts"] },
      targets: MUTATION_TARGETS,
      diskFiles: ["formal/z3/nonexistent_proof.py"],
      anchoredFileVerification,
      taskModules,
    });
    expect(missingFileEval.ok).toBe(false);
    expect(missingFileEval.missingFiles).toEqual(["formal/z3/nonexistent_proof.py"]);

    const unmappedEval = evaluateZ3TargetManifest({
      repoRoot: ROOT,
      manifest: { "formal/z3/tapers.py": ["src/tax/core/tapers.ts"] },
      targets: MUTATION_TARGETS,
      diskFiles: ["formal/z3/tapers.py", "formal/z3/state_muni_interest.py"],
      anchoredFileVerification,
      taskModules,
    });
    expect(unmappedEval.ok).toBe(false);
    expect(unmappedEval.unmappedFiles).toEqual(["formal/z3/state_muni_interest.py"]);

    const invalidKeyEval = evaluateZ3TargetManifest({
      repoRoot: ROOT,
      manifest: { "formal/z3/../mutation/mutants.ts": ["src/tax/core/tapers.ts"] },
      targets: MUTATION_TARGETS,
      diskFiles: ["formal/z3/../mutation/mutants.ts"],
      anchoredFileVerification,
      taskModules,
    });
    expect(invalidKeyEval.ok).toBe(false);
    expect(invalidKeyEval.invalidKeys).toEqual(["formal/z3/../mutation/mutants.ts"]);

    const unknownTargetEval = evaluateZ3TargetManifest({
      repoRoot: ROOT,
      manifest: { "formal/z3/tapers.py": ["src/tax/does-not-exist.ts"] },
      targets: MUTATION_TARGETS,
      diskFiles: ["formal/z3/tapers.py"],
      anchoredFileVerification,
      taskModules,
    });
    expect(unknownTargetEval.ok).toBe(false);
    expect(unknownTargetEval.unknownTargets).toEqual([{ file: "formal/z3/tapers.py", target: "src/tax/does-not-exist.ts" }]);

    const omittedJsTargetManifest: Record<string, Z3TargetManifestEntry> = {
      "formal/z3/bun_sync_business_loss_qbi_credit.js": ["src/tax/qbi-shared-deductions.ts"],
      "formal/z3/bun_sync_worksheets.js": ["src/tax/form-8396.ts", "src/tax/schedule-r.ts"],
    };
    const omittedJsEval = evaluateZ3TargetManifest({
      repoRoot: ROOT,
      manifest: omittedJsTargetManifest,
      targets: MUTATION_TARGETS,
      diskFiles: Object.keys(omittedJsTargetManifest),
      anchoredFileVerification,
      taskModules,
    });
    expect(omittedJsEval.ok).toBe(false);
    expect(omittedJsEval.omittedRunnerTargets).toContainEqual({
      runner: "formal/z3/bun_sync_business_loss_qbi_credit.js",
      target: "src/tax/form-461.ts",
    });
    expect(omittedJsEval.omittedRunnerTargets).toContainEqual({
      runner: "formal/z3/bun_sync_business_loss_qbi_credit.js",
      target: "src/tax/schedule-8812-worksheet-b.ts",
    });
    expect(omittedJsEval.omittedRunnerTargets).toContainEqual({
      runner: "formal/z3/bun_sync_worksheets.js",
      target: "src/tax/form-1116-vintages.ts",
    });
    expect(omittedJsEval.omittedRunnerTargets).toContainEqual({
      runner: "formal/z3/bun_sync_business_loss_qbi_credit.js",
      target: "src/tax/core/params-years-builders.ts",
    });

    const pyClosureManifest: Record<string, Z3TargetManifestEntry> = {
      "formal/z3/witness_cases.py": "full-suite",
      "formal/z3/form_2210.py": ["src/tax/form-2210.ts"],
      "formal/z3/federal_worksheet_gaps.py": ["src/tax/form-6251.ts", "src/tax/form-8582.ts"],
      "formal/z3/federal_worksheet_models.py": ["src/tax/form-6251.ts"],
    };
    const pyClosureEval = evaluateZ3TargetManifest({
      repoRoot: ROOT,
      manifest: pyClosureManifest,
      targets: MUTATION_TARGETS,
      diskFiles: Object.keys(pyClosureManifest),
      pythonImports: {
        "formal/z3/witness_cases.py": ["formal/z3/form_2210.py"],
        "formal/z3/federal_worksheet_gaps.py": ["formal/z3/federal_worksheet_models.py"],
      },
    });
    expect(pyClosureEval.ok).toBe(false);
    expect(pyClosureEval.omittedPythonImportTargets).toEqual([
      {
        importer: "formal/z3/federal_worksheet_gaps.py",
        imported: "formal/z3/federal_worksheet_models.py",
        target: "src/tax/form-8582.ts",
      },
      { importer: "formal/z3/witness_cases.py", imported: "formal/z3/form_2210.py", target: "full-suite" },
    ]);

    const omittedStateEval = evaluateZ3TargetManifest({
      repoRoot: ROOT,
      manifest: {
        ...Z3_TARGET_MANIFEST,
        "formal/z3/bun_sync_state_muni_interest.js": ["src/tax/core/line-math.ts", "src/tax/core/money.ts"],
        "formal/z3/state_muni_interest.py": "none",
      },
      targets: MUTATION_TARGETS,
      diskFiles,
      anchoredFileVerification,
      taskModules,
    });
    expect(omittedStateEval.ok).toBe(false);
    expect(omittedStateEval.omittedRunnerTargets).toContainEqual({
      runner: "formal/z3/bun_sync_state_muni_interest.js",
      target: "src/tax/states/muni-interest.ts",
    });
    expect(omittedStateEval.omittedTaskTargets).toContainEqual({
      task: "state_muni_interest",
      file: "formal/z3/state_muni_interest.py",
      target: "src/tax/states/muni-interest.ts",
    });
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

  it("fails closed when replay slicing selects a nonexistent payload key or empty slice", () => {
    const payload = { qdcg: [{ mode: "cents" }], extraForms: { form8582Depreciation: [{ id: 1 }] } };
    expect(slicePayload(payload, ["extraForms.form8582Depreciation"])).toEqual({
      qdcg: [],
      extraForms: { form8582Depreciation: [{ id: 1 }] },
    });
    expect(() => slicePayload(payload, ["extraForms.form4562ScheduleE"])).toThrow(/missing payload key extraForms\.form4562ScheduleE/);
    expect(() => slicePayload(payload, ["nonexistentTopLevel"])).toThrow(/missing payload key nonexistentTopLevel/);
    expect(() => slicePayload(payload, ["missingGroup.leaf"])).toThrow(/missing payload group missingGroup/);
    expect(() => replayOracle("z3-replay", { payload, certified: { form8582Depreciation: [{}] }, gapCases: [] }, [])).toThrow(
      /slice must not be empty/,
    );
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
    expect(UNCOVERED_ANCHORED_ALLOWLIST).toEqual([]);
    expect(ALLOWLIST_CEILING_RELS.size).toBe(0);
    expect(MUTATION_COVERAGE_FLOORS.maxAllowlistedCount).toBe(0);
    expect(clean.allowlistedCount).toBe(0);
    const former = "src/tax/core-engine.ts";
    const regression = evaluateCoverageManifest(
      anchored,
      MUTATION_TARGETS.filter((t) => t.rel !== former),
      [former, former],
    );
    expect(regression.duplicateAllowlist).toEqual([former]);
    expect(regression.disallowedAllowlistAdditions).toEqual([former]);
    expect(regression.missingFromManifest).toEqual([former]);
    expect(regression.ok).toBe(false);

    const withNewAnchored = evaluateCoverageManifest(
      [...anchored, "src/tax/new-anchored-form.ts"],
      MUTATION_TARGETS,
      UNCOVERED_ANCHORED_ALLOWLIST,
    );
    expect(withNewAnchored.ok).toBe(false);
    expect(withNewAnchored.missingFromManifest).toEqual(["src/tax/new-anchored-form.ts"]);

    const withRedundant = evaluateCoverageManifest(anchored, MUTATION_TARGETS, [
      ...UNCOVERED_ANCHORED_ALLOWLIST,
      { rel: "src/tax/schedule-a.ts", domain: "core-federal", targetSlice: "worksheets.scheduleA" },
    ]);
    expect(withRedundant.ok).toBe(false);
    expect(withRedundant.redundantAllowlist).toEqual(["src/tax/schedule-a.ts"]);

    const withStale = evaluateCoverageManifest(anchored, MUTATION_TARGETS, [
      ...UNCOVERED_ANCHORED_ALLOWLIST,
      { rel: "src/tax/deleted-module.ts", domain: "core-federal", targetSlice: "worksheets.scheduleA" },
    ]);
    expect(withStale.ok).toBe(false);
    expect(withStale.staleAllowlist).toEqual(["src/tax/deleted-module.ts"]);

    const withInvalidMetadata = evaluateCoverageManifest([...anchored, "src/tax/untagged-module.ts"], MUTATION_TARGETS, [
      ...UNCOVERED_ANCHORED_ALLOWLIST,
      { rel: "src/tax/untagged-module.ts", domain: "core-federal", targetSlice: "   " },
    ]);
    expect(withInvalidMetadata.ok).toBe(false);
    expect(withInvalidMetadata.invalidAllowlistMetadata).toEqual(["src/tax/untagged-module.ts"]);
  });

  it("treats mutation floors as monotonic lower bounds and maxAllowlistedCount as a hard ceiling", () => {
    const floorKillable = MUTATION_COVERAGE_FLOORS.killableLiveCount;
    const floorZ3 = MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills;
    const floorAst = floorKillable - floorZ3;
    const floorKillableStr = floorKillable.toLocaleString("en-US");
    const floorZ3Str = floorZ3.toLocaleString("en-US");
    const floorAstStr = floorAst.toLocaleString("en-US");
    const floorTargets = MUTATION_COVERAGE_FLOORS.targetCount;
    const floorCovered = MUTATION_COVERAGE_FLOORS.coveredAnchoredCount;
    const doc = [
      `Current result: **${floorKillableStr}/${floorKillableStr}** killable live mutants (**${floorZ3Str}** by certified Z3 replay, **${floorAstStr}** by isolated \`ast-check\` probes) across **${floorTargets} modules** (578 equivalent, **0 anchor-only** kills; \`${floorCovered}/${floorCovered}\` anchored modules covered).`,
      "Reference: https://example.invalid/forms/2025/2025-540nr-booklet.html",
    ].join("\n");
    const higherSummary: MutationSummary = {
      targetCount: floorTargets + 1,
      anchoredCount: floorCovered + 1,
      coveredAnchoredCount: floorCovered + 1,
      allowlistedCount: MUTATION_COVERAGE_FLOORS.maxAllowlistedCount,
      generatedCount: floorKillable + 300,
      typeOnlyCount: 7,
      liveCount: floorKillable + 293,
      equivalentCount: 277,
      killableLiveCount: floorKillable + 16,
      z3CertifiedKills: floorZ3 + 16,
      astCheckKills: floorAst,
    };
    expect(checkMutationFloors(higherSummary)).toEqual([]);
    expect(checkDocContent("formal/README.md", doc, higherSummary)).toEqual([]);

    const regressedSummary: MutationSummary = {
      ...higherSummary,
      targetCount: floorTargets - 1,
      coveredAnchoredCount: floorCovered - 1,
      allowlistedCount: MUTATION_COVERAGE_FLOORS.maxAllowlistedCount + 1,
      killableLiveCount: floorKillable - 20,
      z3CertifiedKills: undefined,
      astCheckKills: undefined,
    };
    expect(checkMutationFloors(regressedSummary)).toHaveLength(4);
    expect(checkMutationFloors({ ...higherSummary, allowlistedCount: MUTATION_COVERAGE_FLOORS.maxAllowlistedCount + 1 })).toEqual([
      `allowlistedCount = ${MUTATION_COVERAGE_FLOORS.maxAllowlistedCount + 1}, expected <= ${MUTATION_COVERAGE_FLOORS.maxAllowlistedCount}`,
    ]);
    expect(checkDocContent("formal/README.md", doc, regressedSummary)).toHaveLength(3);

    const missingPolicyDoc = `Current result: **${floorKillableStr}/${floorKillableStr}** killable mutants (**${floorZ3Str}** by certified Z3 replay, **${floorAstStr}** by isolated \`ast-check\` probes) across **${floorTargets} modules** (\`${floorCovered}/${floorCovered}\` anchored modules).`;
    expect(checkDocContent("formal/README.md", missingPolicyDoc, higherSummary)).toEqual([
      "formal/README.md: missing 0 anchor-only kill policy statement",
    ]);

    const combinedOnlyDoc = `Current result: **${floorKillableStr}/${floorKillableStr}** killable live mutants across **${floorTargets} modules** (578 equivalent, **0 anchor-only** kills; \`${floorCovered}/${floorCovered}\` anchored modules covered).`;
    expect(checkDocContent("formal/README.md", combinedOnlyDoc, higherSummary)).toEqual([
      "formal/README.md: missing separate Z3-certified kill count (combined-only claims are rejected)",
      "formal/README.md: missing separate ast-check probe kill count (combined-only claims are rejected)",
    ]);

    const mismatchedZ3Str = (floorZ3 - 100).toLocaleString("en-US");
    const mismatchedSplitDoc = `Current result: **${floorKillableStr}/${floorKillableStr}** killable live mutants (**${mismatchedZ3Str}** by certified Z3 replay, **${floorAstStr}** by isolated \`ast-check\` probes) across **${floorTargets} modules** (**0 anchor-only** kills; \`${floorCovered}/${floorCovered}\` anchored modules covered).`;
    expect(checkDocContent("formal/README.md", mismatchedSplitDoc, higherSummary)).toEqual([
      `formal/README.md: documented Z3-certified (${mismatchedZ3Str}) + ast-check (${floorAstStr}) counts do not equal documented killable total (${floorKillableStr})`,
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
