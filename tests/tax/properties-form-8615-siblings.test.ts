import { describe, expect, it } from "vitest";
import { FORM_8615_FIELDS, mapForm8615Fields } from "../../src/export/federal/f8615-fields.js";
import { TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { REFERENCE_ORDINARY_PERCENTS, type RefStatus, referenceYearParams } from "../helpers/oracle-reference-params.js";
import { runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

const d = (dollars: number): number => dollars * 100;
const CODE = "FORM_8615_SIBLING_PREFERENTIAL_REVIEW";
const PARENT_STATUSES = ["single", "mfj", "hoh", "mfs"] as const;
const KIDDIE_BASE_CENTS: Record<TaxYear, number> = { 2022: d(1_150), 2023: d(1_250), 2024: d(1_300), 2025: d(1_350), 2026: d(1_350) };

interface Gains {
  qualifiedDividendsCents: number;
  netCapitalGainCents: number;
  rate28GainCents: number;
  unrecapturedSection1250GainCents: number;
}

interface Scenario {
  year: TaxYear;
  parentStatus: RefStatus;
  interestCents: number;
  childDividendsCents: number;
  parentTaxableCents: number;
  parentPreferentialCents: number;
  siblingLine7Cents: number;
  sibling: Gains;
}

const NO_GAINS: Gains = { qualifiedDividendsCents: 0, netCapitalGainCents: 0, rate28GainCents: 0, unrecapturedSection1250GainCents: 0 };

const halfUp = (numerator: bigint, denominator: bigint): number => Number((2n * numerator + denominator) / (2n * denominator));

function sliceNumerator(from: number, to: number, tops: readonly number[], percents: readonly number[]): bigint {
  let floor = 0;
  let total = 0n;
  percents.forEach((percent, index) => {
    const top = tops[index] ?? Number.MAX_SAFE_INTEGER;
    const width = Math.min(to, top) - Math.max(from, floor);
    if (width > 0) total += BigInt(width) * BigInt(percent);
    floor = top;
  });
  return total;
}

function oracleTax(year: TaxYear, status: RefStatus, taxable: number, gains: { net: number; r28: number; u1250: number }): number {
  const params = referenceYearParams(year);
  const ordinaryTops = params.ordinaryTopsCents[status];
  const ordinary = (amount: number): number => halfUp(sliceNumerator(0, amount, ordinaryTops, REFERENCE_ORDINARY_PERCENTS), 100n);
  const net = Math.min(gains.net, taxable);
  if (net <= 0) return ordinary(taxable);
  const u1250 = Math.min(gains.u1250, gains.net);
  const r28 = Math.min(gains.r28, gains.net - u1250);
  const adjusted = gains.net - u1250 - r28;
  const special = u1250 > 0 || r28 > 0;
  const base = special
    ? Math.max(0, taxable - gains.net, Math.min(ordinaryTops[3] ?? 0, taxable - Math.min(adjusted, taxable)))
    : taxable - net;
  const available = taxable - base;
  const lowRate = Math.min(available, special ? adjusted : net);
  const at25 = Math.max(0, u1250 - Math.max(0, gains.net - available));
  const at28 = special ? available - lowRate - at25 : 0;
  const low = halfUp(sliceNumerator(base, base + lowRate, params.ltcgTopsCents[status], [0, 15, 20]), 100n);
  const worksheet = ordinary(base) + low + halfUp(BigInt(at25), 4n) + halfUp(BigInt(at28) * 7n, 25n);
  return Math.min(ordinary(taxable), worksheet);
}

function expected8615(s: Scenario) {
  const base = KIDDIE_BASE_CENTS[s.year];
  const second = base * 2;
  const unearned = s.interestCents + s.childDividendsCents;
  const childTaxable = unearned - base;
  const line5 = unearned - second;
  const childInLine5 =
    s.childDividendsCents === 0 ? 0 : s.childDividendsCents - halfUp(BigInt(second) * BigInt(s.childDividendsCents), BigInt(unearned));
  const line8 = line5 + s.parentTaxableCents + s.siblingLine7Cents;
  const siblingPreferential = s.sibling.qualifiedDividendsCents + s.sibling.netCapitalGainCents;
  const preferentialOnLine8 = Math.min(line8, s.parentPreferentialCents + childInLine5 + siblingPreferential);
  const line9 = oracleTax(s.year, s.parentStatus, line8, {
    net: preferentialOnLine8,
    r28: s.sibling.rate28GainCents,
    u1250: s.sibling.unrecapturedSection1250GainCents,
  });
  const line10 = oracleTax(s.year, s.parentStatus, s.parentTaxableCents, {
    net: Math.min(s.parentTaxableCents, s.parentPreferentialCents),
    r28: 0,
    u1250: 0,
  });
  const line11 = Math.max(0, line9 - line10);
  const line13 = halfUp(BigInt(line11) * BigInt(line5), BigInt(line5 + s.siblingLine7Cents));
  const line15 = oracleTax(s.year, "single", childTaxable - line5, {
    net: Math.max(0, Math.min(childTaxable - line5, s.childDividendsCents - childInLine5)),
    r28: 0,
    u1250: 0,
  });
  const line17 = oracleTax(s.year, "single", childTaxable, { net: s.childDividendsCents, r28: 0, u1250: 0 });
  return { preferentialOnLine8, line8, line9, line10, line11, line13, line15, line18: Math.max(line13 + line15, line17) };
}

function draft(s: Scenario, sibling: Gains | undefined, roundingMode: "cents" | "wholeDollar" = "cents") {
  return TaxReturnInputSchema.parse({
    taxYear: s.year,
    filingStatus: "single",
    primaryClaimable: true,
    roundingMode,
    state: "none",
    form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: s.interestCents }],
    form1099Divs: [
      {
        id: "div-1",
        payer: "Broker",
        box1aOrdinaryDividendsCents: s.childDividendsCents,
        box1bQualifiedDividendsCents: s.childDividendsCents,
      },
    ],
    form8615: {
      childSubjectToKiddieTax: true,
      parentFilingStatus: s.parentStatus,
      parentTaxableIncomeCents: s.parentTaxableCents,
      parentQualifiedDividendsAndLtcgCents: s.parentPreferentialCents,
      otherChildrenNetUnearnedIncomeCents: s.siblingLine7Cents,
      ...(sibling && { otherChildrenPreferentialIncome: sibling }),
    },
  });
}

