import { describe, expect, it } from "vitest";
import {
  auditParameterDrift,
  auditSeriesDrift,
  auditStateParameterDrift,
  effectivePolicyKind,
  extractFederalNumericParams,
  FEDERAL_PARAM_POLICIES,
  type ParamIndexingPolicy,
  resolveFederalParamPolicy,
  type StateParamAuditSpec,
} from "../../src/tax/core/param-indexing.js";
import { FEDERAL_YEAR_TABLES, taxParamsFor } from "../../src/tax/core/params.js";
import { type FilingStatus, TAX_YEARS, type TaxYear } from "../../src/tax/core/schemas.js";
import { FILING_STATUSES } from "../../src/tax/core/schemas-forms.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { STATE_TAX_STATUTES } from "../../src/tax/state-citations.js";
import { NC_PARAMS } from "../../src/tax/states/jurisdictions/nc.js";
import { OR_PARAMS } from "../../src/tax/states/jurisdictions/or.js";
import { MN_BRACKET_EDGES, MN_DEPENDENT_EXEMPTION_CENTS, MN_STANDARD_DEDUCTION_CENTS } from "../../src/tax/states/mn-tables.js";
import { CALCULATED_STATES } from "../../src/tax/states/registry.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";
import { runProperty } from "../helpers/property-harness.js";

function stateWageReturn(state: FilingStateCode, taxYear: TaxYear, filingStatus: FilingStatus, wagesCents: number) {
  return calculateReturn({
    taxYear,
    filingStatus,
    state,
    roundingMode: "cents",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Employer",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        state,
        box17StateWithheldCents: 0,
      },
    ],
  });
}

function collectReturnTaxParamPaths(value: unknown, prefix: string, out: string[]): void {
  if (typeof value === "number") {
    out.push(prefix);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      collectReturnTaxParamPaths(value[i], `${prefix}.${i}`, out);
    }
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const next = prefix.length > 0 ? `${prefix}.${key}` : key;
      collectReturnTaxParamPaths((value as Record<string, unknown>)[key], next, out);
    }
  }
}

const STATUS_SCOPED_FIELDS = new Set([
  "standardDeductionCents",
  "ordinaryBrackets",
  "ltcgBrackets",
  "qbiThresholdCents",
  "qbiPhaseInRangeCents",
  "amt",
  "capitalLossDeductionLimitCents",
  "niitThresholdCents",
  "additionalMedicareThresholdCents",
  "directForeignTaxCreditCapCents",
  "dependentCreditsPhaseoutThresholdCents",
  "form2210HighIncomeAgiThresholdCents",
  "mortgageDebtLimitCents",
  "mortgageGrandfatheredDebtLimitCents",
  "passiveRentalAllowance",
  "scheduleR",
  "homeSaleExclusionMaxCents",
  "homeSaleExclusionSingleCapCents",
  "homeSaleExclusionJointCapCents",
  "form8396HighRateCapCents",
]);

function toCanonicalYearPath(status: FilingStatus, flatPath: string): string {
  const [head, ...rest] = flatPath.split(".");
  if (head === undefined) return flatPath;
  if (STATUS_SCOPED_FIELDS.has(head)) {
    return `byStatus.${status}.${flatPath}`;
  }
  if (
    (head === "agedAdditionalStandardDeductionCents" || head === "salt" || head === "form2441" || head === "obbbDeductions") &&
    rest[0] !== undefined
  ) {
    return flatPath;
  }
  return flatPath;
}

