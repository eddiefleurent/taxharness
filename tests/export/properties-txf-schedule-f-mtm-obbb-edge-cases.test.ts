import { describe, expect, it } from "vitest";
import { buildTxfUnexportedManifest } from "../../src/export/federal/txf-unexported.js";
import { buildFilingPlan, describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function findFieldCents(items: readonly { label: string; amountCents?: number }[] | undefined, label: string): number | undefined {
  return items?.find((item) => item.label === label)?.amountCents;
}

function roundWholeDollarCents(cents: number): number {
  const sign = cents < 0 ? -1 : 1;
  return sign * Math.floor((Math.abs(cents) + 50) / 100) * 100;
}

function baseW2Draft(taxYear: TaxYear, filingStatus: FilingStatus, wagesCents = 60_000_00): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state: "none",
    w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Corp", box1WagesCents: wagesCents, box2FedWithheldCents: 6_000_00 }],
  };
}

describe("TXF manifest and Filing Plan edge cases for Schedule F, Trader MTM, and OBBBA", () => {
  it("reconciles split trader MTM lot from prior-year wash-sale rollover in whole-dollar mode", () => {
    const draft: TaxReturnInputDraft = {
      ...baseW2Draft(2025, "single"),
      roundingMode: "wholeDollar",
      capitalLots: [
        {
          id: "mtm-split",
          owner: "primary",
          source: "1099-b",
          broker: "Interactive Brokers",
          description: "SPY",
          symbol: "SPY",
          quantity: 2,
          dateAcquired: "2024-12-20",
          dateSold: "2025-06-15",
          proceedsCents: 100_60,
          costBasisCents: 80_00,
          term: "short",
          covered: true,
          reportedOn1099B: true,
          isMarkToMarket: true,
        },
      ],
      carryoverLedger: {
        version: 1,
        sourceYear: 2024,
        provenance: "calculated",
        reviewed: true,
        expectedDocuments: [],
        warnings: [],
        entries: [
          {
            kind: "wash",
            originYear: 2024,
            provenance: "calculated",
            amountCents: 10_00,
            wash: {
              acquisitionId: "acq-1",
              lossLotId: "loss-2024-1",
              securityKey: "SPY",
              microShares: 1_000_000,
              tackedAcquiredDate: "2024-11-15",
              replacementAcquiredDate: "2024-12-20",
            },
          },
        ],
      },
      traderMtm: { hasSection475Election: true, electionDate: "2025-01-01", adjustments: [] },
    };
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    expect(result.federal.traderMtm?.entries).toHaveLength(2);
    expect(result.federal.traderMtm?.totalProceedsCents).toBe(100_00);
    expect(result.federal.traderMtm?.totalCostBasisCents).toBe(80_00);
    expect(result.federal.traderMtm?.netOrdinaryGainLossCents).toBe(20_00);

    const manifest = buildTxfUnexportedManifest(parsed, result);
    expect(manifest.traderMtm.entryCount).toBe(2);
    expect(manifest.traderMtm.totalProceedsCents).toBe(100_00);
    expect(manifest.traderMtm.totalCostBasisCents).toBe(80_00);
    expect(manifest.traderMtm.netOrdinaryGainLossCents).toBe(20_00);

    const txf = exportTxf(parsed, result);
    expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();
  });

  it("property: partial wash-sale rollover splitting an MTM lot reconciles per-piece whole-dollar rounding", () => {
    runProperty({
      name: "Split trader MTM wash-sale rollover whole-dollar rounding oracle",
      runs: 40,
      baseSeed: 20260410,
      generate: (rng) => {
        const pieceProceedsCents = rng.int(10, 500) * 100 + rng.pick([30, 40, 60, 70] as const);
        const pieceBasisCents = rng.int(10, 500) * 100 + rng.pick([25, 35, 65, 75] as const);
        const draft: TaxReturnInputDraft = {
          ...baseW2Draft(2025, "single"),
          roundingMode: "wholeDollar",
          capitalLots: [
            {
              id: "mtm-prop-split",
              owner: "primary",
              source: "1099-b",
              broker: "Interactive Brokers",
              description: "QQQ",
              symbol: "QQQ",
              quantity: 2,
              dateAcquired: "2024-12-18",
              dateSold: "2025-07-10",
              proceedsCents: pieceProceedsCents * 2,
              costBasisCents: pieceBasisCents * 2,
              term: "short",
              covered: true,
              reportedOn1099B: true,
              isMarkToMarket: true,
            },
          ],
          carryoverLedger: {
            version: 1,
            sourceYear: 2024,
            provenance: "calculated",
            reviewed: true,
            expectedDocuments: [],
            warnings: [],
            entries: [
              {
                kind: "wash",
                originYear: 2024,
                provenance: "calculated",
                amountCents: 5_00,
                wash: {
                  acquisitionId: "acq-prop-1",
                  lossLotId: "loss-prop-1",
                  securityKey: "QQQ",
                  microShares: 1_000_000,
                  tackedAcquiredDate: "2024-11-20",
                  replacementAcquiredDate: "2024-12-18",
                },
              },
            ],
          },
          traderMtm: { hasSection475Election: true, electionDate: "2025-01-01", adjustments: [] },
        };
        return { draft, pieceProceedsCents, pieceBasisCents };
      },
      check: ({ draft, pieceProceedsCents, pieceBasisCents }) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const oracleProceeds = roundWholeDollarCents(pieceProceedsCents) * 2;
        const oracleBasis = roundWholeDollarCents(pieceBasisCents) * 2;
        const oracleNet = oracleProceeds - oracleBasis;

        const manifestWithResult = buildTxfUnexportedManifest(parsed, result);
        const manifestDraftOnly = buildTxfUnexportedManifest(parsed);
        expect(manifestWithResult.traderMtm.entryCount).toBe(2);
        expect(manifestWithResult.traderMtm.totalProceedsCents).toBe(oracleProceeds);
        expect(manifestWithResult.traderMtm.totalCostBasisCents).toBe(oracleBasis);
        expect(manifestWithResult.traderMtm.netOrdinaryGainLossCents).toBe(oracleNet);
        expect(manifestDraftOnly.traderMtm).toEqual(manifestWithResult.traderMtm);

        const txf = exportTxf(parsed, result);
        expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();
      },
    });
  });

  it("reconciles MFS return with active Section 475(f) election and spouse-tagged MTM lot", () => {
    const spouseOnlyDraft: TaxReturnInputDraft = {
      ...baseW2Draft(2025, "mfs"),
      capitalLots: [
        {
          id: "mtm-spouse-only",
          owner: "spouse",
          source: "1099-b",
          broker: "Interactive Brokers",
          description: "SPY MTM",
          dateAcquired: "2025-02-01",
          dateSold: "2025-06-15",
          proceedsCents: 80_000_00,
          costBasisCents: 100_000_00,
          term: "short",
          covered: true,
          reportedOn1099B: true,
          isMarkToMarket: true,
        },
      ],
      traderMtm: { hasSection475Election: true, electionDate: "2025-01-01", adjustments: [] },
    };
    const parsedSpouseOnly = TaxReturnInputSchema.parse(spouseOnlyDraft);
    const resSpouseOnly = calculateReturn(spouseOnlyDraft);
    expect(resSpouseOnly.federal.traderMtm?.entries).toHaveLength(0);
    expect(resSpouseOnly.federal.traderMtm?.netOrdinaryGainLossCents).toBe(0);
    expect(buildTxfUnexportedManifest(parsedSpouseOnly, resSpouseOnly).traderMtm.active).toBe(false);
    expect(() => reconcileTxfExport(parsedSpouseOnly, resSpouseOnly, exportTxf(parsedSpouseOnly, resSpouseOnly))).not.toThrow();

    const mixedOwnerDraft: TaxReturnInputDraft = {
      ...spouseOnlyDraft,
      capitalLots: [
        ...(spouseOnlyDraft.capitalLots ?? []),
        {
          id: "mtm-primary",
          owner: "primary",
          source: "1099-b",
          broker: "Interactive Brokers",
          description: "QQQ MTM",
          dateAcquired: "2025-03-01",
          dateSold: "2025-07-01",
          proceedsCents: 45_000_00,
          costBasisCents: 50_000_00,
          term: "short",
          covered: true,
          reportedOn1099B: true,
          isMarkToMarket: true,
        },
      ],
    };
    const parsedMixed = TaxReturnInputSchema.parse(mixedOwnerDraft);
    const resMixed = calculateReturn(mixedOwnerDraft);
    expect(resMixed.federal.traderMtm?.entries).toHaveLength(1);
    expect(resMixed.federal.traderMtm?.netOrdinaryGainLossCents).toBe(-5_000_00);
    expect(buildTxfUnexportedManifest(parsedMixed, resMixed).traderMtm.netOrdinaryGainLossCents).toBe(-5_000_00);
    expect(() => reconcileTxfExport(parsedMixed, resMixed, exportTxf(parsedMixed, resMixed))).not.toThrow();
  });

  it("distinguishes qualifying inputs from post-phaseout Schedule 1-A deductions in TXF notices", () => {
    const draft: TaxReturnInputDraft = {
      ...baseW2Draft(2025, "single", 151_500_00),
      obbbDeductions: { qualifiedTipsCents: 5_000_00, qualifiedOvertimeCents: 4_000_00, qualifiedAutoLoanInterestCents: 3_000_00 },
    };
    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    expect(result.federal.obbbDeductions?.tipsDeductionCents).toBe(4_900_00);
    expect(result.federal.obbbDeductions?.overtimeDeductionCents).toBe(3_900_00);
    expect(result.federal.obbbDeductions?.autoLoanInterestDeductionCents).toBe(0);

    const coverage = describeTxfCoverage(draft, result);
    const s1a = coverage.unexportedItems?.find((item) => item.key === "schedule-1-a");
    if (!s1a) throw new Error("Expected schedule-1-a unexported item");
    expect(s1a.amountCents).toBe(8_800_00);
    expect(s1a.notice).toContain("expected deduction $4,900.00 (from $5,000.00 qualified tips)");
    expect(s1a.notice).toContain("expected deduction $3,900.00 (from $4,000.00 qualified overtime)");
    expect(s1a.notice).toContain("enter the qualifying amounts from your records (not the post-phaseout deductions)");
    expect(s1a.notice).not.toContain("qualified tips $4,900.00");
    expect(s1a.notice).not.toContain("qualified overtime $3,900.00");

    const draftOnlyCoverage = describeTxfCoverage(draft);
    expect(draftOnlyCoverage.unexportedItems?.find((item) => item.key === "schedule-1-a")).toEqual(s1a);
  });

  it("surfaces accrual Schedule F Part III sales and inventory lines in Filing Plan", () => {
    const draft: TaxReturnInputDraft = {
      ...baseW2Draft(2025, "single"),
      scheduleF: {
        owner: "primary",
        accountingMethod: "accrual",
        accrualPartIII: {
          salesCents: 100_000_00,
          beginningInventoryCents: 10_000_00,
          costOfPurchasesCents: 30_000_00,
          endingInventoryCents: 15_000_00,
        },
        otherFarmExpensesCents: 20_000_00,
      },
    };
    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    expect(result.federal.scheduleF?.line9GrossIncomeCents).toBe(75_000_00);
    expect(result.federal.scheduleF?.line34NetFarmProfitCents).toBe(55_000_00);

    const plan = buildFilingPlan(draft, result);
    const sfSection = plan.sections.find((section) => section.id === "schedule_f");
    expect(sfSection?.present).toBe(true);
    expect(findFieldCents(sfSection?.items, "Schedule F Part III sales (Line 37)")).toBe(100_000_00);
    expect(findFieldCents(sfSection?.items, "Schedule F Part III beginning inventory (Line 45)")).toBe(10_000_00);
    expect(findFieldCents(sfSection?.items, "Schedule F Part III cost of livestock/products purchased (Line 46)")).toBe(30_000_00);
    expect(findFieldCents(sfSection?.items, "Schedule F Part III ending inventory (Line 48)")).toBe(15_000_00);
    expect(findFieldCents(sfSection?.items, "Schedule F Part III cost of products sold (Line 49)")).toBe(25_000_00);
    expect(findFieldCents(sfSection?.items, "Schedule F gross farm income (Line 9)")).toBe(75_000_00);
    expect(findFieldCents(sfSection?.items, "Schedule F total farm expenses (Line 33)")).toBe(20_000_00);
    expect(findFieldCents(sfSection?.items, "Schedule F net farm profit/(loss) (Line 34)")).toBe(55_000_00);
    expect(findFieldCents(sfSection?.items, "Schedule F sales of raised livestock/produce (Line 2)")).toBeUndefined();
  });

  it("property: accrual Schedule F Part III fields and totals match independent oracle in Filing Plan", () => {
    runProperty({
      name: "Accrual Schedule F Part III Filing Plan oracle",
      runs: 40,
      baseSeed: 20260411,
      generate: (rng) => {
        const salesCents = rng.cents(20_000, 150_000);
        const coopCents = rng.cents(0, 5_000);
        const agCents = rng.cents(0, 5_000);
        const cropInsCents = rng.cents(0, 4_000);
        const customHireCents = rng.cents(0, 3_000);
        const otherIncomeCents = rng.cents(0, 3_000);
        const beginInvCents = rng.cents(1_000, 20_000);
        const purchasesCents = rng.cents(1_000, 40_000);
        const endInvCents = rng.cents(1_000, 25_000);
        const otherExpensesCents = rng.cents(5_000, 40_000);
        const draft: TaxReturnInputDraft = {
          ...baseW2Draft(2025, rng.pick(["single", "mfj"] as const)),
          scheduleF: {
            owner: "primary",
            accountingMethod: "accrual",
            accrualPartIII: {
              salesCents,
              cooperativeDistributionsTaxableCents: coopCents,
              agProgramPaymentsTaxableCents: agCents,
              cropInsuranceProceedsCents: cropInsCents,
              customHireIncomeCents: customHireCents,
              otherIncomeCents,
              beginningInventoryCents: beginInvCents,
              costOfPurchasesCents: purchasesCents,
              endingInventoryCents: endInvCents,
            },
            otherFarmExpensesCents: otherExpensesCents,
          },
        };
        return {
          draft,
          salesCents,
          coopCents,
          agCents,
          cropInsCents,
          customHireCents,
          otherIncomeCents,
          beginInvCents,
          purchasesCents,
          endInvCents,
          otherExpensesCents,
        };
      },
      check: (tc) => {
        const result = calculateReturn(tc.draft);
        const subtotal = tc.salesCents + tc.coopCents + tc.agCents + tc.cropInsCents + tc.customHireCents + tc.otherIncomeCents;
        const cogs = tc.beginInvCents + tc.purchasesCents - tc.endInvCents;
        const gross = subtotal - cogs;
        const net = gross - tc.otherExpensesCents;

        const plan = buildFilingPlan(tc.draft, result);
        const sfSection = plan.sections.find((s) => s.id === "schedule_f");
        expect(sfSection?.present).toBe(true);
        expect(findFieldCents(sfSection?.items, "Schedule F Part III sales (Line 37)")).toBe(tc.salesCents);
        expect(findFieldCents(sfSection?.items, "Schedule F Part III beginning inventory (Line 45)")).toBe(tc.beginInvCents);
        expect(findFieldCents(sfSection?.items, "Schedule F Part III cost of livestock/products purchased (Line 46)")).toBe(
          tc.purchasesCents,
        );
        expect(findFieldCents(sfSection?.items, "Schedule F Part III ending inventory (Line 48)")).toBe(tc.endInvCents);
        if (cogs !== 0) {
          expect(findFieldCents(sfSection?.items, "Schedule F Part III cost of products sold (Line 49)")).toBe(cogs);
        }
        expect(findFieldCents(sfSection?.items, "Schedule F gross farm income (Line 9)")).toBe(gross);
        expect(findFieldCents(sfSection?.items, "Schedule F total farm expenses (Line 33)")).toBe(tc.otherExpensesCents);
        expect(findFieldCents(sfSection?.items, "Schedule F net farm profit/(loss) (Line 34)")).toBe(net);
      },
    });
  });

  it("matches calculated Line 12f and Schedule 1-A notices in draft-only describeTxfCoverage", () => {
    const standardScheduleACharityDraft: TaxReturnInputDraft = {
      ...baseW2Draft(2026, "single", 70_000_00),
      scheduleA: { charitableCashCents: 900_00 },
    };
    const standardResult = calculateReturn(standardScheduleACharityDraft);
    expect(standardResult.federal.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(900_00);
    const standardWithResult = describeTxfCoverage(standardScheduleACharityDraft, standardResult);
    const standardDraftOnly = describeTxfCoverage(standardScheduleACharityDraft);
    expect(standardDraftOnly.unexportedItems?.find((i) => i.key === "non-itemizer-charitable")?.amountCents).toBe(900_00);
    expect(standardDraftOnly.manualEntryNotices.some((n) => n.includes("Line 12f"))).toBe(true);
    expect(standardDraftOnly.unexportedItems).toEqual(standardWithResult.unexportedItems);

    const itemizerDraft: TaxReturnInputDraft = {
      ...baseW2Draft(2026, "single", 120_000_00),
      scheduleA: { mortgageInterestCents: 25_000_00, charitableCashCents: 900_00 },
      obbbDeductions: { nonItemizerCharitableCashCents: 900_00 },
    };
    const itemizerResult = calculateReturn(itemizerDraft);
    expect(itemizerResult.federal.deductionUsed).toBe("itemized");
    expect(itemizerResult.federal.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(0);
    const itemizerWithResult = describeTxfCoverage(itemizerDraft, itemizerResult);
    const itemizerDraftOnly = describeTxfCoverage(itemizerDraft);
    expect(itemizerDraftOnly.unexportedItems?.find((i) => i.key === "non-itemizer-charitable")).toBeUndefined();
    expect(itemizerDraftOnly.manualEntryNotices.some((n) => n.includes("Line 12f"))).toBe(false);
    expect(itemizerDraftOnly.unexportedItems).toEqual(itemizerWithResult.unexportedItems);
  });

  it("property: draft-only describeTxfCoverage matches calculated OBBBA notices across standard, itemizer, and phaseout regimes", () => {
    runProperty({
      name: "Draft-only vs calculated OBBBA TXF coverage parity",
      runs: 50,
      baseSeed: 20260412,
      generate: (rng) => {
        const filingStatus = rng.pick(["single", "mfj", "mfs", "hoh"] as const);
        const wagesCents = rng.pick([60_000_00, 120_000_00, 165_000_00, 315_000_00] as const);
        const itemize = rng.bool(0.35);
        const charityOnScheduleAOnly = rng.bool(0.5);
        const charityCents = rng.cents(0, 2_500);
        const tipsCents = rng.cents(0, 6_000);
        const overtimeCents = rng.cents(0, 6_000);
        const spouseOvertimeCents = rng.cents(0, 4_000);
        const autoCents = rng.cents(0, 5_000);
        const draft: TaxReturnInputDraft = {
          ...baseW2Draft(2026, filingStatus, wagesCents),
          primaryAge: rng.pick([45, 67] as const),
          spouseAge: rng.pick([45, 67] as const),
          ...(itemize || charityOnScheduleAOnly
            ? {
                scheduleA: {
                  ...(itemize ? { mortgageInterestCents: 45_000_00 } : {}),
                  ...(charityOnScheduleAOnly ? { charitableCashCents: charityCents } : {}),
                },
              }
            : {}),
          obbbDeductions: {
            qualifiedTipsCents: tipsCents,
            qualifiedOvertimeCents: overtimeCents,
            spouseQualifiedOvertimeCents: spouseOvertimeCents,
            qualifiedAutoLoanInterestCents: autoCents,
            ...(charityOnScheduleAOnly ? {} : { nonItemizerCharitableCashCents: charityCents }),
          },
        };
        return { draft };
      },
      check: ({ draft }) => {
        const result = calculateReturn(draft);
        const withResult = describeTxfCoverage(draft, result);
        const draftOnly = describeTxfCoverage(draft);
        const s1aWith = withResult.unexportedItems?.find((i) => i.key === "schedule-1-a");
        const s1aDraft = draftOnly.unexportedItems?.find((i) => i.key === "schedule-1-a");
        const charityWith = withResult.unexportedItems?.find((i) => i.key === "non-itemizer-charitable");
        const charityDraft = draftOnly.unexportedItems?.find((i) => i.key === "non-itemizer-charitable");
        expect(s1aDraft).toEqual(s1aWith);
        expect(charityDraft).toEqual(charityWith);
      },
    });
  });
});