function generate(rng: SeededRng, year: TaxYear): Scenario {
  const siblingLine7Cents = rng.cents(100, 250_000);
  const qualifiedDividendsCents = rng.int(0, siblingLine7Cents);
  const netCapitalGainCents = rng.int(0, siblingLine7Cents - qualifiedDividendsCents);
  const rate28GainCents = rng.bool(0.6) ? rng.int(0, netCapitalGainCents) : 0;
  return {
    year,
    parentStatus: rng.pick(PARENT_STATUSES),
    interestCents: rng.cents(8_000, 90_000),
    childDividendsCents: rng.bool(0.5) ? rng.cents(100, 30_000) : 0,
    parentTaxableCents: rng.cents(0, 800_000),
    parentPreferentialCents: rng.cents(0, 200_000),
    siblingLine7Cents,
    sibling: {
      qualifiedDividendsCents,
      netCapitalGainCents,
      rate28GainCents,
      unrecapturedSection1250GainCents: rng.bool(0.6) ? rng.int(0, netCapitalGainCents - rate28GainCents) : 0,
    },
  };
}

function assertComputed(s: Scenario): void {
  const input = draft(s, s.sibling);
  const result = calculateReturn(input);
  const f = result.federal.form8615;
  const want = expected8615(s);
  expect(f).toMatchObject({
    line8ParentPlusChildrenTaxableIncomeCents: want.line8,
    parentPlusChildPreferentialOnLine8Cents: want.preferentialOnLine8,
    line9TaxOnLine8Cents: want.line9,
    line10ParentTaxOnLine6Cents: want.line10,
    line11TentativeParentTaxCents: want.line11,
    line13AllocableParentalTaxCents: want.line13,
    line15TaxOnLine14Cents: want.line15,
    line18FinalTaxCents: want.line18,
  });
  expect(result.federal.incomeTaxCents).toBe(want.line18);
  expect(result.federal.ordinaryTaxCents + result.federal.preferentialTaxCents).toBe(want.line18);
  expect(result.invariants).toEqual([]);
  expect(result.warnings.map((w) => w.code)).not.toContain(CODE);
  expect(filingReadiness(input, result).reasons.map((r) => r.code)).not.toContain(CODE);
}

const fixed = (year: TaxYear, sibling: Gains): Scenario => ({
  year,
  parentStatus: "mfj",
  interestCents: d(20_000),
  childDividendsCents: 0,
  parentTaxableCents: d(200_000),
  parentPreferentialCents: 0,
  siblingLine7Cents: d(40_000),
  sibling,
});

