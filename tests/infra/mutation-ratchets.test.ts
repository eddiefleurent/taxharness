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
  MUTATION_COVERAGE_FLOORS,
  type MutationSummary,
} from "../../formal/mutation/manifest-allowlist.ts";
import { MUTATION_TARGETS, type Mutant } from "../../formal/mutation/mutants.ts";
import { evaluateReport, type Outcome, reportMutationRun } from "../../formal/mutation/report.ts";
import { mutantsForShard } from "../../formal/mutation/shard.ts";
import {
  allShippedHealthGivingParams,
  allShippedIndividualBreaksParams,
  allShippedTaxParams,
  checkYearTableCoincidences,
} from "../../formal/mutation/year-coincidence-guards.ts";
import { parseShardSpec } from "../../scripts/verify/shard-spec.ts";

function sampleMutant(overrides: Partial<Mutant> = {}): Mutant {
  return {
    id: "m1",
    rel: "src/tax/form-8801.ts",
    fn: "applyForm8801Credit",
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

describe("probe ceilings, Z3-replay ratchets, and equivalence tiers", () => {
  it("fails per-module ast-check ceiling checks when a target exceeds, omits, or misconfigures its ceiling", () => {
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

    const sidecarOutcomes: Outcome[] = [
      { mutant: sampleMutant({ id: "s-1", rel: target.rel, line: 20 }), killer: "federal-worksheets", detail: "mismatch", anchor: null },
      { mutant: sampleMutant({ id: "s-2", rel: target.rel, line: 21 }), killer: "deduction-elections", detail: "mismatch", anchor: null },
    ];
    const sidecarEval = evaluateReport(sidecarOutcomes, [], [target], { [target.rel]: 0 });
    expect(sidecarEval.survivors).toBe(0);
    expect(sidecarEval.z3Certified).toBe(2);
    expect(sidecarEval.astCheckKills).toBe(0);
    expect(sidecarEval.ceilingViolations).toEqual([]);

    const missing = evaluateReport(probeOutcomes, [], [target], {});
    expect(missing.ceilingViolations).toEqual([
      "src/tax/form-8801.ts: missing ast-check kill ceiling in AST_CHECK_KILL_CEILINGS (observed 3 ast-check kill(s))",
    ]);

    const negative = evaluateReport(probeOutcomes, [], [target], { [target.rel]: -1 });
    expect(negative.ceilingViolations).toEqual(["src/tax/form-8801.ts: invalid ast-check ceiling -1 (must be a non-negative integer)"]);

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

  it("keeps every module intact in a single shard so sharded runs still catch per-module ast-check ceiling regressions", () => {
    const form8801 = MUTATION_TARGETS.find((t) => t.rel === "src/tax/form-8801.ts");
    const tapers = MUTATION_TARGETS.find((t) => t.rel === "src/tax/core/tapers.ts");
    if (!form8801 || !tapers) throw new Error("expected form-8801.ts and tapers.ts in MUTATION_TARGETS");
    const allMutants: Mutant[] = [
      ...Array.from({ length: 6 }, (_, idx) => sampleMutant({ id: `f8801-${idx}`, rel: form8801.rel, line: 10 + idx })),
      ...Array.from({ length: 12 }, (_, idx) => sampleMutant({ id: `tapers-${idx}`, rel: tapers.rel, line: 20 + idx })),
    ];
    const violationsAcrossShards: string[] = [];
    for (let i = 1; i <= 4; i += 1) {
      const shardMutants = mutantsForShard(
        allMutants,
        parseShardSpec(`${i}/4`),
        (m) => `${m.rel}|${m.id}`,
        () => false,
        (m) => m.rel,
      );
      const shardOutcomes: Outcome[] = shardMutants.map((mutant) => ({
        mutant,
        killer: mutant.rel === form8801.rel ? "ast-check" : "z3-replay",
        detail: "killed",
        anchor: null,
      }));
      const evalResult = evaluateReport(shardOutcomes, [], [form8801, tapers], { [form8801.rel]: 4, [tapers.rel]: 0 });
      violationsAcrossShards.push(...evalResult.ceilingViolations);
    }
    expect(violationsAcrossShards).toEqual(["src/tax/form-8801.ts: ast-check kills 6 exceeded shrink-only ceiling 4"]);
  });

  it("enforces global Z3-certified kill floor, maxAstCheckKills ceiling, and complete target ceiling manifest", () => {
    expect(checkGlobalKillRatchets(MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills, MUTATION_COVERAGE_FLOORS.maxAstCheckKills)).toEqual([]);
    expect(
      checkGlobalKillRatchets(MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills - 1, MUTATION_COVERAGE_FLOORS.maxAstCheckKills + 1),
    ).toEqual([
      `astCheckKills = ${MUTATION_COVERAGE_FLOORS.maxAstCheckKills + 1}, expected <= ${MUTATION_COVERAGE_FLOORS.maxAstCheckKills}`,
      `z3CertifiedKills = ${MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills - 1}, expected >= ${MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills}`,
    ]);
    expect(checkAstCheckCeilingManifest()).toEqual([]);

    const inflated = { ...AST_CHECK_KILL_CEILINGS, "src/tax/form-8801.ts": (AST_CHECK_KILL_CEILINGS["src/tax/form-8801.ts"] ?? 0) + 1 };
    const sumCurrent = Object.values(AST_CHECK_KILL_CEILINGS).reduce((acc, value) => acc + value, 0);
    expect(checkAstCheckCeilingManifest(MUTATION_TARGETS, inflated, sumCurrent)).toEqual([
      `sum(AST_CHECK_KILL_CEILINGS) = ${sumCurrent + 1}, expected <= maxAstCheckKills (${sumCurrent})`,
    ]);

    const withStale = { ...AST_CHECK_KILL_CEILINGS, "src/tax/stale-target.ts": 0 };
    expect(checkAstCheckCeilingManifest(MUTATION_TARGETS, withStale)).toEqual([
      "src/tax/stale-target.ts: stale entry in AST_CHECK_KILL_CEILINGS (not in MUTATION_TARGETS)",
    ]);

    const { "src/tax/form-8801.ts": _omitted, ...missingOne } = AST_CHECK_KILL_CEILINGS;
    expect(checkAstCheckCeilingManifest(MUTATION_TARGETS, missingOne)).toEqual([
      "src/tax/form-8801.ts: missing from AST_CHECK_KILL_CEILINGS",
    ]);
  });

  it("enforces doc ratchet bounds against minZ3CertifiedKills and maxAstCheckKills", () => {
    const floorKillable = MUTATION_COVERAGE_FLOORS.killableLiveCount;
    const summary: MutationSummary = {
      targetCount: MUTATION_COVERAGE_FLOORS.targetCount,
      anchoredCount: MUTATION_COVERAGE_FLOORS.coveredAnchoredCount,
      coveredAnchoredCount: MUTATION_COVERAGE_FLOORS.coveredAnchoredCount,
      allowlistedCount: MUTATION_COVERAGE_FLOORS.maxAllowlistedCount,
      generatedCount: floorKillable + 578,
      typeOnlyCount: 0,
      liveCount: floorKillable + 578,
      equivalentCount: 578,
      killableLiveCount: floorKillable,
    };
    const badZ3 = MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills - 5;
    const badAst = floorKillable - badZ3;
    const doc = `Current result: **${floorKillable.toLocaleString("en-US")}/${floorKillable.toLocaleString("en-US")}** killable live mutants (**${badZ3.toLocaleString("en-US")}** by certified Z3 replay, **${badAst.toLocaleString("en-US")}** by isolated \`ast-check\` probes) across **${MUTATION_COVERAGE_FLOORS.targetCount} modules** (**0 anchor-only** kills; \`${MUTATION_COVERAGE_FLOORS.coveredAnchoredCount}/${summary.anchoredCount}\` anchored modules covered).`;
    const errors = checkDocContent("formal/README.md", doc, summary, {
      minZ3CertifiedKills: MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills,
      maxAstCheckKills: MUTATION_COVERAGE_FLOORS.maxAstCheckKills,
    });
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain("regressed below minZ3CertifiedKills");
    expect(errors[1]).toContain("exceeded maxAstCheckKills");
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

  it("detects broken year-table-coincidence assumptions across shipped federal and individual-breaks parameters", () => {
    const shipped = allShippedTaxParams();
    const breaks = allShippedIndividualBreaksParams();
    expect(checkYearTableCoincidences(shipped, EQUIVALENT_MUTANT_ENTRIES, undefined, breaks)).toEqual([]);

    const brokenRmd = shipped.map((p, idx) =>
      idx === 0 ? { ...p, federal: { ...p.federal, form5329: { ...p.federal.form5329, rmdReducedRateNum: 2n } } } : p,
    );
    const rmdErrors = checkYearTableCoincidences(brokenRmd, EQUIVALENT_MUTANT_ENTRIES, undefined, breaks);
    expect(rmdErrors).toHaveLength(1);
    expect(rmdErrors[0]).toContain("rmdReducedRateNum");
    expect(rmdErrors[0]).toContain("src/tax/form-5329-part9.ts|evaluateOwnerPartNine");

    const brokenForm461 = shipped.map((p, idx) =>
      idx === 0 ? { ...p, federal: { ...p.federal, excessBusinessLossThresholdCents: 30_500_002 } } : p,
    );
    const f461Errors = checkYearTableCoincidences(brokenForm461, EQUIVALENT_MUTANT_ENTRIES, undefined, breaks);
    expect(f461Errors).toHaveLength(2);
    expect(f461Errors[0]).toContain("src/tax/form-461.ts|calculateForm461");

    const brokenLtcg = shipped.map((p, idx) =>
      idx === 0 ? { ...p, federal: { ...p.federal, ltcgBrackets: [{ upToCents: Number.POSITIVE_INFINITY, rate: 0.2 }] } } : p,
    );
    const ltcgErrors = checkYearTableCoincidences(brokenLtcg, EQUIVALENT_MUTANT_ENTRIES, undefined, breaks);
    expect(ltcgErrors).toHaveLength(4);
    expect(ltcgErrors[0]).toContain("src/tax/foreign-tax-credit.ts|applyForm1116QdcgAdjustment");

    const brokenQss = shipped.map((p) =>
      p.taxYear === 2025 && p.isQualifyingSurvivingSpouse
        ? {
            ...p,
            federal: {
              ...p.federal,
              ltcgBrackets: p.federal.ltcgBrackets.map((b, i) => (i === 0 ? { ...b, upToCents: b.upToCents + 100 } : b)),
            },
          }
        : p,
    );
    const qssErrors = checkYearTableCoincidences(brokenQss, EQUIVALENT_MUTANT_ENTRIES, undefined, breaks);
    expect(qssErrors).toHaveLength(2);
    expect(qssErrors[0]).toContain("QSS ltcgBrackets differ from MFJ");

    const brokenBreaks = {
      ...breaks,
      2026: {
        ...breaks[2026],
        seRetirement: { ...breaks[2026].seRetirement, mandatoryRothCatchUpFicaThresholdCents: 1 },
        form4562: {
          ...breaks[2026].form4562,
          section179: { ...breaks[2026].form4562.section179, mfs: { ...breaks[2026].form4562.section179.mfs, allocationSharePercent: 99 } },
          bonusDepreciation: { ...breaks[2026].form4562.bonusDepreciation, defaultRatePercent: 1 },
        },
      },
    };
    const breaksErrors = checkYearTableCoincidences(shipped, EQUIVALENT_MUTANT_ENTRIES, undefined, brokenBreaks);
    expect(breaksErrors).toHaveLength(3);
    expect(breaksErrors.some((e) => e.includes("mandatoryRothCatchUpFicaThresholdCents"))).toBe(true);
    expect(breaksErrors.some((e) => e.includes("allocationSharePercent === 99"))).toBe(true);
    expect(breaksErrors.some((e) => e.includes("bonusDepreciation uses 1% rate"))).toBe(true);

    const healthGiving = allShippedHealthGivingParams();
    const brokenHealthGiving = { ...healthGiving, 2026: { ...healthGiving[2026], qcdSplitInterestCapCents: 1 } };
    const healthErrors = checkYearTableCoincidences(shipped, EQUIVALENT_MUTANT_ENTRIES, undefined, breaks, brokenHealthGiving);
    expect(healthErrors).toHaveLength(1);
    expect(healthErrors[0]).toContain("qcdSplitInterestCapCents === 1");

    const form5695Failures = (year: 2024 | 2026, override: Partial<(typeof breaks)[2026]["form5695"]>) => {
      const changed = { ...breaks, [year]: { ...breaks[year], form5695: { ...breaks[year].form5695, ...override } } };
      return checkYearTableCoincidences(shipped, EQUIVALENT_MUTANT_ENTRIES, undefined, changed).map((e) => /form5695 [^)]*/.exec(e)?.[0]);
    };
    expect(form5695Failures(2024, { partIRatePercent: 50 })).toEqual(["form5695 uses a 50 percent rate"]);
    expect(form5695Failures(2024, { partIIRatePercent: 1 })).toEqual(["form5695 uses a 1 percent rate"]);
    expect(form5695Failures(2024, { partIIActive: false })).toEqual(Array(2).fill("form5695 Part II is inactive before 2026"));
    expect(form5695Failures(2026, { partICarryforwardAllowed: false })).toEqual(["form5695 denies the Part I carryforward"]);

    const brokenIraLimit = { ...breaks, 2026: { ...breaks[2026], ira: { ...breaks[2026].ira, contributionLimitCents: 3_500_000 } } };
    const iraErrors = checkYearTableCoincidences(shipped, EQUIVALENT_MUTANT_ENTRIES, undefined, brokenIraLimit);
    expect(iraErrors).toHaveLength(1);
    expect(iraErrors[0]).toContain("ira.contributionLimitCents");

    const unguarded: Record<string, EquivalenceEntry> = {
      ...EQUIVALENT_MUTANT_ENTRIES,
      "src/tax/fake.ts|unguarded|x === 0|0->1#1": { category: "year-table-coincidence", reason: "missing guard" },
    };
    expect(checkYearTableCoincidences(shipped, unguarded, undefined, breaks)).toEqual([
      "MISSING GUARD for year-table-coincidence equivalence: src/tax/fake.ts|unguarded|x === 0|0->1#1",
    ]);
  });
});
