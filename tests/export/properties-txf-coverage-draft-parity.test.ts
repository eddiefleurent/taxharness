import { describe, expect, it } from "vitest";
import { describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const ROUNDING_MODES = ["cents", "wholeDollar"] as const;

describe("TXF coverage draft-mode parity for 1099-R modifiers and PAL", () => {
  it("matches calculateReturn in draft mode for current-year IRA QCD anti-abuse and disaster basis caps", () => {
    const qcdDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      primaryAge: 73,
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-ira",
          owner: "primary",
          employer: "LLC",
          box1WagesCents: 2_500_000,
          box2FedWithheldCents: 0,
          box3SsWagesCents: 2_500_000,
        },
      ],
      form1099Rs: [
        {
          id: "ira-qcd-aa",
          owner: "primary",
          payer: "IRA",
          box1GrossDistributionCents: 1_000_000,
          box2aTaxableAmountCents: 1_000_000,
          box4FedWithheldCents: 0,
          box7DistributionCode: "7",
          iraSepSimple: true,
        },
      ],
      iraDeduction: { primary: { traditionalContributionCents: 700_000, coveredByWorkplacePlan: false } },
      qcd: { primary: { distributionCents: 500_000, age70HalfOrOlder: true } },
    };
    const qcdResult = calculateReturn(qcdDraft);
    expect(qcdResult.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(700_000);
    expect(qcdResult.federal.individualBreaks?.qcd?.excludedQcdCents).toBe(0);
    const qcdDraftCoverage = describeTxfCoverage(qcdDraft);
    const qcdResultCoverage = describeTxfCoverage(qcdDraft, qcdResult);
    expect(qcdDraftCoverage.coveredFormStepKeys).toEqual(qcdResultCoverage.coveredFormStepKeys);
    expect(qcdDraftCoverage.coveredFormStepKeys).toContain("form-1099-r");
    expect(qcdDraftCoverage.manualEntryNotices.some((n) => n.includes("QCD"))).toBe(false);

    const basisDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      federalDependentCredits: { dependents: [] },
      form1099Rs: [
        {
          id: "dis-basis",
          owner: "primary",
          payer: "Pension",
          box1GrossDistributionCents: 5_000_000,
          box2aTaxableAmountCents: 2_000_000,
          box4FedWithheldCents: 0,
          box7DistributionCode: "1",
          iraSepSimple: false,
          qualifiedDisasterRecoveryDistribution: true,
        },
      ],
    };
    const basisResult = calculateReturn(basisDraft);
    expect(basisResult.federal.form5329?.totalDisasterDeferredIncomeCents ?? 0).toBe(0);
    const basisDraftCoverage = describeTxfCoverage(basisDraft);
    expect(basisDraftCoverage).toEqual(describeTxfCoverage(basisDraft, basisResult));
    expect(basisDraftCoverage.coveredFormStepKeys).toContain("form-1099-r");
    expect(basisDraftCoverage.manualEntryNotices.some((n) => n.includes("8915-F"))).toBe(false);
  });

  it("property: draft-mode describeTxfCoverage matches result-mode parity with IRA anti-abuse, basis disaster, and PAL", () => {
    runProperty({
      name: "draft vs result describeTxfCoverage parity for 1099-R modifiers and PAL",
      runs: 40,
      baseSeed: 0x1014_d2a7,
      generate: (rng) => {
        const roundingMode = rng.pick(ROUNDING_MODES);
        const contribCents = rng.pick([0, 300_000, 700_000]);
        const qcdCents = rng.int(1_000, 8_000) * 100;
        const pensionGross = rng.int(20_000, 55_000) * 100;
        const pensionTaxable = Math.max(0, pensionGross - rng.int(0, 35_000) * 100);
        const useDisaster = rng.bool(0.75);
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode,
          state: "none",
          primaryAge: 73,
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w2-mix",
              owner: "primary",
              employer: "Emp",
              box1WagesCents: rng.pick([2_500_000, 20_000_000]),
              box2FedWithheldCents: 100_000,
              box3SsWagesCents: 2_500_000,
            },
          ],
          form1099Rs: [
            {
              id: "ira-mix",
              owner: "primary",
              payer: "IRA",
              box1GrossDistributionCents: 1_500_000,
              box2aTaxableAmountCents: 1_500_000,
              box4FedWithheldCents: 0,
              box7DistributionCode: "7",
              iraSepSimple: true,
            },
            {
              id: "pen-mix",
              owner: "primary",
              payer: "Pen",
              box1GrossDistributionCents: pensionGross,
              box2aTaxableAmountCents: pensionTaxable,
              box4FedWithheldCents: 0,
              box7DistributionCode: "1",
              iraSepSimple: false,
              ...(useDisaster ? { qualifiedDisasterRecoveryDistribution: true } : {}),
            },
          ],
          ...(contribCents > 0 ? { iraDeduction: { primary: { traditionalContributionCents: contribCents } } } : {}),
          qcd: { primary: { distributionCents: qcdCents, age70HalfOrOlder: true } },
          scheduleEProperties: [{ address: "1 Rental Way", rentsReceivedCents: 1_000_000, repairsCents: rng.pick([400_000, 2_500_000]) }],
        };
        return { draft, qcdCents, contribCents, pensionGross, pensionTaxable, useDisaster };
      },
      check: ({ draft, qcdCents, contribCents, pensionGross, pensionTaxable, useDisaster }) => {
        const modifierPattern = /QCD|402\(l\)|8915-F|Form 8582|Form 8606/;
        const fromDraft = describeTxfCoverage(draft);
        const fromResult = describeTxfCoverage(draft, calculateReturn(draft));
        expect(fromDraft.coveredFormStepKeys).toEqual(fromResult.coveredFormStepKeys);
        expect(fromDraft.manualEntryNotices.filter((n) => modifierPattern.test(n))).toEqual(
          fromResult.manualEntryNotices.filter((n) => modifierPattern.test(n)),
        );
        if (contribCents >= qcdCents) expect(fromDraft.manualEntryNotices.some((n) => n.includes("QCD"))).toBe(false);
        if (useDisaster && pensionGross - pensionTaxable >= 2_200_000) {
          expect(fromDraft.manualEntryNotices.some((n) => n.includes("8915-F"))).toBe(false);
        }
      },
    });
  });
});
