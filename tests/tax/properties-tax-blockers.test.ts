import { describe, expect, it } from "vitest";
import { ExtractedW2Schema, toEngineRecords } from "../../src/ai/extracted.js";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { TAX_PARAMS } from "../../src/tax/core/params.js";
import { type TaxReturnInputDraft, TaxYearSchema } from "../../src/tax/core/schemas.js";
import {
  DIRECT_FOREIGN_TAX_CREDIT_CAP_MFJ_CENTS,
  DIRECT_FOREIGN_TAX_CREDIT_CAP_OTHER_CENTS,
  directForeignTaxCreditCapCents,
} from "../../src/tax/credits.js";
import { calculateReturn, mulRateHalfUp } from "../../src/tax/engine.js";

type Owner = "primary" | "spouse";
const YEARS = TaxYearSchema.options.map((o) => o.value);

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Rng {
  private readonly rand: () => number;
  constructor(seed: number) {
    this.rand = mulberry32(seed);
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.rand() * (max - min + 1));
  }
  bool(p = 0.5): boolean {
    return this.rand() < p;
  }
  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)]!;
  }
}

function forAll(runs: number, baseSeed: number, check: (rng: Rng, seed: number) => void): void {
  for (let trial = 0; trial < runs; trial++) {
    const seed = (baseSeed + trial) >>> 0;
    try {
      check(new Rng(seed), seed);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`failed at trial ${trial} (seed=${seed}): ${reason}`);
    }
  }
}

const BIG_WAGES_CENTS = 90_000_000;

function divRecords(rng: Rng, totalCents: number): NonNullable<TaxReturnInputDraft["form1099Divs"]> {
  const count = rng.int(1, 6);
  const parts: number[] = Array.from({ length: count }, () => 0);
  let left = totalCents;
  for (let i = 0; i < count - 1; i++) {
    const part = rng.int(0, left);
    parts[i] = part;
    left -= part;
  }
  parts[count - 1] = left;
  return parts.map((cents, i) => ({
    id: `d${i}`,
    payer: `P${i}`,
    box1aOrdinaryDividendsCents: i === 0 ? 1_000_000 : 0,
    box7ForeignTaxPaidCents: cents,
  }));
}

function ftcInput(year: number, divs: NonNullable<TaxReturnInputDraft["form1099Divs"]>): TaxReturnInputDraft {
  return {
    taxYear: year as TaxReturnInputDraft["taxYear"],
    w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: BIG_WAGES_CENTS, box2FedWithheldCents: 0 }],
    form1099Divs: divs,
  };
}

describe("Launch blocker 1: Form 1116 direct-credit cap", () => {
  it("TB-1: the credit never exceeds the direct-credit cap and Form 1116 is flagged exactly above it", () => {
    forAll(300, 0x1116, (rng) => {
      const year = rng.pick(YEARS);
      const total = rng.bool(0.3)
        ? rng.pick([
            0,
            1,
            DIRECT_FOREIGN_TAX_CREDIT_CAP_MFJ_CENTS - 1,
            DIRECT_FOREIGN_TAX_CREDIT_CAP_MFJ_CENTS,
            DIRECT_FOREIGN_TAX_CREDIT_CAP_MFJ_CENTS + 1,
          ])
        : rng.int(0, 400_000);
      const res = calculateReturn(ftcInput(year, divRecords(rng, total)));
      const flagged = res.invariants.some((v) => v.code === "FTC_FORM_1116_REQUIRED");
      expect(res.federal.foreignTaxCreditCents).toBe(Math.min(total, DIRECT_FOREIGN_TAX_CREDIT_CAP_MFJ_CENTS));
      expect(res.federal.foreignTaxCreditCents).toBeLessThanOrEqual(DIRECT_FOREIGN_TAX_CREDIT_CAP_MFJ_CENTS);
      expect(flagged).toBe(total > DIRECT_FOREIGN_TAX_CREDIT_CAP_MFJ_CENTS);
    });
  });

  it("TB-2: the cap is $600 MFJ and $300 for every other filing status", () => {
    expect(directForeignTaxCreditCapCents("mfj")).toBe(60_000);
    expect(DIRECT_FOREIGN_TAX_CREDIT_CAP_OTHER_CENTS).toBe(30_000);
  });

  it("TB-3: total tax rises by exactly the credit that the cap removes", () => {
    forAll(200, 0x2116, (rng) => {
      const year = rng.pick(YEARS);
      const excess = rng.int(1, 300_000);
      const capped = calculateReturn(ftcInput(year, divRecords(rng, DIRECT_FOREIGN_TAX_CREDIT_CAP_MFJ_CENTS + excess)));
      const atCap = calculateReturn(ftcInput(year, divRecords(rng, DIRECT_FOREIGN_TAX_CREDIT_CAP_MFJ_CENTS)));
      expect(capped.federal.totalTaxCents).toBe(atCap.federal.totalTaxCents);
      expect(atCap.invariants.some((v) => v.code === "FTC_FORM_1116_REQUIRED")).toBe(false);
    });
  });
});

