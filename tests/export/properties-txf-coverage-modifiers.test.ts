import { describe, expect, it } from "vitest";
import { buildFilingPlan, describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { ExportReconciliationError, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { dispatchExportToolCall } from "../../src/mcp/core/export-tools.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { txfManualSteps } from "../../src/ui/shared/return-guide.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
const ROUNDING_MODES = ["cents", "wholeDollar"] as const;

function oracleUsd(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const rem = String(abs % 100).padStart(2, "0");
  return `${neg ? "-" : ""}$${dollars.toLocaleString("en-US")}.${rem}`;
}

function oracleRound(cents: number, wholeDollar: boolean): number {
  if (!wholeDollar) return cents;
  const neg = cents < 0;
  const mag = Math.abs(cents);
  const rounded = Math.floor((mag + 50) / 100) * 100;
  return neg && rounded !== 0 ? -rounded : rounded;
}

function oracleOneThird(cents: number, wholeDollar: boolean): number {
  if (wholeDollar) {
    const dollars = Math.floor(cents / 100);
    const oneThirdDollars = Number((BigInt(dollars) * 2n + 3n) / 6n);
    return oneThirdDollars * 100;
  }
  return Number((BigInt(cents) * 2n + 3n) / 6n);
}

function txfCodeSumCents(txf: string, targetCode: number): number {
  let total = 0;
  for (const chunk of txf.split("\r\n^\r\n").slice(1)) {
    const lines = chunk.replace(/\r\n\^$/, "").split("\r\n");
    let code = 0;
    let amount = 0;
    for (const line of lines) {
      if (line.startsWith("N")) code = Number(line.slice(1));
      else if (line.startsWith("$")) {
        const cleaned = line.slice(1).replace(/,/g, "");
        const neg = cleaned.startsWith("-");
        const unsigned = neg ? cleaned.slice(1) : cleaned;
        const [d = "0", c = "00"] = unsigned.split(".");
        const cents = Number(d) * 100 + Number(c.padEnd(2, "0").slice(0, 2));
        amount = neg ? -cents : cents;
      }
    }
    if (code === targetCode) total += amount;
  }
  return total;
}

function mcpTxfNotices(draft: TaxReturnInputDraft): string[] {
  const res = dispatchExportToolCall("taxharness_txf", { input: draft });
  expect(res).not.toBeNull();
  expect(res?.isError).toBeUndefined();
  const payload = JSON.parse(res?.content[0]?.text ?? "{}") as { manualEntryNotices?: string[] };
  return payload.manualEntryNotices ?? [];
}

describe("TXF coverage gating, modifier notices, and 1099-R reconciliation", () => {
  it("gates Form 1099-R coverage, emits $20,000.00 QCD notice, preserves raw TXF, and reconciles on TY2025 Single return", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "TX",
      primaryAge: 74,
      federalDependentCredits: { dependents: [] },
      form1099Rs: [
        {
          id: "ira-qcd-1",
          owner: "primary",
          payer: "Vanguard IRA",
          box1GrossDistributionCents: 3_000_000,
          box2aTaxableAmountCents: 3_000_000,
          box4FedWithheldCents: 0,
          box7DistributionCode: "7",
          iraSepSimple: true,
        },
      ],
      qcd: { primary: { distributionCents: 2_000_000, age70HalfOrOlder: true } },
    };
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    const txf = exportTxf(parsed, result);
    expect(txfCodeSumCents(txf, 478)).toBe(3_000_000);
    expect(result.federal.taxableIraAndPensionCents).toBe(1_000_000);
    expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

    const coverage = describeTxfCoverage(draft, result);
    expect(coverage.coveredFormStepKeys).not.toContain("form-1099-r");
    expect(coverage.manualEntryNotices.some((n) => n.includes("QCD") && n.includes("$20,000.00"))).toBe(true);

    const draftCoverage = describeTxfCoverage(draft);
    expect(draftCoverage.coveredFormStepKeys).not.toContain("form-1099-r");
    expect(draftCoverage.manualEntryNotices.some((n) => n.includes("QCD") && n.includes("$20,000.00"))).toBe(true);

    const steps = txfManualSteps(draft, result, coverage);
    const step1099R = steps.find((s) => s.key === "form-1099-r");
    expect(step1099R?.key).toBe("form-1099-r");
    expect(step1099R?.body).toContain("$20,000.00");
    expect(step1099R?.body).toContain("QCD");

    const plan = buildFilingPlan(draft, result);
    const txfCons = plan.options.find((o) => o.id === "txf")?.cons ?? [];
    expect(txfCons.some((c) => c.includes("QCD") && c.includes("$20,000.00"))).toBe(true);
    expect(mcpTxfNotices(draft)).toEqual(coverage.manualEntryNotices);

    const tampered = {
      ...result,
      federal: { ...result.federal, taxableIraAndPensionCents: result.federal.taxableIraAndPensionCents + 100 },
    };
    expect(() => reconcileTxfExport(parsed, tampered, txf)).toThrowError(ExportReconciliationError);
    try {
      reconcileTxfExport(parsed, tampered, txf);
    } catch (err) {
      expect((err as ExportReconciliationError).issues.some((i) => i.code === "f1099r_taxable_total_mismatch")).toBe(true);
    }
  });

  it("gates Form 1099-R coverage and reconciles for section 402(l) and Form 8915-F disaster deferral", () => {
    const psoDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      federalDependentCredits: { dependents: [] },
      form1099Rs: [
        {
          id: "pso-1",
          owner: "primary",
          payer: "City Police Pension",
          box1GrossDistributionCents: 4_000_000,
          box2aTaxableAmountCents: 4_000_000,
          box4FedWithheldCents: 400_000,
          box7DistributionCode: "7",
          iraSepSimple: false,
          retiredPublicSafetyOfficer: true,
          publicSafetyHealthInsurancePremiumsCents: 300_000,
        },
      ],
    };
    const psoParsed = TaxReturnInputSchema.parse(psoDraft);
    const psoResult = calculateReturn(psoDraft);
    const psoTxf = exportTxf(psoParsed, psoResult);
    expect(txfCodeSumCents(psoTxf, 476)).toBe(4_000_000);
    expect(psoResult.federal.taxableIraAndPensionCents).toBe(3_700_000);
    expect(() => reconcileTxfExport(psoParsed, psoResult, psoTxf)).not.toThrow();

    const psoCoverage = describeTxfCoverage(psoDraft, psoResult);
    expect(psoCoverage.coveredFormStepKeys).not.toContain("form-1099-r");
    expect(psoCoverage.manualEntryNotices.some((n) => n.includes("402(l)") && n.includes("$3,000.00"))).toBe(true);
    expect(describeTxfCoverage(psoDraft).coveredFormStepKeys).not.toContain("form-1099-r");
    expect(txfManualSteps(psoDraft, psoResult, psoCoverage).find((s) => s.key === "form-1099-r")?.body).toContain("$3,000.00");

    const disasterDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      federalDependentCredits: { dependents: [] },
      form1099Rs: [
        {
          id: "dis-1",
          owner: "primary",
          payer: "Fidelity 401k",
          box1GrossDistributionCents: 1_800_000,
          box2aTaxableAmountCents: 1_800_000,
          box4FedWithheldCents: 0,
          box7DistributionCode: "1",
          iraSepSimple: false,
          qualifiedDisasterRecoveryDistribution: true,
        },
      ],
    };
    const disParsed = TaxReturnInputSchema.parse(disasterDraft);
    const disResult = calculateReturn(disasterDraft);
    const disTxf = exportTxf(disParsed, disResult);
    expect(txfCodeSumCents(disTxf, 476)).toBe(1_800_000);
    expect(disResult.federal.taxableIraAndPensionCents).toBe(600_000);
    expect(() => reconcileTxfExport(disParsed, disResult, disTxf)).not.toThrow();

    const disCoverage = describeTxfCoverage(disasterDraft, disResult);
    expect(disCoverage.coveredFormStepKeys).not.toContain("form-1099-r");
    expect(disCoverage.manualEntryNotices.some((n) => n.includes("8915-F") && n.includes("$12,000.00"))).toBe(true);
    expect(describeTxfCoverage(disasterDraft).coveredFormStepKeys).not.toContain("form-1099-r");
    expect(txfManualSteps(disasterDraft, disResult, disCoverage).find((s) => s.key === "form-1099-r")?.body).toContain("$12,000.00");

    const disTampered = {
      ...disResult,
      federal: { ...disResult.federal, taxableIraAndPensionCents: disResult.federal.taxableIraAndPensionCents + 100 },
    };
    expect(() => reconcileTxfExport(disParsed, disTampered, disTxf)).toThrowError(ExportReconciliationError);
  });

  it("gates Schedule E coverage, emits $21,000.00 Form 8582 notice, preserves raw lines, and surfaces Form 8582 manual step", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "TX",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-hi",
          owner: "primary",
          employer: "Tech Corp",
          box1WagesCents: 20_000_000,
          box2FedWithheldCents: 3_500_000,
          box3SsWagesCents: 17_610_000,
        },
      ],
      scheduleEProperties: [
        {
          address: "100 Main St",
          rentsReceivedCents: 1_200_000,
          mortgageInterestCents: 2_000_000,
          taxesCents: 800_000,
          repairsCents: 500_000,
        },
      ],
    };
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    const txf = exportTxf(parsed, result);
    expect(txfCodeSumCents(txf, 326)).toBe(1_200_000);
    expect(txfCodeSumCents(txf, 334)).toBe(-2_000_000);
    expect(txfCodeSumCents(txf, 338)).toBe(-800_000);
    expect(txfCodeSumCents(txf, 336)).toBe(-500_000);
    expect(result.federal.passiveLossDisallowedCents).toBe(2_100_000);
    expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

    const coverage = describeTxfCoverage(draft, result);
    expect(coverage.coveredFormStepKeys).not.toContain("schedule-e");
    expect(coverage.manualEntryNotices.some((n) => n.includes("Form 8582") && n.includes("$21,000.00"))).toBe(true);

    const steps = txfManualSteps(draft, result, coverage);
    const step8582 = steps.find((s) => s.key === "form-8582");
    expect(step8582?.key).toBe("form-8582");
    expect(step8582?.body).toContain("$21,000.00");

    const plan = buildFilingPlan(draft, result);
    const txfCons = plan.options.find((o) => o.id === "txf")?.cons ?? [];
    expect(txfCons.some((c) => c.includes("Form 8582") && c.includes("$21,000.00"))).toBe(true);
    expect(mcpTxfNotices(draft)).toEqual(coverage.manualEntryNotices);
  });

  it("keeps Form 1099-R and Schedule E covered with zero false-positive notices when no modifiers apply", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      federalDependentCredits: { dependents: [] },
      form1099Rs: [
        {
          id: "plain-r",
          owner: "primary",
          payer: "Vanguard IRA",
          box1GrossDistributionCents: 2_500_000,
          box2aTaxableAmountCents: 2_500_000,
          box4FedWithheldCents: 250_000,
          box7DistributionCode: "7",
          iraSepSimple: true,
        },
      ],
      scheduleEProperties: [{ address: "200 Oak Ave", rentsReceivedCents: 2_400_000, taxesCents: 400_000, repairsCents: 200_000 }],
    };
    const result = calculateReturn(draft);
    const coverage = describeTxfCoverage(draft, result);
    expect(coverage.coveredFormStepKeys).toContain("form-1099-r");
    expect(coverage.coveredFormStepKeys).toContain("schedule-e");
    expect(coverage.manualEntryNotices).toEqual([]);
    expect(txfManualSteps(draft, result, coverage)).toEqual([]);
  });

  it("property: randomized combinations of filing status, QCD, 402(l), 8915-F, Form 8606, and Form 8582 match independent oracle", () => {
    interface CaseData {
      draft: TaxReturnInputDraft;
      wholeDollar: boolean;
      expectedHas8606: boolean;
      expectedQcdCents: number;
      expectedPsoCents: number;
      expectedDisasterDeferredCents: number;
      expectedPalDisallowed: boolean;
      expectedPalDisallowedCents: number;
    }

    function generateCase(rng: SeededRng): CaseData {
      const filingStatus = rng.pick(FILING_STATUSES);
      const roundingMode = rng.pick(ROUNDING_MODES);
      const wholeDollar = roundingMode === "wholeDollar";
      const use8606 = rng.bool(0.25);
      const useQcd = !use8606 && rng.bool(0.45);
      const usePso = rng.bool(0.45);
      const useDisaster = !use8606 && rng.bool(0.45);
      const usePal = rng.bool(0.5);

      const iraTaxableRaw = rng.int(10_000, 40_000) * 100 + (wholeDollar ? 0 : rng.pick([0, 25, 50, 75]));
      const pensionTaxableRaw = rng.int(8_000, 30_000) * 100 + (wholeDollar ? 0 : rng.pick([0, 25, 50, 75]));
      const disasterTaxableRaw = rng.int(3_000, 18_000) * 100;

      const form1099Rs: NonNullable<TaxReturnInputDraft["form1099Rs"]> = [
        {
          id: "ira-1",
          owner: "primary",
          payer: "Primary IRA",
          box1GrossDistributionCents: iraTaxableRaw,
          box2aTaxableAmountCents: iraTaxableRaw,
          box4FedWithheldCents: 0,
          box7DistributionCode: "7",
          iraSepSimple: true,
        },
        {
          id: "pen-1",
          owner: "primary",
          payer: "Public Pension",
          box1GrossDistributionCents: pensionTaxableRaw,
          box2aTaxableAmountCents: pensionTaxableRaw,
          box4FedWithheldCents: 0,
          box7DistributionCode: "7",
          iraSepSimple: false,
          ...(usePso ? { retiredPublicSafetyOfficer: true, publicSafetyHealthInsurancePremiumsCents: rng.int(500, 4_000) * 100 } : {}),
        },
      ];
      if (useDisaster) {
        form1099Rs.push({
          id: "dis-1",
          owner: "primary",
          payer: "Disaster Plan",
          box1GrossDistributionCents: disasterTaxableRaw,
          box2aTaxableAmountCents: disasterTaxableRaw,
          box4FedWithheldCents: 0,
          box7DistributionCode: "1",
          iraSepSimple: false,
          qualifiedDisasterRecoveryDistribution: true,
        });
      }

      const qcdRaw = useQcd ? rng.int(1_000, 9_000) * 100 : 0;
      const expectedQcdCents = useQcd ? Math.min(oracleRound(qcdRaw, wholeDollar), oracleRound(iraTaxableRaw, wholeDollar)) : 0;
      const psoPremium = usePso ? (form1099Rs[1]?.publicSafetyHealthInsurancePremiumsCents ?? 0) : 0;
      const expectedPsoCents = usePso
        ? Math.min(300_000, oracleRound(psoPremium, wholeDollar), oracleRound(pensionTaxableRaw, wholeDollar))
        : 0;
      const expectedDisasterDeferredCents = useDisaster
        ? oracleRound(disasterTaxableRaw, wholeDollar) - oracleOneThird(oracleRound(disasterTaxableRaw, wholeDollar), wholeDollar)
        : 0;

      const rentCents = 1_000_000;
      const expenseCents = usePal ? rng.int(18_000, 35_000) * 100 : rng.int(2_000, 8_000) * 100;
      const expectedPalDisallowedCents = usePal ? expenseCents - rentCents : 0;

      const draft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus,
        roundingMode,
        state: "none",
        primaryAge: useQcd ? 73 : 55,
        federalDependentCredits: { dependents: [] },
        w2s: [
          {
            id: "w2-1",
            owner: "primary",
            employer: "High Income Corp",
            box1WagesCents: 22_000_000,
            box2FedWithheldCents: 3_000_000,
            box3SsWagesCents: 17_610_000,
          },
        ],
        form1099Rs,
        ...(useQcd ? { qcd: { primary: { distributionCents: qcdRaw, age70HalfOrOlder: true } } } : {}),
        ...(use8606
          ? {
              form8606: {
                priorBasisCents: 500_000,
                nondeductibleBasisCents: 200_000,
                rothConversionCents: 0,
                yearEndTraditionalIraValueCents: 1_000_000,
              },
            }
          : {}),
        scheduleEProperties: [{ address: "500 Rental Rd", rentsReceivedCents: rentCents, repairsCents: expenseCents }],
      };

      return {
        draft,
        wholeDollar,
        expectedHas8606: use8606,
        expectedQcdCents,
        expectedPsoCents,
        expectedDisasterDeferredCents,
        expectedPalDisallowed: usePal,
        expectedPalDisallowedCents,
      };
    }

    runProperty({
      name: "TXF coverage modifiers, notices, and 1099-R reconciliation",
      runs: 60,
      baseSeed: 0x7cf0_2025,
      generate: generateCase,
      check: ({
        draft,
        expectedHas8606,
        expectedQcdCents,
        expectedPsoCents,
        expectedDisasterDeferredCents,
        expectedPalDisallowed,
        expectedPalDisallowedCents,
      }) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const txf = exportTxf(parsed, result);
        expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

        const coverage = describeTxfCoverage(draft, result);
        const hasAny1099RMod = expectedHas8606 || expectedQcdCents > 0 || expectedPsoCents > 0 || expectedDisasterDeferredCents > 0;
        expect(coverage.coveredFormStepKeys.includes("form-1099-r")).toBe(!hasAny1099RMod);
        expect(coverage.coveredFormStepKeys.includes("schedule-e")).toBe(!expectedPalDisallowed);

        expect(coverage.manualEntryNotices.some((n) => n.includes("Form 8606"))).toBe(expectedHas8606);
        expect(coverage.manualEntryNotices.some((n) => n.includes("QCD") && n.includes(oracleUsd(expectedQcdCents)))).toBe(
          expectedQcdCents > 0,
        );
        expect(coverage.manualEntryNotices.some((n) => n.includes("402(l)") && n.includes(oracleUsd(expectedPsoCents)))).toBe(
          expectedPsoCents > 0,
        );
        expect(coverage.manualEntryNotices.some((n) => n.includes("8915-F") && n.includes(oracleUsd(expectedDisasterDeferredCents)))).toBe(
          expectedDisasterDeferredCents > 0,
        );
        expect(coverage.manualEntryNotices.some((n) => n.includes("Form 8582") && n.includes(oracleUsd(expectedPalDisallowedCents)))).toBe(
          expectedPalDisallowed,
        );

        const plan = buildFilingPlan(draft, result);
        const txfCons = plan.options.find((o) => o.id === "txf")?.cons ?? [];
        for (const notice of coverage.manualEntryNotices) {
          expect(txfCons).toContain(notice);
        }

        if (!expectedHas8606) {
          const tampered = {
            ...result,
            federal: { ...result.federal, taxableIraAndPensionCents: result.federal.taxableIraAndPensionCents + 100 },
          };
          expect(() => reconcileTxfExport(parsed, tampered, txf)).toThrowError(ExportReconciliationError);
        }
      },
    });
  });
});
