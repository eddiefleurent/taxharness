import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FILING_STATUSES, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { createBlankReturnInput, optionsFromInput } from "../../src/ui/draft/return-state.js";
import { sampleFor } from "../../src/ui/draft/sample-return.js";
import { fallbackPriorOptions, sampleOptionsFrom } from "../../src/ui/draft/setup-wizard.js";
import { ReturnBar } from "../../src/ui/review/ReturnBar.js";
import { HSA_FORM_8889_ANCHOR, WARNING_CODE_TARGETS } from "../../src/ui/shared/review-anchor-registry.js";
import { parseSnapshot, serializeSnapshot } from "../../src/workspace/return-snapshot.js";
import { runProperty } from "../helpers/property-harness.js";

const ADDITIONAL_BOX_CENTS_2025 = { single: 200_000, hoh: 200_000, mfj: 160_000, mfs: 160_000 } as const;
const BASE_STANDARD_2025 = { single: 1_575_000, hoh: 2_362_500, mfj: 3_150_000, mfs: 1_575_000 } as const;

describe("Contextual review editors for federal tax breaks", () => {
  it("Property: Schedule A sales tax election, 2026 90% gambling loss cap, and merge preservation", () => {
    runProperty({
      name: "schedule-a sales tax and gambling loss cap",
      runs: 40,
      baseSeed: 0x5ca1_0001,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        incomeTaxCents: rng.cents(0, 15_000),
        salesTaxCents: rng.cents(0, 15_000),
        winningsCents: rng.cents(1_000, 12_000),
        lossesCents: rng.cents(500, 15_000),
        incomingLossesCents: rng.cents(0, 2_000),
      }),
      check: ({ taxYear, incomeTaxCents, salesTaxCents, winningsCents, lossesCents, incomingLossesCents }) => {
        const base: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 12_000_000, box2FedWithheldCents: 2_000_000 }],
          formW2Gs: [{ id: "g1", payerName: "Casino", box1GrossWinningsCents: winningsCents, box4FederalWithholdingCents: 0 }],
          form1099Ints: [],
          form1099Divs: [],
          form1099Rs: [],
          form1099Necs: [],
          form1099Miscs: [],
          capitalLots: [],
        };
        const updated: TaxReturnInputDraft = {
          ...base,
          scheduleA: {
            stateAndLocalTaxesCents: incomeTaxCents,
            stateAndLocalGeneralSalesTaxCents: salesTaxCents,
            mortgageInterestCents: 0,
            charitableCashCents: 2_500_000,
            charitableNonCashCents: 0,
            medicalExpensesCents: 0,
            gamblingLossesCents: lossesCents,
            otherItemizedCents: 0,
          },
        };
        const result = calculateReturn(TaxReturnInputSchema.parse(updated));
        const expectedElection = salesTaxCents > incomeTaxCents ? "sales" : "income";
        const ninetyPct = Math.round((lossesCents * 9) / 10);
        const expectedGambling = Math.min(lossesCents, winningsCents, taxYear >= 2026 ? ninetyPct : lossesCents);

        expect(result.federal.scheduleA?.saltElection).toBe(expectedElection);
        expect(result.federal.scheduleA?.gamblingLossesCents).toBe(expectedGambling);

        const merged = mergeIngestBatch(
          { taxInput: updated, audit: [], importWarnings: [], totalCostUsd: 0 },
          {
            taxInput: {
              ...base,
              scheduleA: {
                stateAndLocalTaxesCents: 0,
                mortgageInterestCents: 0,
                charitableCashCents: 100_00,
                charitableNonCashCents: 0,
                medicalExpensesCents: 0,
                gamblingLossesCents: incomingLossesCents,
                otherItemizedCents: 0,
              },
            },
          },
        );
        expect(merged.taxInput.scheduleA?.gamblingLossesCents).toBe(lossesCents + incomingLossesCents);
      },
    });
  });

  it("routes all Form 8889 HSA warnings to HSA_FORM_8889_ANCHOR and applies the last-month rule", () => {
    expect(WARNING_CODE_TARGETS.FORM_5329_PART_VII_HSA).toBe(HSA_FORM_8889_ANCHOR);
    expect(WARNING_CODE_TARGETS.FORM_8889_HSA_DETAILS).toBe(HSA_FORM_8889_ANCHOR);
    expect(WARNING_CODE_TARGETS.HSA_EXCESS_CONTRIBUTION).toBe(HSA_FORM_8889_ANCHOR);

    const base = createBlankReturnInput({ taxYear: 2025, filingStatus: "mfj", state: "none", roundingMode: "cents" });
    const withHsa: TaxReturnInputDraft = {
      ...base,
      hsa: {
        coverage: "self",
        directContributionsCents: 430_000,
        age55OrOlder: false,
        eligibleMonths: 3,
        lastMonthRule: true,
        lastMonthRuleFailureCents: 50_000,
      },
    };
    const result = calculateReturn(TaxReturnInputSchema.parse(withHsa));
    expect(result.federal.hsa?.primary.effectiveEligibleMonths).toBe(12);
    expect(result.federal.hsa?.deductionCents).toBe(430_000);
    expect(result.federal.hsa?.part3AdditionalTaxCents).toBe(5_000);
  });

  it("computes QSBS 10x aggregate basis cap", () => {
    const lot = {
      id: "lot-1",
      description: "Startup Inc",
      broker: "Carta",
      dateAcquired: "2018-03-01",
      dateSold: "2025-06-15",
      proceedsCents: 1_500_000_000,
      costBasisCents: 150_000_000,
      source: "1099-b" as const,
      term: "long" as const,
      covered: true,
      isQsbs: true,
      qsbsIssuer: "Startup Inc",
      qsbsAggregateBasisCents: 150_000_000,
    };
    const input: TaxReturnInputDraft = {
      ...createBlankReturnInput({ taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents" }),
      capitalLots: [lot],
    };
    const result = calculateReturn(TaxReturnInputSchema.parse(input));
    const realizedGain = 1_500_000_000 - 150_000_000;
    const tenTimesBasis = 150_000_000 * 10;
    expect(result.federal.qsbs?.totalExcludedGainCents).toBe(Math.min(realizedGain, Math.max(1_000_000_000, tenTimesBasis)));
  });

  it("Property: Qualifying surviving spouse and blindness status match IRC 2(a) and IRC 63(f)(2)", async () => {
    runProperty({
      name: "blindness and qss standard deduction oracle",
      runs: 40,
      baseSeed: 0x63f2_0001,
      generate: (rng) => ({
        filingStatus: rng.pick(FILING_STATUSES),
        qss: rng.bool(0.4),
        primaryBlind: rng.bool(0.5),
        spouseBlind: rng.bool(0.5),
      }),
      check: ({ filingStatus, qss, primaryBlind, spouseBlind }) => {
        const effectiveQss = filingStatus === "mfj" && qss;
        const includesSpouse = filingStatus === "mfj" && !effectiveQss;
        const input: TaxReturnInputDraft = {
          ...createBlankReturnInput({
            taxYear: 2025,
            filingStatus,
            state: "none",
            roundingMode: "cents",
            qualifyingSurvivingSpouse: effectiveQss ? true : undefined,
          }),
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_000_000 }],
          ...(primaryBlind ? { primaryBlind: true } : {}),
          ...(spouseBlind ? { spouseBlind: true } : {}),
        };
        const result = calculateReturn(TaxReturnInputSchema.parse(input));
        const blindBoxes = (primaryBlind ? 1 : 0) + (includesSpouse && spouseBlind ? 1 : 0);
        const expectedStd = BASE_STANDARD_2025[filingStatus] + blindBoxes * ADDITIONAL_BOX_CENTS_2025[filingStatus];
        expect(result.federal.deductionUsed).toBe("standard");
        expect(result.federal.deductionCents).toBe(expectedStd);

        const barHtml = renderToStaticMarkup(
          createElement(ReturnBar, {
            taxYear: 2025,
            filingStatus,
            state: "none",
            roundingMode: "cents",
            qualifyingSurvivingSpouse: effectiveQss ? true : undefined,
            loading: false,
            hasReturn: true,
            exportMode: "ready",
            busy: null,
            onOptionsChange: () => undefined,
            onExport: () => undefined,
            onExport8949: () => undefined,
          }),
        );
        expect(barHtml.includes("return-bar-qss-checkbox")).toBe(filingStatus === "mfj");
      },
    });

    const qssOptions = {
      taxYear: 2025 as const,
      filingStatus: "mfj" as const,
      state: "NC" as const,
      roundingMode: "cents" as const,
      qualifyingSurvivingSpouse: true,
    };
    const qssInput = createBlankReturnInput(qssOptions);
    expect(qssInput.qualifyingSurvivingSpouse).toBe(true);
    expect(optionsFromInput(qssInput, qssOptions).qualifyingSurvivingSpouse).toBe(true);
    expect(sampleFor({ ...qssOptions, filingStatus: "single" }).qualifyingSurvivingSpouse).toBeUndefined();
    expect(sampleOptionsFrom({ ...qssOptions, filingStatus: "single" }).qualifyingSurvivingSpouse).toBeUndefined();
    expect(fallbackPriorOptions({ ...qssOptions, filingStatus: "hoh" }).qualifyingSurvivingSpouse).toBeUndefined();

    const rawSnapshot = await serializeSnapshot({
      options: qssOptions,
      taxInput: TaxReturnInputSchema.parse(qssInput),
      confirmations: {},
      importWarnings: [],
    });
    expect(rawSnapshot.ok).toBe(true);
    if (!rawSnapshot.ok) return;
    const parsedSnapshot = await parseSnapshot(rawSnapshot.value);
    expect(parsedSnapshot.ok).toBe(true);
    if (parsedSnapshot.ok) {
      expect(parsedSnapshot.value.options.qualifyingSurvivingSpouse).toBe(true);
    }
  });
});