interface W2Spec {
  owner: Owner;
  box4: number;
}

function ssInput(year: number, specs: readonly W2Spec[]): TaxReturnInputDraft {
  return {
    taxYear: year as TaxReturnInputDraft["taxYear"],
    w2s: specs.map((s, i) => ({
      id: `w${i}`,
      owner: s.owner,
      employer: `E${i}`,
      box1WagesCents: 20_000_000,
      box2FedWithheldCents: 1_000_000,
      socialSecurityTaxWithheldCents: s.box4,
    })),
  };
}

function expectedExcessCredit(year: number, specs: readonly W2Spec[]): number {
  const max = TAX_PARAMS[year as keyof typeof TAX_PARAMS].federal.maxSocialSecurityTaxCents;
  let credit = 0;
  for (const owner of ["primary", "spouse"] as const) {
    const mine = specs.filter((s) => s.owner === owner);
    if (mine.length < 2) continue;
    credit += Math.max(0, mine.reduce((a, s) => a + s.box4, 0) - max);
  }
  return credit;
}

function randomSpecs(rng: Rng, year: number): W2Spec[] {
  const max = TAX_PARAMS[year as keyof typeof TAX_PARAMS].federal.maxSocialSecurityTaxCents;
  const count = rng.int(1, 5);
  return Array.from({ length: count }, () => ({
    owner: rng.pick(["primary", "spouse"] as const),
    box4: rng.bool(0.2) ? rng.pick([0, max, max - 1]) : rng.int(0, max),
  }));
}