describe("Form 8615 sibling preferential income", () => {
  it("stays blocked across 2022-2026 when the sibling preferential inputs are omitted", () => {
    for (const year of TAX_YEARS) {
      const input = draft(fixed(year, NO_GAINS), undefined);
      const result = calculateReturn(input);
      expect(result.warnings.map((w) => w.code)).toContain(CODE);
      const readiness = filingReadiness(input, result);
      expect(readiness.status).toBe("draft");
      expect(readiness.reasons.map((r) => r.code)).toContain(CODE);
    }
  });

  it("explicit zeros clear the block and compute the exact tax in every year", () => {
    for (const year of TAX_YEARS) {
      const scenario = fixed(year, NO_GAINS);
      assertComputed(scenario);
      const input = draft(scenario, NO_GAINS);
      expect(filingReadiness(input, calculateReturn(input)).reasons.filter((r) => r.code.startsWith("FORM_8615"))).toEqual([]);
    }
  });

  it("nonzero sibling qualified dividends, capital gain, 25% and 28% gain match an independent worksheet oracle", () => {
    for (const year of TAX_YEARS) {
      runProperty({
        name: `form-8615-sibling-preferential-${year}`,
        runs: 120,
        baseSeed: 0x8615_5000 + year,
        generate: (rng) => generate(rng, year),
        check: assertComputed,
      });
    }
  });

  it("each sibling gain class moves line 9 in the statutory direction", () => {
    for (const year of TAX_YEARS) {
      const line9 = (sibling: Partial<Gains>) =>
        calculateReturn(draft(fixed(year, NO_GAINS), { ...NO_GAINS, ...sibling })).federal.form8615?.line9TaxOnLine8Cents ?? -1;
      const ordinary = line9({});
      const qualified = line9({ qualifiedDividendsCents: d(30_000) });
      const longTerm = line9({ netCapitalGainCents: d(30_000) });
      const collectibles = line9({ netCapitalGainCents: d(30_000), rate28GainCents: d(30_000) });
      const unrecaptured = line9({ netCapitalGainCents: d(30_000), unrecapturedSection1250GainCents: d(30_000) });
      expect(qualified).toBe(longTerm);
      expect(longTerm).toBeLessThan(unrecaptured);
      expect(unrecaptured).toBeLessThanOrEqual(collectibles);
      expect(collectibles).toBeLessThanOrEqual(ordinary);
    }
  });

  it("whole-dollar mode keeps sibling-preferential results whole and fills the line 9 worksheet checkbox and amounts", () => {
    for (const year of TAX_YEARS) {
      const sibling = { ...NO_GAINS, qualifiedDividendsCents: d(9_000) + 49, netCapitalGainCents: d(6_000) + 51 };
      const input = draft(fixed(year, sibling), sibling, "wholeDollar");
      const result = calculateReturn(input);
      const f = result.federal.form8615;
      expect(f?.parentPlusChildPreferentialOnLine8Cents).toBe(d(15_001));
      expect((f?.line9TaxOnLine8Cents ?? -1) % 100).toBe(0);
      expect((f?.line18FinalTaxCents ?? -1) % 100).toBe(0);
      const mapped = mapForm8615Fields(input, result);
      expect(mapped.checkboxes[FORM_8615_FIELDS.line9QdcgWorksheetCheckbox]).toBe(true);
      expect(mapped.text[FORM_8615_FIELDS.line9TaxOnLine8]).toBe(((f?.line9TaxOnLine8Cents ?? 0) / 100).toLocaleString("en-US"));
    }
  });

  it("rejects sibling gains that are partial or exceed their containing amounts", () => {
    const scenario = fixed(2025, NO_GAINS);
    const attempts: unknown[] = [
      { qualifiedDividendsCents: 0, netCapitalGainCents: 0, rate28GainCents: 0 },
      { ...NO_GAINS, qualifiedDividendsCents: d(30_000), netCapitalGainCents: d(10_000) + 1 },
      { ...NO_GAINS, netCapitalGainCents: d(10), rate28GainCents: d(6), unrecapturedSection1250GainCents: d(4) + 1 },
    ];
    const base = draft(scenario, NO_GAINS);
    for (const otherChildrenPreferentialIncome of attempts) {
      const parsed = TaxReturnInputSchema.safeParse({ ...base, form8615: { ...base.form8615, otherChildrenPreferentialIncome } });
      expect(parsed.success).toBe(false);
    }
  });
});
