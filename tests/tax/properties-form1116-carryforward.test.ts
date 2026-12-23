import { describe, expect, it } from "vitest";
import { FILING_STATUSES, type FilingStatus, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { directForeignTaxCreditCapCents } from "../../src/tax/credits.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

interface Case {
  taxYear: TaxYear;
  status: FilingStatus;
  wagesCents: number;
  foreignTaxCents: number;
  priorCents: number;
  passiveCents: number | undefined;
  roundingMode: "cents" | "wholeDollar";
}

function build(c: Case, priorCents: number | undefined): TaxReturnInputDraft {
  return {
    taxYear: c.taxYear,
    filingStatus: c.status,
    roundingMode: c.roundingMode,
    state: "NC",
    w2s: [{ id: "w", employer: "E", owner: "primary", box1WagesCents: c.wagesCents, box2FedWithheldCents: 0 }],
    form1099Divs: [{ id: "d", payer: "P", box1aOrdinaryDividendsCents: 500_000, box7ForeignTaxPaidCents: c.foreignTaxCents }],
    ...(priorCents !== undefined && { priorForeignTaxCreditCarryforwardCents: priorCents }),
    ...(c.passiveCents !== undefined && { foreignPassiveIncomeCents: c.passiveCents }),
  } as TaxReturnInputDraft;
}

function generate(rng: SeededRng, withPassive: boolean, withPrior: boolean): Case {
  const status = rng.pick(FILING_STATUSES);
  const capCents = directForeignTaxCreditCapCents(status);
  return {
    taxYear: rng.pick(TAX_YEARS),
    status,
    wagesCents: rng.int(5_000_000, 40_000_000),
    foreignTaxCents: withPassive ? rng.int(0, 2_000_000) : rng.int(1, capCents),
    priorCents: withPrior ? rng.int(1, 3_000_000) : 0,
    passiveCents: withPassive ? rng.int(100_000, 3_000_000) : undefined,
    roundingMode: "cents",
  };
}

describe("Form 1116 prior-year foreign tax credit carryforward", () => {
  it("disqualifies the direct-credit election and never claims the carryforward without passive income", () => {
    runProperty({
      name: "direct credit disqualified by carryforward",
      runs: 200,
      baseSeed: 0x1116_01,
      generate: (rng) => ({
        ...generate(rng, false, true),
        priorCents: rng.int(1, 49),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
      }),
      check: (c) => {
        const withPrior = calculateReturn(build(c, c.priorCents));
        const without = calculateReturn(build(c, 0));
        expect(withPrior.invariants.map((v) => v.code)).toContain("FTC_FORM_1116_REQUIRED");
        expect(without.invariants.map((v) => v.code)).not.toContain("FTC_FORM_1116_REQUIRED");
        expect(withPrior.federal.foreignTaxCreditCents).toBe(0);
        expect(without.federal.foreignTaxCreditCents).toBeGreaterThan(0);
        expect(withPrior.federal.form1116).toBeUndefined();
        expect(withPrior.federal.foreignTaxCreditCarryforwardOutCents).toBe(0);
      },
    });
  });

  it("conserves current-year taxes plus carryforward between allowed credit and carryforward out", () => {
    runProperty({
      name: "form 1116 conservation",
      runs: 200,
      baseSeed: 0x1116_02,
      generate: (rng) => generate(rng, true, rng.bool(0.8)),
      check: (c) => {
        const res = calculateReturn(build(c, c.priorCents));
        const f1116 = res.federal.form1116!;
        expect(f1116.priorCarryforwardCents).toBe(c.priorCents);
        expect(f1116.foreignTaxPaidCents).toBe(c.foreignTaxCents);
        expect(f1116.allowedCreditCents + f1116.carryforwardOutCents).toBe(c.foreignTaxCents + c.priorCents);
        expect(f1116.allowedCreditCents).toBeLessThanOrEqual(f1116.limitationCents);
        expect(res.federal.foreignTaxCreditCarryforwardOutCents).toBe(f1116.carryforwardOutCents);
        expect(res.invariants).toEqual([]);
      },
    });
  });

  it("a larger carryforward never lowers the allowed credit and never exceeds the limitation", () => {
    runProperty({
      name: "carryforward monotonicity",
      runs: 200,
      baseSeed: 0x1116_03,
      generate: (rng) => generate(rng, true, true),
      check: (c) => {
        const low = calculateReturn(build(c, 0)).federal.form1116!;
        const high = calculateReturn(build(c, c.priorCents)).federal.form1116!;
        expect(high.limitationCents).toBe(low.limitationCents);
        expect(high.allowedCreditCents).toBeGreaterThanOrEqual(low.allowedCreditCents);
        expect(high.allowedCreditCents).toBe(Math.min(c.foreignTaxCents + c.priorCents, high.limitationCents));
      },
    });
  });

  it("zero carryforward is identical to an omitted carryforward", () => {
    runProperty({
      name: "zero carryforward regression",
      runs: 200,
      baseSeed: 0x1116_04,
      generate: (rng) => generate(rng, rng.bool(), false),
      check: (c) => {
        expect(calculateReturn(build(c, 0))).toEqual(calculateReturn(build(c, undefined)));
      },
    });
  });
});