describe("Launch blocker 2: excess Social Security credit", () => {
  it("TB-4: the maximum Social Security tax is exactly 6.2% of the OASDI wage base for every year", () => {
    for (const year of YEARS) {
      const f = TAX_PARAMS[year].federal;
      expect(f.maxSocialSecurityTaxCents).toBe(mulRateHalfUp(f.oasdiWageBaseCents, 62, 1000));
    }
    expect(TAX_PARAMS[2022].federal.maxSocialSecurityTaxCents).toBe(911_400);
    expect(TAX_PARAMS[2023].federal.maxSocialSecurityTaxCents).toBe(993_240);
    expect(TAX_PARAMS[2024].federal.maxSocialSecurityTaxCents).toBe(1_045_320);
    expect(TAX_PARAMS[2025].federal.maxSocialSecurityTaxCents).toBe(1_091_820);
    expect(TAX_PARAMS[2026].federal.maxSocialSecurityTaxCents).toBe(1_143_900);
  });

  it("TB-5: the credit sums per-owner excess over multiple employers and never pools spouses", () => {
    forAll(400, 0x5502, (rng) => {
      const year = rng.pick(YEARS);
      const specs = randomSpecs(rng, year);
      const res = calculateReturn(ssInput(year, specs));
      expect(res.federal.excessSocialSecurityCreditCents).toBe(expectedExcessCredit(year, specs));
    });
  });

  it("maps the excess Social Security credit to Form 1040 lines 31 and 32", () => {
    forAll(300, 0x104031, (rng) => {
      const max = TAX_PARAMS[2025].federal.maxSocialSecurityTaxCents;
      const input: TaxReturnInputDraft = {
        ...ssInput(2025, [
          { owner: "primary", box4: max },
          { owner: "primary", box4: rng.bool(0.2) ? 0 : rng.int(1, 300_000) },
        ]),
        roundingMode: rng.pick(["cents", "wholeDollar"]),
      };
      const result = calculateReturn(input);
      const credit = result.federal.excessSocialSecurityCreditCents;
      const expected = credit > 0 ? formatIrsDollarString(credit, result.federal.roundingMode) : undefined;
      const { text } = mapForm1040Fields(input, result);
      expect(text[FORM_1040_FIELDS.line31Schedule3Payments]).toBe(expected);
      expect(text[FORM_1040_FIELDS.line32OtherPayments]).toBe(expected);
    });
  });

  it("TB-6: the credit is a refundable payment that moves total payments and the refund one-for-one", () => {
    forAll(300, 0x5503, (rng) => {
      const year = rng.pick(YEARS);
      const specs = randomSpecs(rng, year);
      const withBox4 = calculateReturn(ssInput(year, specs));
      const withoutBox4 = calculateReturn(
        ssInput(
          year,
          specs.map((s) => ({ ...s, box4: 0 })),
        ),
      );
      const credit = withBox4.federal.excessSocialSecurityCreditCents;
      expect(withoutBox4.federal.excessSocialSecurityCreditCents).toBe(0);
      expect(withBox4.federal.totalTaxCents).toBe(withoutBox4.federal.totalTaxCents);
      expect(withBox4.federal.totalPaymentsCents).toBe(withoutBox4.federal.totalPaymentsCents + credit);
      expect(withBox4.federal.refundOrOwedCents).toBe(withoutBox4.federal.refundOrOwedCents + credit);
    });
  });

  it("TB-7: one employer per owner never earns a credit and warns when it over-withholds", () => {
    forAll(300, 0x5504, (rng) => {
      const year = rng.pick(YEARS);
      const max = TAX_PARAMS[year].federal.maxSocialSecurityTaxCents;
      const primary = rng.int(0, max + 500_000);
      const spouse = rng.int(0, max + 500_000);
      const res = calculateReturn(
        ssInput(year, [
          { owner: "primary", box4: primary },
          { owner: "spouse", box4: spouse },
        ]),
      );
      const warned = res.warnings.filter((w) => w.code === "SINGLE_EMPLOYER_EXCESS_SOCIAL_SECURITY").length;
      expect(res.federal.excessSocialSecurityCreditCents).toBe(0);
      expect(warned).toBe(Number(primary > max) + Number(spouse > max));
    });
  });

  it("TB-8: W-2 Box 4 reaches the engine record and blank maps to zero", () => {
    forAll(100, 0x5505, (rng) => {
      const box4 = rng.bool(0.3) ? null : rng.int(0, 1_200_000);
      const parsed = ExtractedW2Schema.parse({
        id: "w",
        owner: "primary",
        employer: "E",
        box1WagesCents: 5_000_000,
        box2FedWithheldCents: 0,
        box4SsWithheldCents: box4,
      });
      const converted = toEngineRecords({ kind: "w2", records: [parsed] });
      if (converted.kind !== "w2") throw new Error("expected w2");
      expect(converted.records[0]!.socialSecurityTaxWithheldCents).toBe(box4 ?? 0);
    });
  });
});

describe("Launch blocker 5: lump-sum guards", () => {
  it("TB-9: raw itemized and adjustment lump sums warn exactly when positive and never become hard invariants", () => {
    forAll(300, 0x7705, (rng) => {
      const year = rng.pick(YEARS);
      const itemized = rng.bool(0.5) ? 0 : rng.int(1, 90_000_00);
      const adjustments = rng.bool(0.5) ? 0 : rng.int(1, 40_000_00);
      const res = calculateReturn({
        taxYear: year,
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
        itemizedDeductionsCents: itemized,
        adjustmentsToIncomeCents: adjustments,
      });
      const codes = res.warnings.map((w) => w.code);
      expect(codes.includes("LUMP_SUM_ITEMIZED_DEDUCTIONS")).toBe(itemized > 0);
      expect(codes.includes("LUMP_SUM_ADJUSTMENTS_TO_INCOME")).toBe(adjustments > 0);
      expect(res.invariants).toEqual([]);
    });
  });

  it("TB-10: warnings are deterministic and carry cents and codes only", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      w2s: [{ id: "Jane Q Public", owner: "primary", employer: "Acme", box1WagesCents: 1, box2FedWithheldCents: 0 }],
      itemizedDeductionsCents: 5_000_000,
      adjustmentsToIncomeCents: 700_000,
    };
    const a = calculateReturn(input).warnings;
    const b = calculateReturn(input).warnings;
    expect(a).toEqual(b);
    expect(JSON.stringify(a)).not.toMatch(/Jane|Acme/);
  });
});
