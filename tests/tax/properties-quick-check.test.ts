import { describe, expect, it } from "vitest";
import { discoverEligibleTaxBreaks } from "../../src/mcp/core/tax-break-discovery.js";
import { FILING_STATUSES, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { analyzeReturnGaps, inferReturnBasics, type PriorReturnDiffContext } from "../../src/tax/quick-check.js";
import { registerSyncStateModuleResolver } from "../../src/tax/states/client.js";
import { resolveSyncStateModule } from "../../src/tax/states/index.js";
import { makeRandomReturn, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function baseReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    w2s: [],
    form1099Ints: [],
    form1099Divs: [],
    form1099Rs: [],
    form1099Necs: [],
    form1099Miscs: [],
    capitalLots: [],
    ...overrides,
  };
}

describe("Quick Check gap-analysis properties", () => {
  it("counts entered Form 1098 and 1098-E records instead of asking for them again", () => {
    const gapsFor = (overrides: Partial<TaxReturnInputDraft>) => {
      const input = baseReturn({
        w2s: [{ id: "w", owner: "primary", employer: "A", box1WagesCents: d(50_000), box2FedWithheldCents: 0 }],
        ...overrides,
      });
      const gaps = analyzeReturnGaps(input, calculateReturn(input), null);
      return {
        home: gaps.missingDocRadar.find((row) => row.id === "home_education")?.status,
        loan: gaps.opportunities.find((row) => row.id === "student_loan")?.status,
      };
    };
    expect(gapsFor({})).toEqual({ home: "missing", loan: "available" });
    expect(
      gapsFor({
        form1098s: [{ id: "m", lender: "Bank", box1MortgageInterestCents: d(3_000), box6PointsPaidCents: 0, box10PropertyTaxesCents: 0 }],
        form1098Es: [{ id: "s", box1StudentLoanInterestCents: d(1_150) }],
      }),
    ).toEqual({ home: "present", loan: "entered" });
    expect(gapsFor({ form1098Es: [{ id: "s", box1StudentLoanInterestCents: 0 }] }).loan).toBe("available");
  });

  it("enforces structural invariants and determinism across random returns", () => {
    runProperty({
      name: "quick-check structural invariants",
      runs: 120,
      baseSeed: 20260401,
      generate: (rng) => ({
        input: makeRandomReturn(rng),
        prior: rng.bool(0.5)
          ? {
              priorTaxYear: 2024,
              dependentCount: rng.int(0, 3),
              payers: rng.bool(0.5) ? ["Prior Bank", "Acme Corp"] : [],
              hadBrokerage: rng.bool(0.5),
              hadBankInterest: rng.bool(0.5),
              hadSideGig: rng.bool(0.3),
              hadRetirement: rng.bool(0.3),
            }
          : null,
      }),
      check: ({ input, prior }) => {
        const result = calculateReturn(input);
        const first = analyzeReturnGaps(input, result, prior);
        const second = analyzeReturnGaps(input, result, prior);
        expect(first).toEqual(second);

        const clueIds = first.clues.map((c) => c.id);
        expect(new Set(clueIds).size).toBe(clueIds.length);

        expect(first.missingDocRadar.map((c) => c.id)).toEqual([
          "brokerage",
          "bank_interest",
          "crypto",
          "side_gig",
          "retirement_hsa",
          "home_education",
        ]);
        for (const cat of first.missingDocRadar) {
          expect(cat.matchedCount).toBeGreaterThanOrEqual(0);
          expect(cat.status).toBe(cat.matchedCount > 0 ? "present" : "missing");
        }

        expect(first.itemizedGap.standardDeductionCents).toBeGreaterThan(0);
        expect(first.itemizedGap.remainingToBeatStandardCents).toBe(
          Math.max(0, first.itemizedGap.standardDeductionCents - first.itemizedGap.currentItemizedCents),
        );
        expect(first.itemizedGap.likelyItemizing).toBe(first.itemizedGap.currentItemizedCents > first.itemizedGap.standardDeductionCents);

        expect(first.inferred.multiStateDetected).toBe(first.inferred.detectedStates.length > 1);
        expect(first.inferred.inferredState).toBe(first.inferred.detectedStates.length === 1 ? first.inferred.detectedStates[0]! : null);
        expect(first.inferred.distinctW2OwnerCount).toBeGreaterThanOrEqual(0);
        expect(first.inferred.distinctW2OwnerCount).toBeLessThanOrEqual(2);
      },
    });
  });

  it("infers states and filing status check flags accurately", () => {
    const singleState = inferReturnBasics(
      baseReturn({
        filingStatus: "single",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(80_000), box2FedWithheldCents: d(10_000), state: " ca " }],
      }),
    );
    expect(singleState.detectedStates).toEqual(["CA"]);
    expect(singleState.inferredState).toBe("CA");
    expect(singleState.multiStateDetected).toBe(false);
    expect(singleState.suggestFilingStatusCheck).toBe(false);

    const multiStateDualOwnerSingle = inferReturnBasics(
      baseReturn({
        filingStatus: "single",
        w2s: [
          { id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(80_000), box2FedWithheldCents: d(10_000), state: "NC" },
          { id: "w2", owner: "spouse", employer: "Beta", box1WagesCents: d(60_000), box2FedWithheldCents: d(7_000), state: "NY" },
        ],
        form1099Rs: [{ id: "r1", payer: "Vanguard", box1GrossDistributionCents: d(5_000), state: "TX" }],
      }),
    );
    expect(multiStateDualOwnerSingle.detectedStates).toEqual(["NC", "NY", "TX"]);
    expect(multiStateDualOwnerSingle.inferredState).toBeNull();
    expect(multiStateDualOwnerSingle.multiStateDetected).toBe(true);
    expect(multiStateDualOwnerSingle.distinctW2OwnerCount).toBe(2);
    expect(multiStateDualOwnerSingle.suggestFilingStatusCheck).toBe(true);

    const mfjSingleOwner = inferReturnBasics(
      baseReturn({
        filingStatus: "mfj",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(80_000), box2FedWithheldCents: d(10_000), state: "VA" }],
      }),
    );
    expect(mfjSingleOwner.suggestFilingStatusCheck).toBe(true);
    expect(mfjSingleOwner.distinctW2OwnerCount).toBe(1);
  });

  it("emits and clears Box 10, HSA, equity comp, zero-basis, and MFJ clues", () => {
    const flagged = baseReturn({
      filingStatus: "mfj",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "BigTech",
          box1WagesCents: d(220_000),
          box2FedWithheldCents: d(30_000),
          box10DependentCareBenefitsCents: d(5_000),
          box12: [
            { code: "w", amountCents: d(3_000) },
            { code: "v", amountCents: d(15_000) },
          ],
          state: "CA",
        },
      ],
    });
    const flaggedAnalysis = analyzeReturnGaps(flagged, calculateReturn(flagged));
    const flaggedIds = flaggedAnalysis.clues.map((c) => c.id);
    expect(flaggedIds).toContain("w2_box10_missing_care");
    expect(flaggedIds).toContain("w2_hsa_clue");
    expect(flaggedIds).toContain("equity_comp_no_brokerage");
    expect(flaggedIds).toContain("mfj_single_earner_w2");
    expect(flaggedAnalysis.clues.find((c) => c.id === "w2_box10_missing_care")?.targetAnchor).toBe("#review-section-obbb");
    expect(flaggedAnalysis.clues.find((c) => c.id === "w2_hsa_clue")?.targetAnchor).toBe("#review-group-form1099SAs");

    const resolved = baseReturn({
      ...flagged,
      dependentCareExpensesCents: d(5_000),
      hsa: { coverage: "family", directContributionsCents: d(1_000) },
      w2s: [
        ...flagged.w2s!,
        { id: "w2", owner: "spouse", employer: "Hospital", box1WagesCents: d(70_000), box2FedWithheldCents: d(8_000), state: "CA" },
      ],
      capitalLots: [
        {
          id: "lot1",
          source: "1099-b",
          broker: "Fidelity",
          description: "RSU Sale",
          term: "short",
          proceedsCents: d(10_000),
          costBasisCents: 0,
        },
      ],
    });
    const resolvedAnalysis = analyzeReturnGaps(resolved, calculateReturn(resolved));
    const resolvedIds = resolvedAnalysis.clues.map((c) => c.id);
    expect(resolvedIds).not.toContain("w2_box10_missing_care");
    expect(resolvedIds).not.toContain("w2_hsa_clue");
    expect(resolvedIds).not.toContain("equity_comp_no_brokerage");
    expect(resolvedIds).not.toContain("mfj_single_earner_w2");
    expect(resolvedIds).toContain("zero_basis_lots");

    const zeroBasisClue = resolvedAnalysis.clues.find((c) => c.id === "zero_basis_lots");
    expect(zeroBasisClue?.severity).toBe("high");
    expect(zeroBasisClue?.estimatedImpactCents ?? 0).toBeGreaterThan(0);

    const fixedBasis = { ...resolved, capitalLots: [{ ...resolved.capitalLots![0]!, costBasisCents: d(9_000) }] };
    const fixedBasisAnalysis = analyzeReturnGaps(fixedBasis, calculateReturn(fixedBasis));
    expect(fixedBasisAnalysis.clues.map((c) => c.id)).not.toContain("zero_basis_lots");
  });

  it("detects prior-year missing dependents and payers with normalized matching", () => {
    const input = baseReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp.", box1WagesCents: d(75_000), box2FedWithheldCents: d(9_000), state: "NC" }],
      form1099Ints: [{ id: "i1", payer: "Ally Bank", box1InterestCents: d(400) }],
      federalDependentCredits: { dependents: [{ qualifyingChildUnder17: true, tin: "work_ssn" }] },
    });
    const prior: PriorReturnDiffContext = {
      priorTaxYear: 2024,
      dependentCount: 2,
      payers: ["ACME CORP", "Ally Bank", "Vanguard Brokerage", "SideGig LLC"],
      hadBrokerage: true,
      hadBankInterest: true,
    };

    const analysis = analyzeReturnGaps(input, calculateReturn(input), prior);
    const clueIds = analysis.clues.map((c) => c.id);
    expect(clueIds).toContain("prior_year_missing_dependents");
    expect(clueIds).toContain("prior_year_missing_payers");

    const payerClue = analysis.clues.find((c) => c.id === "prior_year_missing_payers");
    expect(payerClue?.detail).toContain("Vanguard Brokerage");
    expect(payerClue?.detail).toContain("SideGig LLC");
    expect(payerClue?.detail).not.toContain("ACME CORP");

    const brokerageRadar = analysis.missingDocRadar.find((c) => c.id === "brokerage");
    expect(brokerageRadar?.status).toBe("missing");
    expect(brokerageRadar?.priorYearHad).toBe(true);
    const bankRadar = analysis.missingDocRadar.find((c) => c.id === "bank_interest");
    expect(bankRadar?.status).toBe("present");
    expect(bankRadar?.priorYearHad).toBe(true);
  });

  it("gates opportunities by AGI, filing status, and tax year", () => {
    for (const taxYear of TAX_YEARS) {
      for (const filingStatus of FILING_STATUSES) {
        const lowAgiInput = baseReturn({
          taxYear,
          filingStatus,
          w2s: [
            { id: "w1", owner: "primary", employer: "Employer", box1WagesCents: d(45_000), box2FedWithheldCents: d(3_000), state: "NC" },
          ],
        });
        const lowAnalysis = analyzeReturnGaps(lowAgiInput, calculateReturn(lowAgiInput));
        const lowOppIds = lowAnalysis.opportunities.map((o) => o.id);

        if (taxYear >= 2025) {
          expect(lowOppIds).toContain("obbb");
          expect(lowAnalysis.opportunities.find((o) => o.id === "obbb")?.targetAnchor).toBe("#review-section-obbb");
        } else {
          expect(lowOppIds).not.toContain("obbb");
        }

        expect(lowAnalysis.opportunities.find((o) => o.id === "hsa_ira")?.targetAnchor).toBe("#review-section-breaks-iraDeduction");
        if (filingStatus === "mfs") {
          expect(lowOppIds).not.toContain("student_loan");
        } else {
          expect(lowOppIds).toContain("student_loan");
          expect(lowAnalysis.opportunities.find((o) => o.id === "student_loan")?.targetAnchor).toBe(
            "#review-section-breaks-studentLoanInterest",
          );
        }
        expect(lowOppIds).not.toContain("itemized");
        expect(lowOppIds).not.toContain("care");
      }
    }

    const highAgiInput = baseReturn({
      taxYear: 2025 as TaxYear,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "BigCo", box1WagesCents: d(350_000), box2FedWithheldCents: d(20_000), state: "NC" }],
      scheduleA: { stateAndLocalTaxesCents: d(10_000), mortgageInterestCents: d(12_000) },
    });
    const highAnalysis = analyzeReturnGaps(highAgiInput, calculateReturn(highAgiInput));
    const highOppIds = highAnalysis.opportunities.map((o) => o.id);
    expect(highOppIds).not.toContain("student_loan");
    expect(highOppIds).not.toContain("dependents");
    expect(highOppIds).toContain("itemized");
    expect(highOppIds).toContain("estimated_payments");
    expect(highAnalysis.opportunities.find((o) => o.id === "itemized")?.targetAnchor).toBe("#review-section-obbb-scheduleA");
    expect(highAnalysis.opportunities.find((o) => o.id === "estimated_payments")?.targetAnchor).toBe("#review-section-manual");
    expect(highAnalysis.itemizedGap.likelyItemizing).toBe(true);
    expect(highAnalysis.itemizedGap.remainingToBeatStandardCents).toBe(0);
  });

  it("uses the single-filer student loan phaseout ceiling for QSS filers in opportunities", () => {
    const mfjMidAgi = baseReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: d(120_000), box2FedWithheldCents: d(15_000), state: "NC" }],
    });
    const mfjAnalysis = analyzeReturnGaps(mfjMidAgi, calculateReturn(mfjMidAgi));
    expect(mfjAnalysis.opportunities.map((o) => o.id)).toContain("student_loan");

    const qssMidAgi = baseReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: d(120_000), box2FedWithheldCents: d(15_000), state: "NC" }],
    });
    const qssAnalysis = analyzeReturnGaps(qssMidAgi, calculateReturn(qssMidAgi));
    expect(qssAnalysis.opportunities.map((o) => o.id)).not.toContain("student_loan");
  });

  it("does not offer OBBB opportunity to a zero-federal-tax Illinois wage filer in 2025 or 2026", () => {
    for (const taxYear of [2025, 2026] as const) {
      const illinois = baseReturn({
        taxYear,
        filingStatus: "single",
        state: "IL",
        primaryAge: 50,
        w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: d(10_000), box2FedWithheldCents: 0, state: "IL" }],
      });
      const result = calculateReturn(illinois);
      expect(result.federal.incomeTaxCents + result.federal.amtCents).toBe(0);
      expect(result.state.totalTaxCents).toBeGreaterThan(0);
      const obbbBreaks = discoverEligibleTaxBreaks(TaxReturnInputSchema.parse(illinois), result).filter((b) => b.id.startsWith("obbb"));
      expect(obbbBreaks).toEqual([]);
      expect(analyzeReturnGaps(illinois, result).opportunities.map((o) => o.id)).not.toContain("obbb");
    }
  });

  it("does not flag OBBB savings when the server result has Illinois tax but the local probe lacks the state module", () => {
    const illinois = baseReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "IL",
      primaryAge: 50,
      w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: d(10_000), box2FedWithheldCents: 0, state: "IL" }],
    });
    const result = calculateReturn(illinois);
    expect(result.federal.incomeTaxCents + result.federal.amtCents).toBe(0);
    expect(result.state.totalTaxCents).toBeGreaterThan(0);
    expect(result.state.amountOwedCents).toBeGreaterThan(0);
    registerSyncStateModuleResolver(() => undefined);
    try {
      const analysis = analyzeReturnGaps(illinois, result);
      expect(analysis.opportunities.map((o) => o.id)).not.toContain("obbb");
    } finally {
      registerSyncStateModuleResolver(resolveSyncStateModule);
    }
  });

  it("offers OBBB opportunity to a zero-federal-tax Oregon wage filer in 2025", () => {
    const oregon = baseReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "OR",
      w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: d(15_000), box2FedWithheldCents: 0, state: "OR" }],
    });
    const result = calculateReturn(oregon);
    expect(result.federal.incomeTaxCents + result.federal.amtCents).toBe(0);
    expect(result.state.totalTaxCents).toBeGreaterThan(0);
    const obbbBreaks = discoverEligibleTaxBreaks(TaxReturnInputSchema.parse(oregon), result).filter((b) => b.id.startsWith("obbb"));
    expect(obbbBreaks.length).toBeGreaterThan(0);
    expect(analyzeReturnGaps(oregon, result).opportunities.map((o) => o.id)).toContain("obbb");
  });

  it("does not offer OBBB opportunity to a 50-year-old zero-tax pension-only filer with no wages", () => {
    const pensionOnly = baseReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "TX",
      primaryAge: 50,
      form1099Rs: [{ id: "r1", payer: "Pension", box1GrossDistributionCents: d(10_000), box2aTaxableAmountCents: d(10_000) }],
    });
    const result = calculateReturn(pensionOnly);
    expect(result.federal.incomeTaxCents).toBe(0);
    expect(result.federal.wagesCents).toBe(0);
    const obbbBreaks = discoverEligibleTaxBreaks(TaxReturnInputSchema.parse(pensionOnly), result).filter((b) => b.id.startsWith("obbb"));
    expect(obbbBreaks).toEqual([]);
    const analysis = analyzeReturnGaps(pensionOnly, result);
    expect(analysis.opportunities.map((o) => o.id)).not.toContain("obbb");
  });

  it("offers OBBB opportunity to a zero-federal-tax Massachusetts filer with positive state tax", () => {
    const maFiler = baseReturn({
      taxYear: 2026,
      filingStatus: "single",
      state: "MA",
      w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: d(10_000), box2FedWithheldCents: 0, state: "MA" }],
    });
    const result = calculateReturn(maFiler);
    expect(result.federal.incomeTaxCents + result.federal.amtCents).toBe(0);
    expect(result.state.totalTaxCents).toBeGreaterThan(0);
    expect(result.federal.agiCents).toBeGreaterThan(0);
    const obbbBreaks = discoverEligibleTaxBreaks(TaxReturnInputSchema.parse(maFiler), result).filter((b) => b.id.startsWith("obbb"));
    expect(obbbBreaks.map((b) => b.id)).toContain("obbb_non_itemizer_charitable");
    const analysis = analyzeReturnGaps(maFiler, result);
    expect(analysis.opportunities.map((o) => o.id)).toContain("obbb");
  });
});
