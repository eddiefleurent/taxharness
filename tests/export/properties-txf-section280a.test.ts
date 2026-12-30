import { describe, expect, it } from "vitest";
import { describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { ExportReconciliationError, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const FILING_STATUSES = ["single", "mfj", "mfs", "hoh"] as const;
const SCHEDULE_E_PROPERTY_CODES = new Set([326, 327, 328, 329, 330, 331, 332, 333, 334, 335, 336, 337, 338, 339, 340, 341, 502]);
const SCHEDULE_E_EXPENSE_CODES = new Set([328, 329, 330, 331, 332, 333, 334, 335, 336, 337, 338, 339, 340, 341, 502]);

interface ParsedRecord {
  type: string;
  code: number;
  copy?: number;
  line: number;
  amountCents: number;
  description: string;
}

function parseAmountCents(text: string): number {
  const neg = text.startsWith("-");
  const clean = neg ? text.slice(1) : text;
  const [whole = "0", frac = "00"] = clean.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return neg ? -cents : cents;
}

function parseTxfRecords(txf: string): ParsedRecord[] {
  const chunks = txf.split("\r\n^\r\n");
  const out: ParsedRecord[] = [];
  for (const chunk of chunks.slice(1)) {
    const trimmed = chunk.replace(/\r\n\^$/, "").trim();
    if (!trimmed) continue;
    let type = "";
    let code = 0;
    let copy: number | undefined;
    let line = 0;
    let amountCents = 0;
    let description = "";
    for (const row of trimmed.split("\r\n")) {
      if (row.startsWith("T")) type = row.slice(1);
      else if (row.startsWith("N")) code = Number(row.slice(1));
      else if (row.startsWith("C")) copy = Number(row.slice(1));
      else if (row.startsWith("L")) line = Number(row.slice(1));
      else if (row.startsWith("$")) amountCents = parseAmountCents(row.slice(1));
      else if (row.startsWith("P")) description = row.slice(1);
    }
    out.push({ type, code, ...(copy !== undefined ? { copy } : {}), line, amountCents, description });
  }
  return out;
}

function oracleProrateHalfUp(cents: number, rentalDays: number, totalDays: number): number {
  if (cents <= 0 || rentalDays <= 0 || totalDays <= 0) return 0;
  if (rentalDays >= totalDays) return cents;
  const num = BigInt(cents) * BigInt(rentalDays);
  const den = BigInt(totalDays);
  return Number((num * 2n + den) / (den * 2n));
}

interface RawRentalInput {
  address: string;
  fairRentalDays: number;
  personalUseDays: number;
  rentsReceivedCents: number;
  advertisingCents: number;
  autoAndTravelCents: number;
  cleaningAndMaintenanceCents: number;
  commissionsCents: number;
  insuranceCents: number;
  legalAndProfessionalCents: number;
  managementFeesCents: number;
  mortgageInterestCents: number;
  otherInterestCents: number;
  repairsCents: number;
  suppliesCents: number;
  taxesCents: number;
  utilitiesCents: number;
  depreciationCents: number;
  otherExpensesCents: number;
}

function makeRawRental(rng: SeededRng, address: string, fairRentalDays: number, personalUseDays: number): RawRentalInput {
  const c = (lo: number, hi: number) => rng.cents(lo, hi);
  return {
    address,
    fairRentalDays,
    personalUseDays,
    rentsReceivedCents: c(2_000, 35_000),
    advertisingCents: c(50, 1_500),
    autoAndTravelCents: c(50, 1_000),
    cleaningAndMaintenanceCents: c(100, 2_500),
    commissionsCents: c(50, 1_500),
    insuranceCents: c(200, 3_000),
    legalAndProfessionalCents: c(50, 1_200),
    managementFeesCents: c(100, 2_000),
    mortgageInterestCents: c(1_000, 18_000),
    otherInterestCents: c(50, 1_000),
    repairsCents: c(100, 4_000),
    suppliesCents: c(50, 1_000),
    taxesCents: c(500, 10_000),
    utilitiesCents: c(200, 4_000),
    depreciationCents: c(500, 12_000),
    otherExpensesCents: c(50, 1_500),
  };
}

function oracleSection280aC5(prop: RawRentalInput): {
  grossRentCents: number;
  tier1Cents: number;
  tier2Cents: number;
  tier3Cents: number;
  totalExpensesCents: number;
  netCents: number;
} {
  const totalDays = prop.fairRentalDays + prop.personalUseDays;
  const p = (cents: number) => oracleProrateHalfUp(cents, prop.fairRentalDays, totalDays);
  const grossRentCents = prop.rentsReceivedCents;
  const tier1Raw = p(prop.mortgageInterestCents) + p(prop.taxesCents);
  const tier1Cents = Math.min(grossRentCents, tier1Raw);
  const directTier2 = prop.advertisingCents + prop.commissionsCents + prop.managementFeesCents;
  const indirectTier2 =
    p(prop.autoAndTravelCents) +
    p(prop.cleaningAndMaintenanceCents) +
    p(prop.insuranceCents) +
    p(prop.legalAndProfessionalCents) +
    p(prop.otherInterestCents) +
    p(prop.repairsCents) +
    p(prop.suppliesCents) +
    p(prop.utilitiesCents) +
    p(prop.otherExpensesCents);
  const remainingAfterTier1 = Math.max(0, grossRentCents - tier1Cents);
  const tier2Cents = Math.min(remainingAfterTier1, directTier2 + indirectTier2);
  const remainingAfterTier2 = Math.max(0, grossRentCents - tier1Cents - tier2Cents);
  const tier3Cents = Math.min(remainingAfterTier2, p(prop.depreciationCents));
  const totalExpensesCents = tier1Cents + tier2Cents + tier3Cents;
  return { grossRentCents, tier1Cents, tier2Cents, tier3Cents, totalExpensesCents, netCents: grossRentCents - totalExpensesCents };
}

function oracleStandardRentalNet(prop: RawRentalInput): number {
  const totalExpenses =
    prop.advertisingCents +
    prop.autoAndTravelCents +
    prop.cleaningAndMaintenanceCents +
    prop.commissionsCents +
    prop.insuranceCents +
    prop.legalAndProfessionalCents +
    prop.managementFeesCents +
    prop.mortgageInterestCents +
    prop.otherInterestCents +
    prop.repairsCents +
    prop.suppliesCents +
    prop.taxesCents +
    prop.utilitiesCents +
    prop.depreciationCents +
    prop.otherExpensesCents;
  return prop.rentsReceivedCents - totalExpenses;
}

describe("TXF Schedule E IRC Section 280A alignment", () => {
  it.each(TAX_YEARS)("rounds mixed-use inputs before allocation in whole-dollar TXF for %i", (taxYear) => {
    const input = TaxReturnInputSchema.parse({
      taxYear,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      scheduleEProperties: [{ fairRentalDays: 200, personalUseDays: 100, rentsReceivedCents: 300_050, mortgageInterestCents: 100_025 }],
    });
    const result = calculateReturn(input);
    const txf = exportTxf(input, result);
    const records = parseTxfRecords(txf);
    expect(records.find((r) => r.code === 334)?.amountCents).toBe(-66_667);
    expect(records.find((r) => r.code === 326)?.amountCents).toBe(300_100);
    expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();
    expect(() => reconcileTxfExport(input, result, txf.replace("$-666.67", "$-666.83"))).toThrow(ExportReconciliationError);
  });

  it("property: omits all Schedule E TXF records and coverage for Masters-rule rentals and 0-rental-day personal residences", () => {
    runProperty({
      name: "TXF Section 280A excluded properties emit zero Schedule E records",
      runs: 80,
      baseSeed: 0x280a_0001,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const mode = rng.pick(["masters", "pure_personal", "both"] as const);
        const mastersRentalDays = rng.int(1, 14);
        const mastersPersonalDays = rng.int(15, 365 - mastersRentalDays);
        const purePersonalDays = rng.int(15, 365);
        const props: RawRentalInput[] = [];
        if (mode === "masters" || mode === "both") {
          props.push(makeRawRental(rng, "10 Masters Way", mastersRentalDays, mastersPersonalDays));
        }
        if (mode === "pure_personal" || mode === "both") {
          props.push(makeRawRental(rng, "20 Personal Ln", 0, purePersonalDays));
        }
        return { taxYear, filingStatus, props };
      },
      check: ({ taxYear, filingStatus, props }) => {
        const input = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus,
          w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Corp", box1WagesCents: 85_000_00, box2FedWithheldCents: 10_000_00 }],
          scheduleEProperties: props,
        });
        const result = calculateReturn(input);
        const txf = exportTxf(input, result);
        const records = parseTxfRecords(txf);
        const schedERecords = records.filter((r) => SCHEDULE_E_PROPERTY_CODES.has(r.code));

        expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(0);
        expect(schedERecords).toEqual([]);
        expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();

        const coverage = describeTxfCoverage(input, result);
        expect(coverage.categories).not.toContain("schedule_e");
        expect(coverage.manualEntryNotices.some((notice) => notice.includes("280A"))).toBe(true);
      },
    });
  });

  it("property: emits prorated gross-rent-capped Section 280A(c)(5) TXF amounts matching oracle and calculateReturn with contiguous copies", () => {
    runProperty({
      name: "TXF Section 280A(c)(5) mixed-use proration, cap, and contiguous copy indices",
      runs: 80,
      baseSeed: 0x280a_0002,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const rentalDays = rng.int(15, 250);
        const minPersonal = Math.max(15, Math.floor(rentalDays / 10) + 1);
        const personalDays = rng.int(minPersonal, Math.min(365 - rentalDays, minPersonal + 110));
        const mixedUse = makeRawRental(rng, "30 Vacation Dr", rentalDays, personalDays);
        const includeExcludedAndStandard = rng.bool(0.5);
        const masters = makeRawRental(rng, "10 Masters Way", rng.int(1, 14), rng.int(20, 200));
        const purePersonal = makeRawRental(rng, "20 Personal Ln", 0, rng.int(20, 300));
        const standard = makeRawRental(rng, "40 Standard Ave", rng.int(180, 365), 0);
        standard.rentsReceivedCents = Math.max(standard.rentsReceivedCents, 65_000_00);
        return { taxYear, filingStatus, mixedUse, includeExcludedAndStandard, masters, purePersonal, standard };
      },
      check: ({ taxYear, filingStatus, mixedUse, includeExcludedAndStandard, masters, purePersonal, standard }) => {
        const properties = includeExcludedAndStandard ? [masters, mixedUse, purePersonal, standard] : [mixedUse];
        const input = TaxReturnInputSchema.parse({ taxYear, filingStatus, roundingMode: "cents", scheduleEProperties: properties });
        const result = calculateReturn(input);
        const txf = exportTxf(input, result);
        const records = parseTxfRecords(txf);
        const schedERecords = records.filter((r) => SCHEDULE_E_PROPERTY_CODES.has(r.code));

        const copies = [...new Set(schedERecords.map((r) => r.copy))].sort((a, b) => (a ?? 0) - (b ?? 0));
        const expectedCopies = includeExcludedAndStandard ? [1, 2] : [1];
        expect(copies).toEqual(expectedCopies);

        const mixedOracle = oracleSection280aC5(mixedUse);
        const mixedRecords = schedERecords.filter((r) => r.copy === 1);
        const mixedIncome = mixedRecords.filter((r) => r.code === 326 || r.code === 327).reduce((sum, r) => sum + r.amountCents, 0);
        const mixedExpenses = mixedRecords.filter((r) => SCHEDULE_E_EXPENSE_CODES.has(r.code)).reduce((sum, r) => sum + r.amountCents, 0);
        const mixedNet = mixedIncome + mixedExpenses;
        const mixedDep = mixedRecords.filter((r) => r.code === 340).reduce((sum, r) => sum + r.amountCents, 0);

        expect(mixedIncome).toBe(mixedOracle.grossRentCents);
        expect(mixedExpenses).toBe(mixedOracle.totalExpensesCents === 0 ? 0 : -mixedOracle.totalExpensesCents);
        expect(mixedNet).toBe(mixedOracle.netCents);
        expect(mixedNet).toBeGreaterThanOrEqual(0);
        expect(mixedDep).toBe(mixedOracle.tier3Cents === 0 ? 0 : -mixedOracle.tier3Cents);

        const totalTxfNet = schedERecords.reduce((sum, r) => sum + r.amountCents, 0);
        const expectedTotalNet = mixedOracle.netCents + (includeExcludedAndStandard ? oracleStandardRentalNet(standard) : 0);
        expect(totalTxfNet).toBe(expectedTotalNet);
        expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(expectedTotalNet);
        expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();

        const coverage = describeTxfCoverage(input, result);
        expect(coverage.categories).toContain("schedule_e");
        expect(coverage.manualEntryNotices.some((notice) => notice.includes("280A(c)(5)"))).toBe(true);
      },
    });
  });

  it("property: reconcileTxfExport rejects injected excluded N326 rents, expenses, and N340 depreciation", () => {
    runProperty({
      name: "TXF reconciliation rejects injected excluded Section 280A records",
      runs: 60,
      baseSeed: 0x280a_0003,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const isMasters = rng.bool(0.5);
        const rentalDays = isMasters ? rng.int(1, 14) : 0;
        const personalDays = rng.int(15, 300);
        const prop = makeRawRental(rng, "99 Excluded Ct", rentalDays, personalDays);
        const injectedCode = rng.pick([326, 328, 334, 338, 340, 341, 502] as const);
        const injectedAmountCents = rng.cents(100, 15_000);
        return { taxYear, filingStatus, prop, injectedCode, injectedAmountCents };
      },
      check: ({ taxYear, filingStatus, prop, injectedCode, injectedAmountCents }) => {
        const input = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus,
          w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Corp", box1WagesCents: 60_000_00, box2FedWithheldCents: 7_000_00 }],
          scheduleEProperties: [prop],
        });
        const result = calculateReturn(input);
        const txf = exportTxf(input, result);
        expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();

        const signed = injectedCode === 326 ? injectedAmountCents : -injectedAmountCents;
        const abs = Math.abs(signed);
        const formatted = `${signed < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
        const injected = `${txf}\r\nTS\r\nN${injectedCode}\r\nC1\r\nL2\r\n$${formatted}\r\nPSchedule E rental\r\n^`;

        let caught: ExportReconciliationError | null = null;
        try {
          reconcileTxfExport(input, result, injected);
        } catch (err) {
          if (err instanceof ExportReconciliationError) caught = err;
        }
        expect(caught).not.toBeNull();
        expect(caught?.issues.some((issue) => issue.field === `N${injectedCode}`)).toBe(true);
        expect(caught?.issues.some((issue) => issue.code === "schedule_e_excluded_net_mismatch")).toBe(true);
      },
    });
  });
});
