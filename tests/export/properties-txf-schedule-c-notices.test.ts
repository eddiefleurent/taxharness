import { describe, expect, it } from "vitest";
import { describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import {
  type RoundingMode,
  type TaxReturnInput,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const ROUNDING_MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

function oracleLine(cents: number, mode: RoundingMode): number {
  return mode === "wholeDollar" ? Number(((BigInt(cents) + 50n) / 100n) * 100n) : cents;
}

function summaryCodeTotal(txf: string, code: number): number {
  let total = 0;
  for (const chunk of txf.split("\r\n^\r\n")) {
    const rows = chunk.split("\r\n");
    if (!rows.includes("TS") || !rows.includes(`N${code}`)) continue;
    const amount = rows.find((row) => row.startsWith("$"));
    total += Math.round(Number(amount?.slice(1) ?? "0") * 100);
  }
  return total;
}

function noticesFor(draft: TaxReturnInputDraft): string[] {
  const input: TaxReturnInput = TaxReturnInputSchema.parse(draft);
  return describeTxfCoverage(input, calculateReturn(input)).manualEntryNotices;
}

function business(id: string, extra: Record<string, unknown> = {}) {
  return { id, owner: "primary" as const, businessName: id, grossReceiptsCents: 90_000_00, ...extra };
}

describe("TXF Schedule C notices and spouse home office parity", () => {
  it("property: spouse-owned regular Form 8829 direct mortgage interest counts only on joint returns", () => {
    runProperty({
      name: "spouse regular 8829 matches engine net profit",
      runs: 40,
      baseSeed: 0x8829_0827,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(["mfs", "mfj"] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        scheduleCOwner: rng.pick(["primary", "spouse"] as const),
        hasPrimaryBusiness: rng.bool(),
        grossCents: rng.cents(20_000, 90_000),
        suppliesCents: rng.cents(100, 2_000),
        mortgageCents: rng.cents(200, 5_000),
      }),
      check: (c) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          roundingMode: c.roundingMode,
          scheduleCOwner: c.scheduleCOwner,
          scheduleCBusinesses: [
            business("spouse-biz", { owner: "spouse", grossReceiptsCents: c.grossCents }),
            ...(c.hasPrimaryBusiness
              ? [business("primary-biz", { grossReceiptsCents: c.grossCents, suppliesCents: c.suppliesCents })]
              : []),
          ],
          homeOffice: {
            owner: "spouse",
            method: "regular",
            squareFeet: 200,
            totalHomeSquareFeet: 2_000,
            directMortgageInterestCents: c.mortgageCents,
          },
        });
        const result = calculateReturn(input);
        const txf = exportTxf(input, result);
        const supplies = c.hasPrimaryBusiness ? oracleLine(c.suppliesCents, c.roundingMode) : 0;

        const joint = c.filingStatus === "mfj";
        const homeOffice = joint ? oracleLine(c.mortgageCents, c.roundingMode) : 0;
        const spouseNet = joint ? oracleLine(c.grossCents, c.roundingMode) : 0;
        const primaryNet = c.hasPrimaryBusiness ? oracleLine(c.grossCents, c.roundingMode) - supplies : 0;

        expect(result.federal.scheduleCNetProfitCents).toBe(spouseNet + primaryNet - homeOffice);
        expect(summaryCodeTotal(txf, 302)).toBe(0 - supplies - homeOffice);
        expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();
      },
    });
  });

  it("property: Section 195 notice appears only when a current-year startup deduction exists", () => {
    runProperty({
      name: "startup notice requires positive current-year deduction",
      runs: 24,
      baseSeed: 0x0195_0827,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        offsetYears: rng.pick([0, 1, 2]),
        costCents: rng.cents(1_000, 4_000),
        month: rng.int(1, 9),
      }),
      check: (c) => {
        const notices = noticesFor({
          taxYear: c.taxYear,
          filingStatus: "single",
          scheduleCBusinesses: [
            business("launch", {
              startupCosts: { totalCostCents: c.costCents, placedInServiceDate: `${c.taxYear + c.offsetYears}-0${c.month}-15` },
            }),
          ],
        });
        expect(notices.filter((n) => n.includes("Section 195")).length).toBe(c.offsetYears === 0 ? 1 : 0);
      },
    });
  });

  it("property: meals notice names the rate actually applied", () => {
    runProperty({
      name: "meals notice rate label",
      runs: 30,
      baseSeed: 0x2022_0827,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS), grossCents: rng.cents(100, 4_000), addStandard: rng.bool() }),
      check: (c) => {
        const notices = noticesFor({
          taxYear: c.taxYear,
          filingStatus: "single",
          scheduleCBusinesses: [
            business("diner", { grossMealsCents: c.grossCents, restaurantMeals2022: true }),
            ...(c.addStandard ? [business("cafe", { grossMealsCents: c.grossCents })] : []),
          ],
        });
        const meals = notices.find((n) => n.includes("Line 24b")) ?? "";
        const fullRate = c.taxYear === 2022;
        expect(meals.includes("100%")).toBe(fullRate);
        expect(meals.includes("50% cap")).toBe(!fullRate || c.addStandard);
      },
    });
  });

  it("property: excluded Augusta self-rental is never described as reflected in N302", () => {
    runProperty({
      name: "augusta rent is excluded from N302 wording",
      runs: 24,
      baseSeed: 0x280a_0827,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS), days: rng.int(1, 14), rentCents: rng.cents(100, 900), addPhone: rng.bool() }),
      check: (c) => {
        const notices = noticesFor({
          taxYear: c.taxYear,
          filingStatus: "single",
          scheduleCBusinesses: [
            business("host", {
              augustaRule: {
                daysRented: c.days,
                dailyFairMarketRentCents: c.rentCents,
                fairMarketRateDocumented: true,
                bonaFideBusinessMeetings: true,
              },
              ...(c.addPhone ? { phoneInternet: { phoneAnnualCents: 1_200_00, phoneBusinessUsePercent: 50 } } : {}),
            }),
          ],
        });
        const augusta = notices.filter((n) => n.includes("Augusta"));
        expect(augusta.length).toBe(1);
        expect(augusta[0]).toContain("not included in TXF N302");
        expect(augusta[0]).not.toContain("reflected in TXF N302");
        expect(notices.some((n) => n.includes("reflected in TXF N302"))).toBe(c.addPhone);
      },
    });
  });
});