describe("Federal & State Parameter Indexing vs Statutory-Frozen Drift Audit", () => {
  it("covers 100% of numeric parameters in FederalYearTable and taxParamsFor across 2022-2026", () => {
    const audit = auditParameterDrift(TAX_YEARS);
    expect(audit.unclassifiedPaths).toEqual([]);
    expect(audit.violations).toEqual([]);
    expect(audit.ok).toBe(true);
    expect(audit.coveredPaths.length).toBeGreaterThanOrEqual(523);
    expect(audit.checkedTransitions).toBe(4);
    for (const prefix of [
      "individualBreaks.",
      "healthGiving.",
      "businessInvestor.",
      "eic.",
      "form8962.",
      "form8615.",
      "scheduleH.ssMedicareThresholdCents",
      "form2210.quarterlyRateBps.",
    ]) {
      expect(
        audit.coveredPaths.some((p) => p.startsWith(prefix)),
        prefix,
      ).toBe(true);
    }

    for (const year of TAX_YEARS) {
      expect(Object.keys(FEDERAL_YEAR_TABLES[year]).length).toBeGreaterThan(0);
      for (const status of FILING_STATUSES) {
        const flatPaths: string[] = [];
        collectReturnTaxParamPaths(taxParamsFor(year, status).federal, "", flatPaths);
        for (const flatPath of flatPaths) {
          const canonical = toCanonicalYearPath(status, flatPath);
          const policy = resolveFederalParamPolicy(canonical);
          expect(["indexed", "statutory_frozen"], `${year} ${status} ${canonical}`).toContain(policy?.kind);
        }
      }
    }
  });

  it("verifies key statutory_frozen parameters remain invariant unless explicitly amended", () => {
    for (const year of TAX_YEARS) {
      const single = taxParamsFor(year, "single").federal;
      const mfj = taxParamsFor(year, "mfj").federal;
      const mfs = taxParamsFor(year, "mfs").federal;

      expect(single.capitalLossDeductionLimitCents).toBe(300_000);
      expect(mfs.capitalLossDeductionLimitCents).toBe(150_000);
      expect(single.niitThresholdCents).toBe(20_000_000);
      expect(mfj.niitThresholdCents).toBe(25_000_000);
      expect(single.additionalMedicareThresholdCents).toBe(20_000_000);
      expect(mfj.additionalMedicareThresholdCents).toBe(25_000_000);
      expect(single.dependentCredits.otherDependentCreditCents).toBe(50_000);
      expect(single.form2441.single.oneLimit).toBe(300_000);
      expect(single.form2441.single.twoLimit).toBe(600_000);
      expect(single.hsa.catchUpCents).toBe(100_000);
      expect(single.niitRate).toBe(0.038);
      expect(single.additionalMedicareRate).toBe(0.009);

      if (year <= 2024) {
        expect(single.salt.single.capCents).toBe(1_000_000);
        expect(mfs.salt.mfs.capCents).toBe(500_000);
      } else if (year === 2025) {
        expect(single.salt.single.capCents).toBe(4_000_000);
        expect(mfs.salt.mfs.capCents).toBe(2_000_000);
      } else {
        expect(single.salt.single.capCents).toBe(4_040_000);
        expect(mfs.salt.mfs.capCents).toBe(2_020_000);
      }
    }
  });

  it("detects synthetic stale indexed parameters and unannotated frozen parameter mutations", () => {
    const baseline = Object.fromEntries(TAX_YEARS.map((y) => [y, extractFederalNumericParams(y)])) as Record<
      TaxYear,
      Record<string, number>
    >;

    const staleIndexed = {
      ...baseline,
      2026: { ...baseline[2026], "byStatus.single.standardDeductionCents": baseline[2025]["byStatus.single.standardDeductionCents"]! },
    };
    const staleResult = auditSeriesDrift(staleIndexed, resolveFederalParamPolicy, TAX_YEARS);
    expect(staleResult.ok).toBe(false);
    expect(staleResult.violations).toEqual([
      expect.objectContaining({ path: "byStatus.single.standardDeductionCents", reason: "stale_indexed", fromYear: 2025, toYear: 2026 }),
    ]);

    const mutatedFrozen = { ...baseline, 2026: { ...baseline[2026], "byStatus.single.capitalLossDeductionLimitCents": 350_000 } };
    const frozenResult = auditSeriesDrift(mutatedFrozen, resolveFederalParamPolicy, TAX_YEARS);
    expect(frozenResult.ok).toBe(false);
    expect(frozenResult.violations).toEqual([
      expect.objectContaining({
        path: "byStatus.single.capitalLossDeductionLimitCents",
        reason: "unannotated_frozen_change",
        fromYear: 2025,
        toYear: 2026,
      }),
    ]);

    const wrongAmendedSalt = { ...baseline, 2026: { ...baseline[2026], "salt.single.capCents": 4_500_000 } };
    const amendedResult = auditSeriesDrift(wrongAmendedSalt, resolveFederalParamPolicy, TAX_YEARS);
    expect(amendedResult.ok).toBe(false);
    expect(amendedResult.violations).toEqual([
      expect.objectContaining({ path: "salt.single.capCents", reason: "amendment_mismatch", fromYear: 2025, toYear: 2026 }),
    ]);

    const droppedIndexedBracket = {
      ...baseline,
      2026: Object.fromEntries(Object.entries(baseline[2026]).filter(([k]) => k !== "byStatus.single.ordinaryBrackets.5.upToCents")),
    };
    const droppedResult = auditSeriesDrift(droppedIndexedBracket, resolveFederalParamPolicy, TAX_YEARS);
    expect(droppedResult.ok).toBe(false);
    expect(droppedResult.violations).toEqual([
      expect.objectContaining({
        path: "byStatus.single.ordinaryBrackets.5.upToCents",
        reason: "unannotated_removal",
        fromYear: 2025,
        toYear: 2026,
      }),
    ]);

    const addedIndexedBracket = { ...baseline, 2026: { ...baseline[2026], "byStatus.single.ordinaryBrackets.7.upToCents": 99_999_900 } };
    const addedResult = auditSeriesDrift(addedIndexedBracket, resolveFederalParamPolicy, TAX_YEARS);
    expect(addedResult.ok).toBe(false);
    expect(addedResult.violations).toEqual([
      expect.objectContaining({
        path: "byStatus.single.ordinaryBrackets.7.upToCents",
        reason: "unannotated_addition",
        fromYear: 2025,
        toYear: 2026,
      }),
    ]);

    expect(effectivePolicyKind(resolveFederalParamPolicy("dependentCredits.childCreditCents")!, 2025)).toBe("statutory_frozen");
    expect(effectivePolicyKind(resolveFederalParamPolicy("dependentCredits.childCreditCents")!, 2026)).toBe("indexed");
    expect(effectivePolicyKind(resolveFederalParamPolicy("minimumQbi.deductionCents")!, 2026)).toBe("statutory_frozen");
    expect(effectivePolicyKind(resolveFederalParamPolicy("minimumQbi.deductionCents")!, 2027)).toBe("indexed");

    for (const secondaryPath of [
      "individualBreaks.adoption.maxCreditCents",
      "healthGiving.ltcAgeCaps.age40OrUnderCents",
      "businessInvestor.mileage.centsPerMileTenths",
      "eic.investmentIncomeLimitCents",
      "form8962.fpl.contiguous.baseCents",
      "scheduleH.ssMedicareThresholdCents",
    ]) {
      const prevValue = baseline[2025][secondaryPath];
      if (prevValue === undefined) throw new Error(`Missing 2025 baseline param: ${secondaryPath}`);
      const staleSecondary = { ...baseline, 2026: { ...baseline[2026], [secondaryPath]: prevValue } };
      const secondaryResult = auditSeriesDrift(staleSecondary, resolveFederalParamPolicy, TAX_YEARS);
      expect(secondaryResult.ok, secondaryPath).toBe(false);
      expect(secondaryResult.violations, secondaryPath).toEqual([
        expect.objectContaining({ path: secondaryPath, reason: "stale_indexed", fromYear: 2025, toYear: 2026 }),
      ]);
    }
  });

  it("audits multi-year state parameter indexing vs statutory freezes across all 42 calculated states", () => {
    const impliedDeduction = (state: FilingStateCode, year: TaxYear): number => {
      const res = stateWageReturn(state, year, "single", 10_000_000);
      return res.federal.agiCents - res.state.taxableIncomeCents;
    };

    const strictlyIndexedStates: readonly FilingStateCode[] = [
      "AZ",
      "CA",
      "CO",
      "ID",
      "KY",
      "MD",
      "ME",
      "MI",
      "MN",
      "MO",
      "MT",
      "ND",
      "NE",
      "NM",
      "OR",
      "RI",
      "VT",
      "WI",
    ];
    const statutoryFrozenStates: readonly FilingStateCode[] = [
      "CT",
      "DE",
      "IN",
      "MA",
      "MS",
      "NC",
      "NJ",
      "NY",
      "OH",
      "OK",
      "PA",
      "UT",
      "WV",
    ];
    const amendedStatePolicies: ReadonlyArray<[FilingStateCode, Omit<ParamIndexingPolicy, "statute">]> = [
      ["AL", { kind: "indexed" }],
      ["AR", { kind: "indexed", amendedYears: { 2026: { citation: "Ark. statutory standard deduction pause", expect: "unchanged" } } }],
      ["DC", { kind: "indexed", amendedYears: { 2026: { citation: "D.C. decoupled standard deduction cap", expect: "unchanged" } } }],
      [
        "GA",
        {
          kind: "statutory_frozen",
          amendedYears: {
            2024: { citation: "Ga. HB 1437 standard deduction step-up", expect: (f, t) => f !== undefined && t !== undefined && t > f },
            2026: {
              citation: "Ga. HB 1437 scheduled standard deduction increase",
              expect: (f, t) => f !== undefined && t !== undefined && t > f,
            },
          },
        },
      ],
      [
        "HI",
        {
          kind: "statutory_frozen",
          amendedYears: {
            2024: {
              citation: "Haw. Act 46 (2024) standard deduction step-up",
              expect: (f, t) => f !== undefined && t !== undefined && t > f,
            },
            2026: { citation: "Haw. Act 46 (2024) scheduled 2026 step-up", expect: (f, t) => f !== undefined && t !== undefined && t > f },
          },
        },
      ],
      [
        "IA",
        {
          kind: "indexed",
          amendedYears: {
            2023: {
              citation: "Iowa HF 2317 repealed federal tax deduction and conformed to federal standard deduction",
              expect: (f, t) => f !== undefined && t !== undefined && t < f,
            },
          },
        },
      ],
      ["IL", { kind: "indexed", amendedYears: { 2023: { citation: "Ill. personal exemption held flat in 2023", expect: "unchanged" } } }],
      [
        "KS",
        {
          kind: "statutory_frozen",
          amendedYears: {
            2024: {
              citation: "Kan. SB 1 (2024) standard deduction and exemption increase",
              expect: (f, t) => f !== undefined && t !== undefined && t > f,
            },
          },
        },
      ],
      [
        "LA",
        {
          kind: "statutory_frozen",
          indexedAfterYear: 2025,
          amendedYears: {
            2025: {
              citation: "La. Act 11 (2024 3rd Ex. Sess.) flat tax reform standard deduction",
              expect: (f, t) => f !== undefined && t !== undefined && t > f,
            },
          },
        },
      ],
      [
        "SC",
        {
          kind: "indexed",
          amendedYears: { 2026: { citation: "S.C. 2026 tax reform replaces standard deduction with lower rate structure", expect: 0 } },
        },
      ],
      [
        "VA",
        {
          kind: "statutory_frozen",
          amendedYears: {
            2024: { citation: "Va. standard deduction increase", expect: (f, t) => f !== undefined && t !== undefined && t > f },
            2025: { citation: "Va. standard deduction increase", expect: (f, t) => f !== undefined && t !== undefined && t > f },
          },
        },
      ],
    ];

    const coveredStates = [...strictlyIndexedStates, ...statutoryFrozenStates, ...amendedStatePolicies.map(([state]) => state)];
    expect(CALCULATED_STATES).toHaveLength(42);
    expect([...coveredStates].sort()).toEqual([...CALCULATED_STATES].sort());
    expect(new Set(coveredStates).size).toBe(CALCULATED_STATES.length);

    const allStateSpecs: StateParamAuditSpec[] = [
      ...strictlyIndexedStates.map(
        (state): StateParamAuditSpec => ({
          id: `${state}.single.impliedDeductionCents`,
          policy: { kind: "indexed", statute: STATE_TAX_STATUTES[state].statute },
          extract: (year) => impliedDeduction(state, year),
        }),
      ),
      ...statutoryFrozenStates.map(
        (state): StateParamAuditSpec => ({
          id: `${state}.single.impliedDeductionCents`,
          policy: { kind: "statutory_frozen", statute: STATE_TAX_STATUTES[state].statute },
          extract: (year) => impliedDeduction(state, year),
        }),
      ),
      ...amendedStatePolicies.map(
        ([state, policy]): StateParamAuditSpec => ({
          id: `${state}.single.impliedDeductionCents`,
          policy: { ...policy, statute: STATE_TAX_STATUTES[state].statute },
          extract: (year) => impliedDeduction(state, year),
        }),
      ),
      {
        id: "MN.single.standardDeductionCents",
        policy: { kind: "indexed", statute: "Minn. Stat. § 290.0123" },
        extract: (year) => MN_STANDARD_DEDUCTION_CENTS[year].single,
      },
      {
        id: "MN.single.bracket1TopDollars",
        policy: { kind: "indexed", statute: "Minn. Stat. § 290.06" },
        extract: (year) => MN_BRACKET_EDGES[year].single[0]!,
      },
      {
        id: "MN.dependentExemptionCents",
        policy: { kind: "indexed", statute: "Minn. Stat. § 290.0121" },
        extract: (year) => MN_DEPENDENT_EXEMPTION_CENTS[year],
      },
      {
        id: "NC.single.standardDeductionCents",
        policy: { kind: "statutory_frozen", statute: "N.C.G.S. § 105-153.5(a)(1)", frozenSinceYear: 2022 },
        extract: (year) => NC_PARAMS[year].standardDeductionCents.single,
      },
      {
        id: "NC.flatRate",
        policy: {
          kind: "statutory_frozen",
          statute: "N.C.G.S. § 105-153.7",
          amendedYears: {
            2023: { citation: "N.C. S.L. 2021-180 rate step-down to 4.75%", expect: 0.0475 },
            2024: { citation: "N.C. S.L. 2021-180 rate step-down to 4.50%", expect: 0.045 },
            2025: { citation: "N.C. S.L. 2023-134 rate step-down to 4.25%", expect: 0.0425 },
            2026: { citation: "N.C. S.L. 2023-134 rate step-down to 3.99%", expect: 0.0399 },
          },
        },
        extract: (year) => NC_PARAMS[year].flatRate,
      },
      {
        id: "OR.single.standardDeductionCents",
        policy: { kind: "indexed", statute: "ORS 316.695" },
        extract: (year) => OR_PARAMS[year].standardDeductionCents.single,
      },
      {
        id: "OR.federalTaxSubtractionCapCents",
        policy: { kind: "indexed", statute: "ORS 316.680" },
        extract: (year) => OR_PARAMS[year].federalTaxSubtractionCapCents,
      },
      {
        id: "OR.exemptionCreditCents",
        policy: { kind: "indexed", statute: "ORS 316.085" },
        extract: (year) => OR_PARAMS[year].exemptionCreditCents,
      },
      {
        id: "OR.single.bracket1TopCents",
        policy: { kind: "indexed", statute: "ORS 316.037" },
        extract: (year) => OR_PARAMS[year].brackets.single[0]!.upToCents,
      },
      {
        id: "OR.single.topBracketThresholdCents",
        policy: { kind: "statutory_frozen", statute: "ORS 316.037 (unindexed $125k top bracket)", frozenSinceYear: 2009 },
        extract: (year) => OR_PARAMS[year].brackets.single[2]!.upToCents,
      },
    ];

    const stateAudit = auditStateParameterDrift(allStateSpecs, TAX_YEARS);
    expect(stateAudit.unclassifiedPaths).toEqual([]);
    expect(stateAudit.violations).toEqual([]);
    expect(stateAudit.ok).toBe(true);
    expect(stateAudit.coveredPaths.length).toBe(allStateSpecs.length);

    for (const state of strictlyIndexedStates) {
      for (let i = 0; i + 1 < TAX_YEARS.length; i++) {
        expect(impliedDeduction(state, TAX_YEARS[i + 1]!), `${state} ${TAX_YEARS[i]}->${TAX_YEARS[i + 1]}`).toBeGreaterThan(
          impliedDeduction(state, TAX_YEARS[i]!),
        );
      }
    }
    for (const state of statutoryFrozenStates) {
      const base = impliedDeduction(state, TAX_YEARS[0]!);
      for (const year of TAX_YEARS.slice(1)) {
        expect(impliedDeduction(state, year), `${state} ${year}`).toBe(base);
      }
    }
  });

  it("Property: every random (year, status) parameter slice has full policy coverage and monotonic indexed standard deductions", () => {
    expect(Object.keys(FEDERAL_PARAM_POLICIES).length).toBeGreaterThan(50);
    runProperty<{ yearIndex: number; status: FilingStatus }>({
      name: "Parameter Indexing Policy Coverage & Monotonicity",
      runs: 60,
      baseSeed: 0x2026_0505,
      generate: (rng) => ({ yearIndex: rng.int(0, TAX_YEARS.length - 2), status: rng.pick(FILING_STATUSES) }),
      check: ({ yearIndex, status }) => {
        const y1 = TAX_YEARS[yearIndex]!;
        const y2 = TAX_YEARS[yearIndex + 1]!;
        const p1 = taxParamsFor(y1, status).federal;
        const p2 = taxParamsFor(y2, status).federal;

        expect(p2.standardDeductionCents).toBeGreaterThan(p1.standardDeductionCents);
        expect(p2.oasdiWageBaseCents).toBeGreaterThan(p1.oasdiWageBaseCents);
        expect(p2.hsa.self).toBeGreaterThan(p1.hsa.self);
        expect(p2.capitalLossDeductionLimitCents).toBe(p1.capitalLossDeductionLimitCents);
        expect(p2.niitThresholdCents).toBe(p1.niitThresholdCents);
        expect(p2.additionalMedicareThresholdCents).toBe(p1.additionalMedicareThresholdCents);
        expect(p2.dependentCredits.otherDependentCreditCents).toBe(p1.dependentCredits.otherDependentCreditCents);
      },
    });
  });
});
