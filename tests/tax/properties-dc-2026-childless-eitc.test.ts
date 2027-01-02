import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { d } from "../../src/tax/core/index.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { PROVISIONAL_2026_PARAMS } from "../../src/tax/states/provisional-params.js";
import { runProperty } from "../helpers/property-harness.js";

function dcChildlessDraft(
  wagesDollars: number,
  options: { taxYear?: TaxYear; primaryAge?: number; extra?: Partial<TaxReturnInputDraft> } = {},
): TaxReturnInputDraft {
  const taxYear = options.taxYear ?? 2026;
  return {
    state: "DC",
    taxYear,
    filingStatus: "single",
    roundingMode: "cents",
    primaryAge: options.primaryAge ?? 35,
    w2s: [{ id: "w1", employer: "Example Co", owner: "primary", state: "DC", box1WagesCents: d(wagesDollars), box2FedWithheldCents: 0 }],
    earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true },
    ...options.extra,
  };
}

function dcEitcLineCents(result: ReturnType<typeof calculateReturn>): number {
  return result.state.lines.find((line) => line.line === "27")?.amountCents ?? 0;
}

function warningCodes(result: ReturnType<typeof calculateReturn>): string[] {
  return result.state.warnings.map((warning) => warning.code);
}

describe("DC 2026 carried-over childless EITC worksheet", () => {
  it("registers DC_CHILDLESS_EITC_2026_ESTIMATE as carried_over in PROVISIONAL_2026_PARAMS", () => {
    const entry = PROVISIONAL_2026_PARAMS.DC_CHILDLESS_EITC_2026_ESTIMATE;
    expect(entry.state).toBe("DC");
    expect(entry.taxYear).toBe(2026);
    expect(entry.status).toBe("carried_over");
  });

  it.each([
    [15_000, 64_900],
    [20_000, 64_900],
    [25_000, 50_382],
    [30_941, 3],
  ] as const)(
    "matches carried-over 2025 worksheet anchor at $%i wages with provisional warning and no invariants",
    (wages, expectedCents) => {
      const draft = dcChildlessDraft(wages);
      const result = calculateReturn(draft);
      expect(result.invariants).toEqual([]);
      expect(dcEitcLineCents(result)).toBe(expectedCents);
      expect(warningCodes(result)).toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
      expect(filingReadiness(draft, result).reasons.map((reason) => reason.code)).toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
      expect(evaluateExportGate(draft, result).ok).toBe(false);
    },
  );

  it("is monotonically non-increasing across the 2026 phaseout range", () => {
    const wagesLadder = [23_288, 24_000, 25_000, 27_000, 28_000, 29_500, 30_941];
    const credits = wagesLadder.map((wages) => dcEitcLineCents(calculateReturn(dcChildlessDraft(wages))));
    expect(credits[0]).toBe(64_900);
    expect(credits[credits.length - 1]).toBe(3);
    for (let i = 1; i < credits.length; i++) {
      expect(credits[i]).toBeLessThanOrEqual(credits[i - 1]!);
    }
  });

  it("enforces age 25-64 eligibility for childless workers without emitting warnings when age-ineligible", () => {
    for (const ineligibleAge of [24, 65]) {
      const result = calculateReturn(dcChildlessDraft(20_000, { primaryAge: ineligibleAge }));
      expect(dcEitcLineCents(result)).toBe(0);
      expect(warningCodes(result)).not.toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
    }
    for (const eligibleAge of [25, 64]) {
      const result = calculateReturn(dcChildlessDraft(20_000, { primaryAge: eligibleAge }));
      expect(dcEitcLineCents(result)).toBe(64_900);
      expect(warningCodes(result)).toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
    }
  });

  it("returns $0 and no warning for claimable dependents or filers with disqualified investment income", () => {
    const claimableDependent = calculateReturn(
      dcChildlessDraft(20_000, {
        extra: { earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true, canBeClaimedAsDependent: true } },
      }),
    );
    expect(dcEitcLineCents(claimableDependent)).toBe(0);
    expect(warningCodes(claimableDependent)).not.toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");

    const excessInvestment = calculateReturn(
      dcChildlessDraft(20_000, { extra: { form1099Ints: [{ id: "int-1", payer: "Example Bank", box1InterestCents: d(15_000) }] } }),
    );
    expect(dcEitcLineCents(excessInvestment)).toBe(0);
    expect(warningCodes(excessInvestment)).not.toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
  });

  it("scopes DC_CHILDLESS_EITC_2026_ESTIMATE to 2026 childless filers within 5% above the carried-over limit", () => {
    for (const nearLimitWages of [31_500, 32_488]) {
      const result = calculateReturn(dcChildlessDraft(nearLimitWages));
      expect(dcEitcLineCents(result)).toBe(0);
      expect(warningCodes(result)).toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
    }

    const wellAboveLimit = calculateReturn(dcChildlessDraft(33_000));
    expect(dcEitcLineCents(wellAboveLimit)).toBe(0);
    expect(warningCodes(wellAboveLimit)).not.toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");

    const priorYear = calculateReturn(dcChildlessDraft(20_000, { taxYear: 2025 }));
    expect(dcEitcLineCents(priorYear)).toBe(64_900);
    expect(warningCodes(priorYear)).not.toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");

    const withChild2026 = calculateReturn(
      dcChildlessDraft(20_000, { extra: { earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true } } }),
    );
    const federalEicCents = withChild2026.federal.earnedIncomeCredit?.creditCents ?? 0;
    expect(federalEicCents).toBeGreaterThan(0);
    expect(dcEitcLineCents(withChild2026)).toBe(Math.round((federalEicCents * 85) / 100));
    expect(warningCodes(withChild2026)).not.toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
  });

  it("excludes DC_CHILDLESS_EITC_2026_ESTIMATE from 2026 Form D-40B nonresident returns while keeping it for full-year residents", () => {
    const oracleDcChildlessDollars = (wagesDollars: number): number => {
      if (wagesDollars <= 0 || wagesDollars > 30_941) return 0;
      const tentative = wagesDollars < 8_484 ? Math.round((wagesDollars * 765) / 10_000) : 649;
      const excess = Math.max(0, wagesDollars - 23_288);
      return Math.max(0, tentative - Math.round((excess * 848) / 10_000));
    };

    const makeDraft = (
      residency: "full_year" | "nonresident",
      wagesDollars: number,
      withholdingDollars: number,
      primaryAge: number,
      filingStatus: FilingStatus,
    ): TaxReturnInputDraft => ({
      state: "DC",
      taxYear: 2026,
      filingStatus,
      roundingMode: "wholeDollar",
      primaryAge,
      federalDependentCredits: { dependents: [], specialSituations: false },
      w2s: [
        {
          id: "w1",
          employer: "Example Co",
          owner: "primary",
          state: "DC",
          box1WagesCents: d(wagesDollars),
          box2FedWithheldCents: d(Math.ceil(wagesDollars * 0.12)),
          box17StateWithheldCents: d(withholdingDollars),
        },
      ],
      earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true },
      ...(residency === "nonresident"
        ? { partYearStates: [{ state: "DC", residency: "nonresident", stateSourceIncomeCents: d(wagesDollars) }] }
        : { partYearStates: [{ state: "DC", residency: "full_year" }] }),
    });

    const anchorNr = makeDraft("nonresident", 20_000, 500, 35, "single");
    const anchorNrResult = calculateReturn(anchorNr);
    expect(anchorNrResult.invariants).toEqual([]);
    expect(anchorNrResult.state.formName).toBe("Form D-40B (Nonresident Refund Request)");
    expect(anchorNrResult.state.totalTaxCents).toBe(0);
    expect(anchorNrResult.state.refundableCreditsCents ?? 0).toBe(0);
    expect(dcEitcLineCents(anchorNrResult)).toBe(0);
    expect(anchorNrResult.state.refundCents).toBe(d(500));
    expect(warningCodes(anchorNrResult)).toContain("DC_NONRESIDENT_NOT_TAXABLE");
    expect(warningCodes(anchorNrResult)).not.toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
    expect(anchorNrResult.warnings.map((w) => w.code)).not.toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
    expect(filingReadiness(anchorNr, anchorNrResult).status).toBe("ready");
    expect(filingReadiness(anchorNr, anchorNrResult).reasons).toEqual([]);
    expect(evaluateExportGate(anchorNr, anchorNrResult).ok).toBe(true);

    const anchorRes = makeDraft("full_year", 20_000, 500, 35, "single");
    const anchorResResult = calculateReturn(anchorRes);
    expect(anchorResResult.invariants).toEqual([]);
    expect(dcEitcLineCents(anchorResResult)).toBe(d(649));
    expect(warningCodes(anchorResResult)).toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
    expect(filingReadiness(anchorRes, anchorResResult).status).toBe("draft");
    expect(filingReadiness(anchorRes, anchorResResult).reasons.map((r) => r.code)).toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
    expect(evaluateExportGate(anchorRes, anchorResResult).ok).toBe(false);

    runProperty({
      name: "DC 2026 childless EITC warning scoped away from Form D-40B nonresidents",
      runs: 40,
      baseSeed: 0xdc_40b_26,
      generate: (rng) => ({ wagesDollars: rng.int(1_000, 32_488), withholdingDollars: rng.int(0, 2_000), primaryAge: rng.int(25, 64) }),
      check: ({ wagesDollars, withholdingDollars, primaryAge }) => {
        const nrDraft = makeDraft("nonresident", wagesDollars, withholdingDollars, primaryAge, "single");
        const nrResult = calculateReturn(nrDraft);
        const nrRow = nrResult.stateReturns![0]!;
        expect(nrResult.invariants).toEqual([]);
        expect(nrRow.formName).toBe("Form D-40B (Nonresident Refund Request)");
        expect(nrRow.totalTaxCents).toBe(0);
        expect(nrRow.refundableCreditsCents ?? 0).toBe(0);
        expect(nrRow.lines.find((l) => l.line === "27")?.amountCents ?? 0).toBe(0);
        expect(nrRow.refundCents).toBe(d(withholdingDollars));
        expect(nrRow.warnings.map((w) => w.code)).toContain("DC_NONRESIDENT_NOT_TAXABLE");
        expect(nrRow.warnings.map((w) => w.code)).not.toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
        expect(nrResult.warnings.map((w) => w.code)).not.toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
        expect(filingReadiness(nrDraft, nrResult).status).toBe("ready");
        expect(evaluateExportGate(nrDraft, nrResult).ok).toBe(true);

        const resDraft = makeDraft("full_year", wagesDollars, withholdingDollars, primaryAge, "single");
        const resResult = calculateReturn(resDraft);
        expect(resResult.invariants).toEqual([]);
        expect(dcEitcLineCents(resResult)).toBe(d(oracleDcChildlessDollars(wagesDollars)));
        expect(warningCodes(resResult)).toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
        expect(filingReadiness(resDraft, resResult).reasons.map((r) => r.code)).toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
      },
    });
  });
});
