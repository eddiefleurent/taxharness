import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { applyForm8801Credit, calculateTentativeForm6251 } from "../../src/tax/form-6251.js";
import { runProperty } from "../helpers/property-harness.js";

type Status = FilingStatus | "qss";
type Year = 2025 | 2026;
const STATUSES: readonly Status[] = ["single", "mfj", "hoh", "mfs", "qss"];
const YEARS: readonly Year[] = [2025, 2026];

const AMT_LAW: Record<Year, Record<"joint" | "unmarried" | "separate", [number, number, number]>> = {
  2025: {
    joint: [13_700_000, 125_270_000, 23_910_000],
    unmarried: [8_810_000, 62_635_000, 23_910_000],
    separate: [6_850_000, 62_635_000, 11_955_000],
  },
  2026: {
    joint: [14_020_000, 100_000_000, 24_450_000],
    unmarried: [9_010_000, 50_000_000, 24_450_000],
    separate: [7_010_000, 50_000_000, 12_225_000],
  },
};
const PHASEOUT_PERCENT: Record<Year, bigint> = { 2025: 25n, 2026: 50n };

function law(year: Year, status: Status) {
  const key = status === "mfj" || status === "qss" ? "joint" : status === "mfs" ? "separate" : "unmarried";
  return AMT_LAW[year][key];
}

const half = (num: bigint, den: bigint) => Number((2n * num + den) / (2n * den));

function oracle(year: Year, status: Status, rawAmti: number) {
  const [exemption, threshold, rate28] = law(year, status);
  const pct = PHASEOUT_PERCENT[year];
  const zeroExemptionAt = BigInt(threshold) + (BigInt(exemption) * 100n) / pct;
  const mfsAdjustment =
    status === "mfs" ? Math.min(exemption, half(BigInt(Math.max(0, Number(BigInt(rawAmti) - zeroExemptionAt))) * pct, 100n)) : 0;
  const amti = rawAmti + mfsAdjustment;
  const allowed = Math.max(0, exemption - half(BigInt(Math.max(0, amti - threshold)) * pct, 100n));
  const excess = Math.max(0, amti - allowed);
  const low = BigInt(Math.min(excess, rate28));
  const high = BigInt(Math.max(0, excess - rate28));
  return { mfsAdjustment, amti, allowed, excess, tmt: half(low * 26n + high * 28n, 100n) };
}

function paramsFor(year: Year, status: Status) {
  return status === "qss" ? taxParamsFor(year, "mfj", true) : taxParamsFor(year, status);
}

describe("Form 6251 and Form 8801 across every filing status", () => {
  it("adds ISO, private-activity bond, QSBS, SALT and senior preferences through exemption and tax by status", () => {
    runProperty({
      name: "form-6251-all-status-preferences",
      runs: 400,
      baseSeed: 0x6251_0005,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        status: rng.pick(STATUSES),
        ti: rng.int(0, 150_000_000),
        iso: rng.pick([0, rng.int(1, 80_000_000)]),
        pab: rng.pick([0, rng.int(1, 2_000_000)]),
        qsbs: rng.pick([0, rng.int(1, 30_000_000)]),
        salt: rng.int(0, 4_040_000),
        taxes: rng.int(0, 300_000),
        senior: rng.pick([0, rng.int(1, 1_200_000)]),
        credit: rng.int(1, 6_000_000),
        netRegular: rng.int(0, 60_000_000),
      }),
      check: ({ year, status, ti, iso, pab, qsbs, salt, taxes, senior, credit, netRegular }) => {
        const tentative = calculateTentativeForm6251(
          {
            isoBargainElementCents: iso,
            privateActivityBondInterestCents: pab,
            qsbsAmtPreferenceCents: qsbs,
            priorYearAmtCreditCents: credit,
            taxableIncomeBeforeFloorCents: ti,
            taxableIncomeCents: ti,
            netCapitalGainCents: 0,
            deductionUsed: "itemized",
            deductionCents: 5_000_000,
            saltCappedCents: salt,
            otherTaxesCents: taxes,
            seniorDeductionCents: senior,
            taxAfterForeignCreditCents: 0,
            appliedForeignTaxCreditCents: 0,
          },
          paramsFor(year, status),
          "cents",
          makeLineMath("cents"),
        );
        const expected = oracle(year, status, ti + salt + taxes + senior + iso + pab + qsbs);
        expect(tentative?.baseExemptionCents).toBe(law(year, status)[0]);
        const form = applyForm8801Credit(tentative!, netRegular);
        expect(form.mfsHighIncomeAdjustmentCents).toBe(expected.mfsAdjustment);
        expect(form.amtiCents).toBe(expected.amti);
        expect(form.exemptionCents).toBe(expected.allowed);
        expect(form.amtTaxableExcessCents).toBe(expected.excess);
        expect(form.tentativeMinimumTaxCents).toBe(expected.tmt);
        const used = Math.min(credit, Math.max(0, netRegular - expected.tmt));
        expect(form.priorYearAmtCreditUsedCents).toBe(used);
        expect(form.amtCreditCarryforwardOutCents).toBe(credit - used);
        expect(form.form8801NetRegularTaxCents).toBe(netRegular);
      },
    });
  });

  it("keeps Form 8801 credit conservation and the no-credit-while-AMT rule through the full return for every status", () => {
    runProperty({
      name: "form-8801-engine-all-status",
      runs: 120,
      baseSeed: 0x8801_0005,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        status: rng.pick(STATUSES),
        wages: rng.int(5_000_000, 90_000_000),
        iso: rng.pick([0, rng.int(1, 60_000_000)]),
        credit: rng.int(1, 8_000_000),
      }),
      check: ({ year, status, wages, iso, credit }) => {
        const draft: TaxReturnInputDraft = {
          taxYear: year,
          filingStatus: status === "qss" ? "mfj" : status,
          ...(status === "qss" && { qualifyingSurvivingSpouse: true }),
          state: "none",
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: wages, box2FedWithheldCents: 0 }],
          isoBargainElementCents: iso,
          priorYearAmtCreditCents: credit,
        };
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);
        const form = result.federal.form6251!;
        expect(form.priorYearAmtCreditAvailableCents).toBe(credit);
        expect(form.priorYearAmtCreditUsedCents + form.amtCreditCarryforwardOutCents).toBe(credit);
        const room = Math.max(0, (form.form8801NetRegularTaxCents ?? 0) - form.tentativeMinimumTaxCents);
        expect(form.priorYearAmtCreditUsedCents).toBe(Math.min(credit, room));
        if (form.amtCents > 0) expect(form.priorYearAmtCreditUsedCents).toBe(0);
        const expected = oracle(year, status, form.amtiCents - form.mfsHighIncomeAdjustmentCents);
        expect(form.mfsHighIncomeAdjustmentCents).toBe(expected.mfsAdjustment);
        expect(form.exemptionCents).toBe(expected.allowed);
      },
    });
  });
});
