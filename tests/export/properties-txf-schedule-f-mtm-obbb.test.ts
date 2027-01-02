import { describe, expect, it } from "vitest";
import { buildTxfUnexportedManifest } from "../../src/export/federal/txf-unexported.js";
import { buildFilingPlan, describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { ExportReconciliationError, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { txfManualSteps } from "../../src/ui/shared/return-guide.js";
import { runProperty } from "../helpers/property-harness.js";

const OBBB_YEARS: readonly TaxYear[] = [2025, 2026];
const STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];

function findFieldCents(items: readonly { label: string; amountCents?: number }[] | undefined, label: string): number | undefined {
  return items?.find((item) => item.label === label)?.amountCents;
}

function baseW2Draft(taxYear: TaxYear, filingStatus: FilingStatus, wagesCents = 60_000_00): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state: "none",
    w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Corp", box1WagesCents: wagesCents, box2FedWithheldCents: 6_000_00 }],
  };
}

describe("TXF unexported manifest, reconciliation, and Filing Plan for Schedule F, Trader MTM, and OBBBA", () => {
  it("Case A: surfaces TY2025 Schedule F $30,000 net farm profit in manifest, notices, manual steps, and Filing Plan", () => {
    const draft: TaxReturnInputDraft = {
      ...baseW2Draft(2025, "single"),
      scheduleF: { owner: "primary", raisedProductsSalesCents: 50_000_00, otherFarmExpensesCents: 20_000_00 },
    };
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    expect(result.federal.scheduleF?.line34NetFarmProfitCents).toBe(30_000_00);

    const manifest = buildTxfUnexportedManifest(parsed, result);
    expect(manifest.scheduleF.active).toBe(true);
    expect(manifest.scheduleF.grossIncomeCents).toBe(50_000_00);
    expect(manifest.scheduleF.totalExpensesCents).toBe(20_000_00);
    expect(manifest.scheduleF.netFarmProfitCents).toBe(30_000_00);
    const sfItem = manifest.items.find((item) => item.key === "schedule-f");
    expect(sfItem?.amountCents).toBe(30_000_00);
    expect(sfItem?.notice).toContain("$50,000.00");
    expect(sfItem?.notice).toContain("$20,000.00");
    expect(sfItem?.notice).toContain("$30,000.00");

    const coverage = describeTxfCoverage(draft, result);
    expect(coverage.unexportedItems?.some((item) => item.key === "schedule-f")).toBe(true);
    expect(coverage.manualEntryNotices.some((n) => n.includes("Schedule F"))).toBe(true);

    const manualSteps = txfManualSteps(draft, result, coverage);
    expect(manualSteps.some((step) => step.key === "schedule-f")).toBe(true);

    const plan = buildFilingPlan(draft, result);
    const sfSection = plan.sections.find((section) => section.id === "schedule_f");
    expect(sfSection?.present).toBe(true);
    expect(findFieldCents(sfSection?.items, "Schedule F sales of raised livestock/produce (Line 2)")).toBe(50_000_00);
    expect(findFieldCents(sfSection?.items, "Schedule F gross farm income (Line 9)")).toBe(50_000_00);
    expect(findFieldCents(sfSection?.items, "Schedule F total farm expenses (Line 33)")).toBe(20_000_00);
    expect(findFieldCents(sfSection?.items, "Schedule F net farm profit/(loss) (Line 34)")).toBe(30_000_00);

    const txf = exportTxf(parsed, result);
    expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

    const tampered = {
      ...result,
      federal: {
        ...result.federal,
        scheduleF: result.federal.scheduleF
          ? { ...result.federal.scheduleF, line34NetFarmProfitCents: result.federal.scheduleF.line34NetFarmProfitCents + 100 }
          : undefined,
      },
    };
    let caught: unknown;
    try {
      reconcileTxfExport(parsed, tampered, txf);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ExportReconciliationError);
    if (!(caught instanceof ExportReconciliationError)) throw new Error("Expected ExportReconciliationError");
    expect(caught.issues.some((i) => i.code === "unexported_schedule_f_net_mismatch")).toBe(true);
  });

  it("Case B: excludes MTM lots from Form 8949 TXF records and surfaces -$20,000 Form 4797 Part II MTM loss", () => {
    const draft: TaxReturnInputDraft = {
      ...baseW2Draft(2025, "single"),
      capitalLots: [
        {
          id: "mtm-1",
          owner: "primary",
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
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    expect(result.federal.traderMtm?.netOrdinaryGainLossCents).toBe(-20_000_00);

    const txf = exportTxf(parsed, result);
    expect(txf).not.toContain("N321");
    expect(txf).not.toContain("N323");
    expect(txf).not.toContain("N711");
    expect(txf).not.toContain("N713");

    const coverage = describeTxfCoverage(draft, result);
    expect(coverage.categories).not.toContain("form_8949");
    const mtmItem = coverage.unexportedItems?.find((item) => item.key === "form-4797-trader-mtm");
    expect(mtmItem?.amountCents).toBe(-20_000_00);
    expect(coverage.manualEntryNotices.some((n) => n.includes("Form 4797 Part II"))).toBe(true);

    const plan = buildFilingPlan(draft, result);
    const mtmSection = plan.sections.find((section) => section.id === "form_4797_trader_mtm");
    expect(mtmSection?.present).toBe(true);
    expect(findFieldCents(mtmSection?.items, "Form 4797 Part II MTM proceeds")).toBe(80_000_00);
    expect(findFieldCents(mtmSection?.items, "Form 4797 Part II MTM cost basis")).toBe(100_000_00);
    expect(findFieldCents(mtmSection?.items, "Form 4797 Part II Line 10 net ordinary gain/(loss)")).toBe(-20_000_00);

    expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

    const tampered = {
      ...result,
      federal: {
        ...result.federal,
        traderMtm: result.federal.traderMtm
          ? { ...result.federal.traderMtm, netOrdinaryGainLossCents: result.federal.traderMtm.netOrdinaryGainLossCents + 100 }
          : undefined,
      },
    };
    let caught: unknown;
    try {
      reconcileTxfExport(parsed, tampered, txf);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ExportReconciliationError);
    if (!(caught instanceof ExportReconciliationError)) throw new Error("Expected ExportReconciliationError");
    expect(caught.issues.some((i) => i.code === "unexported_trader_mtm_net_mismatch")).toBe(true);
  });

  it("Case C: surfaces TY2026 OBBBA Schedule 1-A parts and Line 12f charitable deduction separately", () => {
    const draft: TaxReturnInputDraft = {
      ...baseW2Draft(2026, "single", 55_000_00),
      primaryAge: 67,
      obbbDeductions: {
        qualifiedTipsCents: 4_000_00,
        qualifiedOvertimeCents: 3_000_00,
        qualifiedAutoLoanInterestCents: 2_500_00,
        nonItemizerCharitableCashCents: 900_00,
      },
    };
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    const o = result.federal.obbbDeductions;
    expect(o?.tipsDeductionCents).toBe(4_000_00);
    expect(o?.overtimeDeductionCents).toBe(3_000_00);
    expect(o?.autoLoanInterestDeductionCents).toBe(2_500_00);
    expect(o?.seniorDeductionCents).toBe(6_000_00);
    expect(o?.nonItemizerCharitableDeductionCents).toBe(900_00);

    const expectedS1a = 4_000_00 + 3_000_00 + 2_500_00 + 6_000_00;
    const coverage = describeTxfCoverage(draft, result);
    const s1aItem = coverage.unexportedItems?.find((item) => item.key === "schedule-1-a");
    const charityItem = coverage.unexportedItems?.find((item) => item.key === "non-itemizer-charitable");
    expect(s1aItem?.amountCents).toBe(expectedS1a);
    expect(charityItem?.amountCents).toBe(900_00);
    expect(coverage.manualEntryNotices.some((n) => n.includes("Schedule 1-A"))).toBe(true);
    expect(coverage.manualEntryNotices.some((n) => n.includes("Line 12f"))).toBe(true);

    const draftOnlyCoverage = describeTxfCoverage(draft);
    expect(draftOnlyCoverage.unexportedItems?.find((item) => item.key === "schedule-1-a")?.amountCents).toBe(expectedS1a);
    expect(draftOnlyCoverage.unexportedItems?.find((item) => item.key === "non-itemizer-charitable")?.amountCents).toBe(900_00);

    const plan = buildFilingPlan(draft, result);
    const dedSection = plan.sections.find((section) => section.id === "deductions");
    expect(findFieldCents(dedSection?.items, "Schedule 1-A additional deductions")).toBeUndefined();
    expect(findFieldCents(dedSection?.items, "Schedule 1-A Part II qualified tips deduction")).toBe(4_000_00);
    expect(findFieldCents(dedSection?.items, "Schedule 1-A Part III qualified overtime deduction")).toBe(3_000_00);
    expect(findFieldCents(dedSection?.items, "Schedule 1-A Part IV qualified auto loan interest deduction")).toBe(2_500_00);
    expect(findFieldCents(dedSection?.items, "Schedule 1-A Part V senior deduction (age 65+)")).toBe(6_000_00);
    expect(findFieldCents(dedSection?.items, "Non-itemizer charitable deduction (Form 1040 Line 12f)")).toBe(900_00);

    const txf = exportTxf(parsed, result);
    expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

    const tampered = { ...result, federal: { ...result.federal, obbbDeductionsCents: result.federal.obbbDeductionsCents + 100 } };
    let caught: unknown;
    try {
      reconcileTxfExport(parsed, tampered, txf);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ExportReconciliationError);
    if (!(caught instanceof ExportReconciliationError)) throw new Error("Expected ExportReconciliationError");
    expect(caught.issues.some((i) => i.code === "unexported_obbb_total_mismatch")).toBe(true);
  });

  it("property: Schedule F cash/accrual, conservation cap, and ownership match independent oracle across manifest and Filing Plan", () => {
    runProperty({
      name: "Schedule F manifest, reconciliation, and Filing Plan oracle",
      runs: 60,
      baseSeed: 20260401,
      generate: (rng) => {
        const taxYear = rng.pick(OBBB_YEARS);
        const filingStatus = rng.pick(STATUSES);
        const owner = rng.pick(["primary", "spouse"] as const);
        const resaleSales = rng.cents(0, 15_000);
        const resaleCost = rng.cents(0, 10_000);
        const raisedSales = rng.cents(1_000, 40_000);
        const coop = rng.cents(0, 5_000);
        const ag = rng.cents(0, 5_000);
        const otherIncome = rng.cents(0, 4_000);
        const conservation = rng.cents(0, 12_000);
        const otherExpenses = rng.cents(0, 35_000);
        const draft: TaxReturnInputDraft = {
          ...baseW2Draft(taxYear, filingStatus, 45_000_00),
          scheduleF: {
            owner,
            livestockResaleSalesCents: resaleSales,
            livestockResaleCostCents: resaleCost,
            raisedProductsSalesCents: raisedSales,
            cooperativeDistributionsCents: coop,
            agProgramPaymentsCents: ag,
            otherFarmIncomeCents: otherIncome,
            conservationExpensesCents: conservation,
            otherFarmExpensesCents: otherExpenses,
          },
        };
        return { draft, owner, filingStatus, resaleSales, resaleCost, raisedSales, coop, ag, otherIncome, conservation, otherExpenses };
      },
      check: ({ draft, owner, filingStatus, resaleSales, resaleCost, raisedSales, coop, ag, otherIncome, conservation, otherExpenses }) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const oracleGross = resaleSales - resaleCost + raisedSales + coop + ag + otherIncome;
        const oracleConservationCap = oracleGross > 0 ? Math.floor((oracleGross + 2) / 4) : 0;
        const oracleConservationDed = Math.min(conservation, oracleConservationCap);
        const oracleTotalExpenses = oracleConservationDed + otherExpenses;
        const oracleNet = oracleGross - oracleTotalExpenses;
        const expectedOwner = owner === "spouse" && filingStatus === "mfj" ? "spouse" : "primary";

        const manifestFromResult = buildTxfUnexportedManifest(parsed, result);
        const manifestDraftOnly = buildTxfUnexportedManifest(parsed);
        expect(manifestFromResult.scheduleF.active).toBe(true);
        expect(manifestFromResult.scheduleF.owner).toBe(expectedOwner);
        expect(manifestFromResult.scheduleF.grossIncomeCents).toBe(oracleGross);
        expect(manifestFromResult.scheduleF.totalExpensesCents).toBe(oracleTotalExpenses);
        expect(manifestFromResult.scheduleF.netFarmProfitCents).toBe(oracleNet);
        expect(manifestDraftOnly.scheduleF).toEqual(manifestFromResult.scheduleF);

        const plan = buildFilingPlan(draft, result);
        const sfSection = plan.sections.find((s) => s.id === "schedule_f");
        expect(sfSection?.present).toBe(true);
        expect(findFieldCents(sfSection?.items, "Schedule F gross farm income (Line 9)")).toBe(oracleGross);
        expect(findFieldCents(sfSection?.items, "Schedule F total farm expenses (Line 33)")).toBe(oracleTotalExpenses);
        expect(findFieldCents(sfSection?.items, "Schedule F net farm profit/(loss) (Line 34)")).toBe(oracleNet);
        if (oracleConservationDed > 0) {
          expect(findFieldCents(sfSection?.items, "Schedule F conservation expenses deduction (Line 12)")).toBe(oracleConservationDed);
        }

        const txf = exportTxf(parsed, result);
        expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();
      },
    });
  });

  it("property: Trader MTM lots and adjustments match independent oracle across manifest, TXF exclusion, and Filing Plan", () => {
    runProperty({
      name: "Trader MTM manifest, TXF exclusion, reconciliation, and Filing Plan oracle",
      runs: 60,
      baseSeed: 20260402,
      generate: (rng) => {
        const taxYear = rng.pick(OBBB_YEARS);
        const filingStatus = rng.pick(["single", "mfj"] as const);
        const lotProceeds = rng.cents(5_000, 90_000);
        const lotBasis = rng.cents(5_000, 90_000);
        const hasAdj = rng.bool(0.5);
        const adjProceeds = hasAdj ? rng.cents(1_000, 40_000) : 0;
        const adjBasis = hasAdj ? rng.cents(1_000, 40_000) : 0;
        const draft: TaxReturnInputDraft = {
          ...baseW2Draft(taxYear, filingStatus, 50_000_00),
          capitalLots: [
            {
              id: "mtm-lot",
              owner: "primary",
              source: "1099-b",
              broker: "Interactive Brokers",
              description: "QQQ MTM",
              dateAcquired: `${taxYear}-01-10`,
              dateSold: `${taxYear}-08-20`,
              proceedsCents: lotProceeds,
              costBasisCents: lotBasis,
              term: "short",
              covered: true,
              reportedOn1099B: true,
              isMarkToMarket: true,
            },
          ],
          traderMtm: {
            hasSection475Election: true,
            electionDate: `${taxYear}-01-01`,
            adjustments: hasAdj ? [{ description: "Year-end MTM", proceedsCents: adjProceeds, costBasisCents: adjBasis }] : [],
          },
        };
        return { draft, lotProceeds, lotBasis, adjProceeds, adjBasis };
      },
      check: ({ draft, lotProceeds, lotBasis, adjProceeds, adjBasis }) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const oracleProceeds = lotProceeds + adjProceeds;
        const oracleBasis = lotBasis + adjBasis;
        const oracleNet = oracleProceeds - oracleBasis;

        const manifestFromResult = buildTxfUnexportedManifest(parsed, result);
        const manifestDraftOnly = buildTxfUnexportedManifest(parsed);
        expect(manifestFromResult.traderMtm.active).toBe(true);
        expect(manifestFromResult.traderMtm.totalProceedsCents).toBe(oracleProceeds);
        expect(manifestFromResult.traderMtm.totalCostBasisCents).toBe(oracleBasis);
        expect(manifestFromResult.traderMtm.netOrdinaryGainLossCents).toBe(oracleNet);
        expect(manifestDraftOnly.traderMtm).toEqual(manifestFromResult.traderMtm);

        const txf = exportTxf(parsed, result);
        expect(txf).not.toContain("N321");
        expect(txf).not.toContain("N323");
        expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

        const plan = buildFilingPlan(draft, result);
        const mtmSection = plan.sections.find((s) => s.id === "form_4797_trader_mtm");
        expect(mtmSection?.present).toBe(true);
        expect(findFieldCents(mtmSection?.items, "Form 4797 Part II MTM proceeds")).toBe(oracleProceeds);
        expect(findFieldCents(mtmSection?.items, "Form 4797 Part II MTM cost basis")).toBe(oracleBasis);
        expect(findFieldCents(mtmSection?.items, "Form 4797 Part II Line 10 net ordinary gain/(loss)")).toBe(oracleNet);
      },
    });
  });

  it("property: OBBBA senior age eligibility, MFS exclusion, and partial-draft fallback keys retain Schedule F, MTM, and OBBBA", () => {
    runProperty({
      name: "OBBBA age eligibility and draft fallback key retention",
      runs: 60,
      baseSeed: 20260403,
      generate: (rng) => {
        const taxYear = rng.pick(OBBB_YEARS);
        const filingStatus = rng.pick(STATUSES);
        const primaryAge = rng.pick([40, 65, 70] as const);
        const spouseAge = rng.pick([40, 66] as const);
        const tips = rng.cents(0, 5_000);
        const overtime = rng.cents(0, 5_000);
        const autoInterest = rng.cents(0, 4_000);
        const charity = rng.cents(0, 1_500);
        const draft: TaxReturnInputDraft = {
          ...baseW2Draft(taxYear, filingStatus, 50_000_00),
          primaryAge,
          spouseAge,
          obbbDeductions: {
            qualifiedTipsCents: tips,
            qualifiedOvertimeCents: overtime,
            qualifiedAutoLoanInterestCents: autoInterest,
            nonItemizerCharitableCashCents: charity,
          },
        };
        return { draft, taxYear, filingStatus, primaryAge, spouseAge, tips, overtime, autoInterest, charity };
      },
      check: ({ draft, taxYear, filingStatus, primaryAge, spouseAge, tips, overtime, autoInterest, charity }) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const mfs = filingStatus === "mfs";
        const mfj = filingStatus === "mfj";
        const eligibleSeniors = mfs ? 0 : (primaryAge >= 65 ? 1 : 0) + (mfj && spouseAge >= 65 ? 1 : 0);
        const oracleSenior = eligibleSeniors * 6_000_00;
        const oracleTips = mfs ? 0 : tips;
        const oracleOvertime = mfs ? 0 : overtime;
        const oracleAuto = autoInterest;
        const oracleS1a = oracleTips + oracleOvertime + oracleAuto + oracleSenior;
        const charityCap = taxYear === 2026 ? (mfj ? 2_000_00 : 1_000_00) : 0;
        const oracleCharity = Math.min(charity, charityCap);

        const coverageWithResult = describeTxfCoverage(draft, result);
        const coverageDraftOnly = describeTxfCoverage(draft);
        const s1aWithResult = coverageWithResult.unexportedItems?.find((i) => i.key === "schedule-1-a")?.amountCents ?? 0;
        const s1aDraftOnly = coverageDraftOnly.unexportedItems?.find((i) => i.key === "schedule-1-a")?.amountCents ?? 0;
        const charityWithResult = coverageWithResult.unexportedItems?.find((i) => i.key === "non-itemizer-charitable")?.amountCents ?? 0;
        const charityDraftOnly = coverageDraftOnly.unexportedItems?.find((i) => i.key === "non-itemizer-charitable")?.amountCents ?? 0;

        expect(s1aWithResult).toBe(oracleS1a);
        expect(s1aDraftOnly).toBe(oracleS1a);
        expect(charityWithResult).toBe(oracleCharity);
        expect(charityDraftOnly).toBe(oracleCharity);

        const partialDraftWithInvalidW2: TaxReturnInputDraft = {
          ...draft,
          w2s: [...(draft.w2s ?? []), { id: "", owner: "primary", employer: "", box1WagesCents: -1, box2FedWithheldCents: 0 }],
        };
        const fallbackCoverage = describeTxfCoverage(partialDraftWithInvalidW2);
        expect(fallbackCoverage.unexportedItems?.find((i) => i.key === "schedule-1-a")?.amountCents ?? 0).toBe(oracleS1a);
        expect(fallbackCoverage.unexportedItems?.find((i) => i.key === "non-itemizer-charitable")?.amountCents ?? 0).toBe(oracleCharity);

        const txf = exportTxf(parsed, result);
        expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();
      },
    });
  });
});
