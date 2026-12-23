import { describe, expect, it } from "vitest";
import { mapScheduleSeFields, SCHEDULE_SE_FIELDS } from "../../src/export/federal/f1040sse-fields.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const WAGE_BASE_DOLLARS = { 2025: 176_100, 2026: 184_500 } as const;
const YEARS = [2025, 2026] as const;

function halfUp(cents: bigint, numerator: bigint, denominator: bigint): bigint {
  return (2n * cents * numerator + denominator) / (2n * denominator);
}

function printedScheduleSe(taxYear: 2025 | 2026, profitCents: number, line8aCents: number) {
  const line6 = halfUp(BigInt(profitCents), 9235n, 10000n);
  const room = BigInt(WAGE_BASE_DOLLARS[taxYear]) * 100n - BigInt(line8aCents);
  const line9 = room > 0n ? room : 0n;
  const line10 = halfUp(line6 < line9 ? line6 : line9, 124n, 1000n);
  const line11 = halfUp(line6, 29n, 1000n);
  return { line9: Number(line9), line10: Number(line10), line12: Number(line10 + line11) };
}

function dollars(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function railReturn(taxYear: 2025 | 2026, profitCents: number, rrtaCents: number, box3Cents: number) {
  const input = TaxReturnInputSchema.parse({
    taxYear,
    filingStatus: "single",
    state: "none",
    scheduleCNetProfitCents: profitCents,
    w2s: [
      {
        id: "rail",
        owner: "primary",
        employer: "Railroad",
        box1WagesCents: rrtaCents,
        box2FedWithheldCents: 0,
        rrtaCompensationCents: rrtaCents,
      },
      { id: "side", owner: "primary", employer: "Acme", box1WagesCents: box3Cents, box2FedWithheldCents: 0, box3SsWagesCents: box3Cents },
    ],
  });
  return { input, result: calculateReturn(input) };
}

describe("Railroad retirement tier 1 compensation uses up the social security wage base", () => {
  it("matches the printed Schedule SE lines 8a through 12 for 2025 and 2026", () => {
    runProperty({
      name: "Schedule SE line 8a includes RRTA tier 1 compensation",
      runs: 60,
      baseSeed: 1341,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        profitCents: rng.int(1_000_00, 250_000_00),
        rrtaCents: rng.int(1_00, 220_000_00),
        box3Cents: rng.int(1_00, 30_000_00),
      }),
      check: ({ year, profitCents, rrtaCents, box3Cents }) => {
        const expected = printedScheduleSe(year, profitCents, rrtaCents + box3Cents);
        const { input, result } = railReturn(year, profitCents, rrtaCents, box3Cents);
        expect(result.federal.seTaxCents).toBe(expected.line12);

        const fields = mapScheduleSeFields(input, result);
        const line8a = year === 2026 ? "topmostSubform[0].Page1[0].f1_14[0]" : SCHEDULE_SE_FIELDS.line8aSsWages;
        expect(fields.text[line8a]).toBe(dollars(rrtaCents + box3Cents));
        expect(fields.text[SCHEDULE_SE_FIELDS.line8dTotalWages]).toBe(dollars(rrtaCents + box3Cents));
        expect(fields.text[SCHEDULE_SE_FIELDS.line9RemainingOasdiBase]).toBe(dollars(expected.line9));
        expect(fields.text[SCHEDULE_SE_FIELDS.line10SocialSecurityTax]).toBe(dollars(expected.line10));
        expect(fields.divergence).toBeUndefined();
      },
    });
  });

  it("does not ask a railroad employee to enter a blank W-2 Box 3", () => {
    for (const year of YEARS) {
      const { result } = railReturn(year, 50_000_00, 60_000_00, 1_000_00);
      expect(result.warnings.map((w) => w.code)).not.toContain("W2_BOX3_MISSING_WITH_SE_TAX");
    }
  });

  it("limits Form 4137 and Form 8919 social security tax by RRTA compensation", () => {
    runProperty({
      name: "Forms 4137 and 8919 line 8 include RRTA",
      runs: 40,
      baseSeed: 4137,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        rrtaCents: rng.int(1_00, 220_000_00),
        tipsCents: rng.int(1_00, 20_000_00),
        wagesCents: rng.int(1_00, 40_000_00),
      }),
      check: ({ year, rrtaCents, tipsCents, wagesCents }) => {
        const result = calculateReturn(
          TaxReturnInputSchema.parse({
            taxYear: year,
            filingStatus: "single",
            state: "none",
            w2s: [
              {
                id: "rail",
                owner: "primary",
                employer: "Railroad",
                box1WagesCents: rrtaCents,
                box2FedWithheldCents: 0,
                rrtaCompensationCents: rrtaCents,
              },
            ],
            form4137: { cashTipsReceivedCents: tipsCents },
            form8919: { totalWagesCents: wagesCents, reasonCode: "A" },
          }),
        );
        const base = WAGE_BASE_DOLLARS[year] * 100;
        const taxableTips = Math.min(tipsCents, Math.max(0, base - rrtaCents));
        const taxableWages = Math.min(wagesCents, Math.max(0, base - rrtaCents - taxableTips));
        expect(result.federal.form4137?.owners[0]?.line10SsTaxableTipsCents).toBe(taxableTips);
        expect(result.federal.form8919?.owners[0]?.line10SsTaxableWagesCents).toBe(taxableWages);
      },
    });
  });
});
