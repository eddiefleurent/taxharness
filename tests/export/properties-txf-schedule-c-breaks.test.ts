import { describe, expect, it } from "vitest";
import { describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { ExportReconciliationError, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import {
  type FilingStatus,
  type RoundingMode,
  type ScheduleCBusiness,
  type TaxReturnInput,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
const ROUNDING_MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

const MILEAGE_RATES_TENTHS: Record<TaxYear, { h1: bigint; h2?: bigint }> = {
  2022: { h1: 585n, h2: 625n },
  2023: { h1: 655n },
  2024: { h1: 670n },
  2025: { h1: 700n },
  2026: { h1: 725n, h2: 760n },
};

interface WireRecord {
  raw: string;
  code: number;
  copy?: number;
  line: number;
  amountCents: number;
  description: string;
}

function parseSummaryRecords(txf: string): WireRecord[] {
  const chunks = txf.split("\r\n^\r\n");
  const out: WireRecord[] = [];
  for (const chunk of chunks.slice(1)) {
    const trimmed = chunk.replace(/\r\n\^$/, "").trim();
    if (!trimmed) continue;
    let type = "";
    let code = 0;
    let copy: number | undefined;
    let line = 0;
    let description = "";
    let amountCents = 0;
    for (const row of trimmed.split("\r\n")) {
      if (row.startsWith("T")) type = row.slice(1);
      else if (row.startsWith("N")) code = Number(row.slice(1));
      else if (row.startsWith("C")) copy = Number(row.slice(1));
      else if (row.startsWith("L")) line = Number(row.slice(1));
      else if (row.startsWith("P")) description = row.slice(1);
      else if (row.startsWith("$")) {
        const text = row.slice(1);
        const neg = text.startsWith("-");
        const clean = neg ? text.slice(1) : text;
        const [whole = "0", frac = "00"] = clean.split(".");
        const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
        amountCents = neg ? -cents : cents;
      }
    }
    if (type === "S") {
      out.push({ raw: trimmed, code, ...(copy !== undefined ? { copy } : {}), line, amountCents, description });
    }
  }
  return out;
}

function sumCode(records: readonly WireRecord[], code: number): number {
  return records.filter((r) => r.code === code).reduce((sum, r) => sum + r.amountCents, 0);
}

function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function replaceRecordAmount(txf: string, record: WireRecord, newCents: number): string {
  const oldAmount = `$${formatCents(record.amountCents)}`;
  const newAmount = `$${formatCents(newCents)}`;
  const next = txf.replace(record.raw, record.raw.replace(oldAmount, newAmount));
  expect(next).not.toBe(txf);
  return next;
}

function dropRecord(txf: string, record: WireRecord): string {
  const mid = `${record.raw}\r\n^\r\n`;
  if (txf.includes(mid)) return txf.replace(mid, "");
  const tail = `\r\n${record.raw}\r\n^`;
  expect(txf.includes(tail)).toBe(true);
  return txf.replace(tail, "");
}

function oracleRoundLine(cents: number, mode: RoundingMode): number {
  if (mode !== "wholeDollar") return cents;
  const neg = cents < 0;
  const mag = BigInt(Math.abs(cents));
  const rounded = Number(((mag + 50n) / 100n) * 100n);
  return neg && rounded !== 0 ? -rounded : rounded;
}

function oracleRoundRational(num: bigint, den: bigint, mode: RoundingMode): number {
  const neg = num < 0n;
  const absNum = neg ? -num : num;
  const cents = Number((absNum * 2n + den) / (den * 2n));
  const signed = neg && cents !== 0 ? -cents : cents;
  return oracleRoundLine(signed, mode);
}

function oracleBusinessDeductions(biz: ScheduleCBusiness, taxYear: TaxYear, mode: RoundingMode): number {
  const line = (c: number) => oracleRoundLine(c, mode);
  const rates = MILEAGE_RATES_TENTHS[taxYear];
  const secondHalf = rates.h2 !== undefined ? (biz.businessMilesSecondHalf2022 ?? 0) : 0;
  const totalMiles = biz.businessMiles ?? secondHalf;
  const secondMiles = Math.min(secondHalf, totalMiles);
  const firstMiles = Math.max(0, totalMiles - secondMiles);
  const useStdMileage =
    biz.vehicleMethod !== undefined ? biz.vehicleMethod === "standard_mileage" : totalMiles > 0 && biz.carAndTruckCents === 0;
  const carAndTruck = useStdMileage
    ? (firstMiles > 0 ? oracleRoundRational(BigInt(firstMiles) * rates.h1, 10n, mode) : 0) +
      (secondMiles > 0 && rates.h2 !== undefined ? oracleRoundRational(BigInt(secondMiles) * rates.h2, 10n, mode) : 0) +
      line(biz.parkingAndTollsCents)
    : line(biz.carAndTruckCents) + line(biz.parkingAndTollsCents);

  let meals = line(biz.deductibleMealsCents);
  if (biz.grossMealsCents !== undefined) {
    const gross = line(biz.grossMealsCents);
    if (biz.applyMealsFiftyPercentCap === false) meals = gross;
    else if (taxYear === 2022 && biz.restaurantMeals2022 === true) meals = gross;
    else if (biz.dotHoursOfServiceMeals === true) meals = oracleRoundRational(BigInt(gross) * 80n, 100n, mode);
    else meals = oracleRoundRational(BigInt(gross) * 50n, 100n, mode);
  }

  let startupDeduction = 0;
  if (biz.startupCosts && biz.startupCosts.totalCostCents > 0) {
    const total = line(biz.startupCosts.totalCostCents);
    const phaseout = Math.max(0, total - 50_000_00);
    const cap = Math.max(0, 5_000_00 - phaseout);
    const firstYearImmediate = Math.min(total, cap);
    const amortBasis = Math.max(0, total - firstYearImmediate);
    const dateMatch = biz.startupCosts.placedInServiceDate ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(biz.startupCosts.placedInServiceDate) : null;
    const placedYear = dateMatch ? Number(dateMatch[1]) : (biz.startupCosts.placedInServiceYear ?? taxYear);
    const placedMonth = dateMatch ? Math.max(1, Math.min(12, Number(dateMatch[2]))) : 1;
    if (taxYear === placedYear) {
      const months = Math.max(0, 13 - placedMonth);
      const amort = amortBasis > 0 ? Math.min(amortBasis, oracleRoundRational(BigInt(amortBasis) * BigInt(months), 180n, mode)) : 0;
      startupDeduction = firstYearImmediate + amort;
    } else if (taxYear > placedYear) {
      const priorMonths = 13 - placedMonth + (taxYear - placedYear - 1) * 12;
      const months = Math.min(12, Math.max(0, 180 - priorMonths));
      const remBasis = Math.max(0, amortBasis - line(biz.startupCosts.priorAmortizationCents));
      const amort =
        months > 0 && remBasis > 0 ? Math.min(remBasis, oracleRoundRational(BigInt(amortBasis) * BigInt(months), 180n, mode)) : 0;
      startupDeduction = amort;
    }
  }

  const creative = line(biz.creativeExpenses263AhCents ?? 0);
  const travelSafe =
    biz.businessTravel?.awayFromTaxHome && biz.businessTravel.primarilyBusiness
      ? line(biz.businessTravel.airfareCents) +
        line(biz.businessTravel.lodgingCents) +
        line(biz.businessTravel.groundTransportCents) +
        line(biz.businessTravel.otherTravelCents)
      : 0;
  let deMinimisSafe = 0;
  if (biz.deMinimisSafeHarbor?.electSafeHarbor) {
    const cap = biz.deMinimisSafeHarbor.hasApplicableFinancialStatement ? 5_000_00 : 2_500_00;
    for (const item of biz.deMinimisSafeHarbor.items) {
      const unit = line(item.unitCostCents);
      if (unit > 0 && item.quantity > 0 && unit <= cap) deMinimisSafe += unit * item.quantity;
    }
  }
  const phoneInternetSafe = biz.phoneInternet
    ? oracleRoundRational(
        BigInt(line(biz.phoneInternet.phoneAnnualCents)) * BigInt(biz.phoneInternet.phoneBusinessUsePercent),
        100n,
        mode,
      ) +
      oracleRoundRational(
        BigInt(line(biz.phoneInternet.internetAnnualCents)) * BigInt(biz.phoneInternet.internetBusinessUsePercent),
        100n,
        mode,
      )
    : 0;
  const workClothesSafe =
    biz.workClothes?.requiredForWork && biz.workClothes.notSuitableForEverydayWear
      ? line(biz.workClothes.costCents) + line(biz.workClothes.upkeepCents)
      : 0;

  return (
    line(biz.advertisingCents) +
    carAndTruck +
    line(biz.commissionsAndFeesCents) +
    line(biz.contractLaborCents) +
    line(biz.depletionCents) +
    line(biz.depreciationCents) +
    line(biz.employeeBenefitProgramsCents) +
    line(biz.insuranceCents) +
    line(biz.interestMortgageCents) +
    line(biz.interestOtherCents) +
    line(biz.legalAndProfessionalCents) +
    line(biz.officeExpenseCents) +
    line(biz.pensionAndProfitSharingCents) +
    line(biz.rentVehiclesMachineryCents) +
    line(biz.rentOtherPropertyCents) +
    line(biz.repairsAndMaintenanceCents) +
    line(biz.suppliesCents) +
    line(biz.taxesAndLicensesCents) +
    line(biz.travelCents) +
    travelSafe +
    meals +
    line(biz.utilitiesCents) +
    phoneInternetSafe +
    line(biz.wagesCents) +
    line(biz.energyEfficientBuildingsCents) +
    biz.otherExpenses.reduce((sum, item) => sum + line(item.amountCents), 0) +
    creative +
    startupDeduction +
    deMinimisSafe +
    workClothesSafe +
    line(biz.homeOfficeCents)
  );
}

function makeBreakBusiness(
  rng: SeededRng,
  owner: "primary" | "spouse",
  taxYear: TaxYear,
  id: string,
): TaxReturnInputDraft["scheduleCBusinesses"] extends Array<infer T> | undefined ? T : never {
  const useH2 = taxYear === 2022 || taxYear === 2026;
  const firstMiles = rng.int(100, 4_000);
  const secondMiles = useH2 ? rng.int(50, 2_000) : 0;
  const dotMeals = rng.bool();
  const startupTotal = rng.bool() ? rng.cents(500, 4_500) : rng.cents(6_000, 12_000);
  return {
    id,
    owner,
    businessName: owner === "spouse" ? "Spouse Studio" : "Primary Studio",
    grossReceiptsCents: rng.cents(40_000, 180_000),
    returnsAndAllowancesCents: rng.cents(0, 1_500),
    costOfGoodsSoldCents: rng.cents(0, 5_000),
    otherIncomeCents: rng.cents(0, 1_000),
    suppliesCents: rng.cents(100, 2_000),
    vehicleMethod: "standard_mileage",
    businessMiles: firstMiles + secondMiles,
    ...(useH2 ? { businessMilesSecondHalf2022: secondMiles } : {}),
    parkingAndTollsCents: rng.cents(20, 400),
    grossMealsCents: rng.cents(200, 3_000),
    dotHoursOfServiceMeals: dotMeals,
    restaurantMeals2022: taxYear === 2022 && !dotMeals && rng.bool(),
    creativeExpenses263AhCents: rng.cents(300, 3_000),
    startupCosts: { description: "Launch expenses", placedInServiceDate: `${taxYear}-04-15`, totalCostCents: startupTotal },
    businessTravel: {
      airfareCents: rng.cents(200, 1_200),
      lodgingCents: rng.cents(200, 1_000),
      groundTransportCents: rng.cents(50, 300),
      otherTravelCents: 0,
      awayFromTaxHome: true,
      primarilyBusiness: true,
    },
    deMinimisSafeHarbor: {
      electSafeHarbor: true,
      hasApplicableFinancialStatement: false,
      items: [{ description: "Monitor", unitCostCents: rng.cents(200, 2_000), quantity: rng.int(1, 2) }],
    },
    phoneInternet: {
      phoneAnnualCents: rng.cents(600, 1_800),
      phoneBusinessUsePercent: rng.pick([25, 50, 75]),
      internetAnnualCents: rng.cents(600, 1_500),
      internetBusinessUsePercent: rng.pick([25, 50, 75]),
    },
    workClothes: {
      costCents: rng.cents(100, 600),
      upkeepCents: rng.cents(50, 200),
      requiredForWork: true,
      notSuitableForEverydayWear: true,
    },
    augustaRule: { daysRented: 5, dailyFairMarketRentCents: 500_00, fairMarketRateDocumented: true, bonaFideBusinessMeetings: true },
  };
}

function normalize(draft: TaxReturnInputDraft): TaxReturnInput {
  return TaxReturnInputSchema.parse(draft);
}

describe("TXF Schedule C N302 resolved deductions and engine net cross-check", () => {
  it("hydrates TY2025 Single repro ($150,000 gross, $17,000 resolved deductions), reconciles, and emits manualEntryNotices", () => {
    const input = normalize({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCBusinesses: [
        {
          id: "biz-repro",
          owner: "primary",
          businessName: "Design Consultancy",
          grossReceiptsCents: 150_000_00,
          vehicleMethod: "standard_mileage",
          businessMiles: 10_000,
          grossMealsCents: 4_000_00,
          startupCosts: { description: "Entity launch", placedInServiceDate: "2025-01-10", totalCostCents: 4_000_00 },
          creativeExpenses263AhCents: 2_000_00,
          deMinimisSafeHarbor: {
            electSafeHarbor: true,
            hasApplicableFinancialStatement: false,
            items: [{ description: "Workstation", unitCostCents: 2_000_00, quantity: 1 }],
          },
        },
      ],
    });
    const result = calculateReturn(input);
    expect(result.federal.scheduleCNetProfitCents).toBe(133_000_00);

    const txfWithResult = exportTxf(input, result);
    const txfWithoutResult = exportTxf(input);
    expect(txfWithResult).toBe(txfWithoutResult);

    const records = parseSummaryRecords(txfWithResult);
    expect(sumCode(records, 293)).toBe(150_000_00);
    expect(sumCode(records, 302)).toBe(-17_000_00);
    expect(() => reconcileTxfExport(input, result, txfWithResult)).not.toThrow();

    const n302 = records.find((r) => r.code === 302);
    expect(n302?.code).toBe(302);
    if (!n302) return;

    const mutated = replaceRecordAmount(txfWithResult, n302, n302.amountCents + 1);
    let mutateErr: ExportReconciliationError | null = null;
    try {
      reconcileTxfExport(input, result, mutated);
    } catch (err) {
      if (err instanceof ExportReconciliationError) mutateErr = err;
    }
    expect(mutateErr).not.toBeNull();
    expect(mutateErr?.issues.some((i) => i.code === "schedule_c_expenses_mismatch")).toBe(true);
    expect(mutateErr?.issues.some((i) => i.code === "schedule_c_net_profit_mismatch")).toBe(true);

    const dropped = dropRecord(txfWithResult, n302);
    expect(() => reconcileTxfExport(input, result, dropped)).toThrow(ExportReconciliationError);

    const coverage = describeTxfCoverage(input, result);
    expect(coverage.manualEntryNotices.length).toBeGreaterThanOrEqual(5);
    expect(coverage.manualEntryNotices.some((n) => n.includes("Part IV"))).toBe(true);
    expect(coverage.manualEntryNotices.some((n) => n.includes("50% cap"))).toBe(true);
    expect(coverage.manualEntryNotices.some((n) => n.includes("Section 195"))).toBe(true);
    expect(coverage.manualEntryNotices.some((n) => n.includes("263A(h)"))).toBe(true);
    expect(coverage.manualEntryNotices.some((n) => n.includes("1.263(a)-1(f)"))).toBe(true);
  });

  it("property: N293/N302 match independent Schedule C break oracle across TY2022-TY2026, rounding modes, and filing statuses", () => {
    runProperty({
      name: "TXF Schedule C resolved breaks parity and byte-identity without result-only inputs",
      runs: 30,
      baseSeed: 0x5c30_2025,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const roundingMode = rng.pick(ROUNDING_MODES);
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          roundingMode,
          form1099Necs: [{ id: "nec-p", owner: "primary", payer: "Client A", box1NonemployeeCompensationCents: rng.cents(500, 10_000) }],
          form1099Miscs: [
            {
              id: "misc-p",
              owner: "primary",
              payer: "Medical Plan",
              box6MedicalHealthCarePaymentsCents: rng.cents(200, 3_000),
              box6SubjectToSeTax: true,
            },
          ],
          form1099Ks: [
            {
              id: "k-p",
              owner: "primary",
              payerName: "Stripe",
              box1aGrossAmountCents: rng.cents(300, 4_000),
              isPersonalOrNonBusiness: false,
            },
          ],
          scheduleCBusinesses: [makeBreakBusiness(rng, "primary", taxYear, "biz-p1"), makeBreakBusiness(rng, "spouse", taxYear, "biz-s1")],
        };
        return draft;
      },
      check: (draft) => {
        const input = normalize(draft);
        const result = calculateReturn(input);
        const txf = exportTxf(input, result);
        expect(txf).toBe(exportTxf(input));

        const records = parseSummaryRecords(txf);
        const includesSpouse = input.filingStatus === "mfj";
        const included = (input.scheduleCBusinesses ?? []).filter((b) => includesSpouse || b.owner !== "spouse");
        const mode = result.federal.roundingMode;
        const expectedN293 = included.reduce((sum, b) => sum + oracleRoundLine(b.grossReceiptsCents, mode), 0);
        const expectedN302 = -included.reduce((sum, b) => sum + oracleBusinessDeductions(b, input.taxYear, mode), 0);

        expect(sumCode(records, 293)).toBe(expectedN293);
        expect(sumCode(records, 302)).toBe(expectedN302);
        expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();

        const n302 = records.find((r) => r.code === 302);
        expect(n302?.code).toBe(302);
        if (n302) {
          expect(() => reconcileTxfExport(input, result, replaceRecordAmount(txf, n302, n302.amountCents + 1))).toThrow(
            ExportReconciliationError,
          );
          expect(() => reconcileTxfExport(input, result, dropRecord(txf, n302))).toThrow(ExportReconciliationError);
        }

        const notices = describeTxfCoverage(input, result).manualEntryNotices;
        expect(notices.some((n) => n.includes("Part IV"))).toBe(true);
        expect(notices.some((n) => n.includes("Line 24b"))).toBe(true);
        expect(notices.some((n) => n.includes("Section 195"))).toBe(true);
        expect(notices.some((n) => n.includes("263A(h)"))).toBe(true);
        expect(notices.some((n) => n.includes("safe harbor"))).toBe(true);
      },
    });
  });

  it("property: mixed spouse/primary businesses align scheduleCBreaks and oilGasBreaks indices without bleed and emit oil/gas notices", () => {
    runProperty({
      name: "TXF Schedule C spouse pre-filtering and oil/gas depletion + IDC reconciliation",
      runs: 24,
      baseSeed: 0x0119_a500,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const roundingMode = rng.pick(ROUNDING_MODES);
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          roundingMode,
          w2s: [
            {
              id: "w2-base",
              owner: "primary",
              employer: "Anchor Corp",
              box1WagesCents: 200_000_00,
              box2FedWithheldCents: 25_000_00,
              box3SsWagesCents: 160_000_00,
              socialSecurityTaxWithheldCents: 9_920_00,
              box6MedicareWithheldCents: 2_900_00,
            },
          ],
          scheduleCBusinesses: [
            {
              id: "biz-spouse-first",
              owner: "spouse",
              businessName: "Spouse Drilling",
              grossReceiptsCents: rng.cents(60_000, 100_000),
              vehicleMethod: "standard_mileage",
              businessMiles: rng.int(500, 3_000),
              oilGas: {
                propertyName: "Spouse Well",
                isWorkingInterest: true,
                limitedLiability: false,
                grossIncomeCents: rng.cents(20_000, 40_000),
                operatingExpensesCents: rng.cents(2_000, 6_000),
                intangibleDrillingCostsCents: rng.cents(4_000, 12_000),
                costDepletionCents: rng.cents(500, 2_000),
                isIndependentProducer: true,
                percentageDepletionRatePercent: 15,
              },
            },
            {
              id: "biz-primary-second",
              owner: "primary",
              businessName: "Primary Drilling",
              grossReceiptsCents: rng.cents(80_000, 140_000),
              vehicleMethod: "standard_mileage",
              businessMiles: rng.int(1_000, 5_000),
              creativeExpenses263AhCents: rng.cents(500, 2_500),
              oilGas: {
                propertyName: "Primary Well",
                isWorkingInterest: true,
                limitedLiability: false,
                grossIncomeCents: rng.cents(30_000, 50_000),
                operatingExpensesCents: rng.cents(3_000, 8_000),
                intangibleDrillingCostsCents: rng.cents(5_000, 15_000),
                costDepletionCents: rng.cents(1_000, 3_000),
                isIndependentProducer: true,
                percentageDepletionRatePercent: 15,
              },
            },
          ],
          oilGasBreaks: {
            properties: [
              {
                propertyName: "Standalone Nonpassive Well",
                isWorkingInterest: true,
                limitedLiability: false,
                grossIncomeCents: rng.cents(15_000, 30_000),
                operatingExpensesCents: rng.cents(2_000, 5_000),
                intangibleDrillingCostsCents: rng.cents(1_000, 4_000),
                costDepletionCents: rng.cents(200, 1_000),
                isIndependentProducer: true,
                percentageDepletionRatePercent: 15,
              },
            ],
          },
        };
        return draft;
      },
      check: (draft) => {
        const input = normalize(draft);
        const result = calculateReturn(input);
        const txf = exportTxf(input, result);
        const records = parseSummaryRecords(txf);
        const includesSpouse = input.filingStatus === "mfj";
        const mode = result.federal.roundingMode;
        const included = (input.scheduleCBusinesses ?? []).filter((b) => includesSpouse || b.owner !== "spouse");
        const oilGasScheduleC = (result.federal.oilGasBreaks?.properties ?? []).filter((p) => p.source === "schedule_c");

        expect(oilGasScheduleC.length).toBe(included.length);
        const expectedOilGasDepletion = oilGasScheduleC.reduce((sum, p) => sum + p.allowedDepletionCents, 0);
        const expectedOilGasIdc = oilGasScheduleC.reduce((sum, p) => sum + p.idcDeductionCents, 0);
        const expectedOilGasDeduction = expectedOilGasDepletion + expectedOilGasIdc;
        expect(expectedOilGasDepletion).toBeGreaterThan(0);
        expect(expectedOilGasIdc).toBeGreaterThan(0);

        const expectedBaseExpenses = included.reduce((sum, b) => sum + oracleBusinessDeductions(b, input.taxYear, mode), 0);
        const expectedTotalN302 = -(expectedBaseExpenses + expectedOilGasDeduction);
        expect(sumCode(records, 302)).toBe(expectedTotalN302);
        expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();

        const n302Records = records.filter((r) => r.code === 302);
        expect(n302Records.length).toBe(included.length);
        const target = n302Records[0];
        expect(target?.code).toBe(302);
        if (target) {
          const withoutOilGas = replaceRecordAmount(txf, target, target.amountCents + expectedOilGasDeduction);
          expect(() => reconcileTxfExport(input, result, withoutOilGas)).toThrow(ExportReconciliationError);
          expect(() => reconcileTxfExport(input, result, dropRecord(txf, target))).toThrow(ExportReconciliationError);
        }

        const notices = describeTxfCoverage(input, result).manualEntryNotices;
        expect(notices.some((n) => n.includes("Form 6251 AMT") && n.includes("Form 6198"))).toBe(true);
        expect(notices.some((n) => n.includes("Standalone nonpassive oil and gas working interests"))).toBe(true);
      },
    });
  });
});
