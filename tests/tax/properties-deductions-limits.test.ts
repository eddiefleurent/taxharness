import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { FILING_STATUSES, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateQbiDeduction } from "../../src/tax/form-8995a.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const dollars = (amount: number) => amount * 100;
const wage = (
  box1WagesCents: number,
  id = "w",
  owner: "primary" | "spouse" = "primary",
  box12?: NonNullable<TaxReturnInputDraft["w2s"]>[number]["box12"],
) => ({ id, employer: "Synthetic employer", owner, box1WagesCents, box2FedWithheldCents: 0, box12 });

const hsaLimits = {
  2022: { self: 3650, family: 7300 },
  2023: { self: 3850, family: 7750 },
  2024: { self: 4150, family: 8300 },
  2025: { self: 4300, family: 8550 },
  2026: { self: 4400, family: 8750 },
};

describe.each(TAX_YEARS)("federal deduction limits in %i", (taxYear) => {
  describe.each(FILING_STATUSES)("%s", (filingStatus) => {
    const base = { taxYear, filingStatus, state: "none" } as const;
    const mfs = filingStatus === "mfs";
    const salt =
      taxYear < 2025
        ? { cap: mfs ? 5_000 : 10_000, start: 0, end: 0 }
        : taxYear === 2025
          ? { cap: mfs ? 20_000 : 40_000, start: mfs ? 250_000 : 500_000, end: mfs ? 350_000 : 600_000 }
          : { cap: mfs ? 20_200 : 40_400, start: mfs ? 252_500 : 505_000, end: mfs ? 353_833.34 : 606_333.34 };

    it("applies the SALT phase-down and floor, and caps all structured deductions", () => {
      runProperty({
        name: "Schedule A worksheet limits and deduction selection",
        runs: 48,
        baseSeed: 0x5a17_1000,
        generate: (rng) => ({
          agi: rng.pick([
            rng.int(0, 75_000_000),
            Math.max(0, dollars(salt.start) + rng.int(-101, 101)),
            Math.max(0, Math.round(dollars(salt.end)) + rng.int(-101, 101)),
          ]),
          step: rng.int(1, 1_000_000),
          taxes: rng.pick([0, rng.int(1, 6_000_000), dollars(70_000)]),
          medical: rng.int(0, 8_000_000),
          cash: rng.int(0, 70_000_000),
          noncash: rng.int(0, 50_000_000),
          mortgage: rng.int(0, 6_000_000),
          other: rng.int(0, 1_000_000),
        }),
        check: ({ agi, step, taxes, medical, cash, noncash, mortgage, other }) => {
          const run = (income: number, stateAndLocalTaxesCents: number) =>
            calculateReturn({
              ...base,
              w2s: [wage(income)],
              itemizedDeductionsCents: 999_000_000,
              scheduleA: {
                stateAndLocalTaxesCents,
                medicalExpensesCents: medical,
                charitableCashCents: cash,
                charitableNonCashCents: noncash,
                mortgageInterestCents: mortgage,
                otherItemizedCents: other,
              },
            });
          const result = run(agi, taxes);
          const breakdown = result.federal.scheduleA!;
          expect(breakdown.saltLimitCents).toBeGreaterThanOrEqual(dollars(mfs ? 5000 : 10_000));
          expect(breakdown.saltLimitCents).toBeLessThanOrEqual(dollars(salt.cap));
          expect(breakdown.saltCappedCents).toBe(Math.min(taxes, breakdown.saltLimitCents));
          expect(breakdown.medicalDeductibleCents).toBeGreaterThanOrEqual(0);
          expect(breakdown.medicalDeductibleCents).toBeLessThanOrEqual(medical);
          expect(breakdown.charitableCashDeductibleCents).toBeGreaterThanOrEqual(0);
          expect(breakdown.charitableCashDeductibleCents).toBeLessThanOrEqual(cash);
          expect(breakdown.charitableNonCashDeductibleCents).toBeGreaterThanOrEqual(0);
          expect(breakdown.charitableNonCashDeductibleCents).toBeLessThanOrEqual(noncash);
          expect(breakdown.itemizedBeforeSection68Cents).toBe(
            breakdown.saltCappedCents +
              breakdown.medicalDeductibleCents +
              breakdown.charitableCashDeductibleCents +
              breakdown.charitableNonCashDeductibleCents +
              mortgage +
              other,
          );
          if (taxYear < 2026) expect(breakdown.section68ReductionCents).toBe(0);
          expect(breakdown.section68ReductionCents).toBeGreaterThanOrEqual(0);
          expect(breakdown.section68ReductionCents).toBeLessThanOrEqual(breakdown.itemizedBeforeSection68Cents);
          expect(breakdown.itemizedDeductionsCents).toBe(breakdown.itemizedBeforeSection68Cents - breakdown.section68ReductionCents);
          expect(result.federal.deductionCents).toBe(
            Math.max(taxParamsFor(taxYear, filingStatus).federal.standardDeductionCents, breakdown.itemizedDeductionsCents),
          );
          expect(run(agi + step, taxes).federal.scheduleA!.saltCappedCents).toBeLessThanOrEqual(breakdown.saltCappedCents);
          expect(run(agi, taxes + step).federal.scheduleA!.itemizedDeductionsCents).toBeGreaterThanOrEqual(
            breakdown.itemizedDeductionsCents,
          );
          expect(result.warnings.some(({ code }) => code === "LUMP_SUM_ITEMIZED_DEDUCTIONS")).toBe(false);
          expect(result.invariants).toEqual([]);
        },
      });
      const lumpSum = calculateReturn({ ...base, itemizedDeductionsCents: dollars(50_000) });
      expect(lumpSum.federal.deductionCents).toBe(dollars(50_000));
      expect(lumpSum.federal.scheduleA).toBeUndefined();
      const capAt = (income: number) =>
        calculateReturn({ ...base, w2s: [wage(income)], scheduleA: { stateAndLocalTaxesCents: dollars(50_000) } }).federal.scheduleA!
          .saltCappedCents;
      expect(capAt(dollars(salt.start))).toBe(dollars(salt.cap));
      expect(capAt(dollars(salt.start + 100))).toBe(dollars(salt.cap - (taxYear < 2025 ? 0 : mfs ? 15 : 30)));
      expect(capAt(Math.round(dollars(salt.end)))).toBe(dollars(mfs ? 5000 : 10_000));
    });

    it("uses the annual HSA limit and each included W-2 Box 12 W amount", () => {
      for (const coverage of ["self", "family"] as const) {
        runProperty({
          name: "HSA payroll and direct contributions conserve the annual limit",
          runs: 36,
          baseSeed: 0x8889_2100,
          generate: (rng) => ({
            age55OrOlder: rng.bool(),
            employer: rng.int(0, 1_200_000),
            direct: rng.int(0, 1_200_000),
            step: rng.int(1, 1_200_000),
          }),
          check: ({ age55OrOlder, employer, direct, step }) => {
            const limit = dollars(hsaLimits[taxYear][coverage] + (age55OrOlder ? 1000 : 0));
            const run = (payroll: number, directContributionsCents: number) => {
              const part = Math.floor(payroll / 2);
              return calculateReturn({
                ...base,
                w2s: [
                  wage(dollars(80_000), "1", "primary", [{ code: " w ", amountCents: part }]),
                  wage(0, "2", "primary", [
                    { code: "W", amountCents: payroll - part },
                    { code: "DD", amountCents: step },
                  ]),
                  ...(filingStatus === "mfj" ? [] : [wage(0, "3", "spouse", [{ code: "W", amountCents: step }])]),
                ],
                adjustmentsToIncomeCents: 500,
                hsa: { coverage, age55OrOlder, directContributionsCents },
              });
            };
            const result = run(employer, direct);
            const expected = Math.min(direct, Math.max(0, limit - employer));
            expect(result.federal.hsa!.primary).toMatchObject({
              annualLimitCents: limit,
              employerBox12WCents: employer,
              directContributionsCents: direct,
              deductionCents: expected,
              excessContributionCents: Math.max(0, direct + employer - limit),
            });
            expect(result.federal.adjustmentsCents).toBe(expected + 500);
            expect(result.federal.agiCents).toBe(dollars(80_000) + Math.max(0, employer - limit) - expected - 500);
            expect(result.warnings.some(({ code }) => code === "HSA_EXCESS_CONTRIBUTION")).toBe(direct + employer > limit);
            expect(result.invariants).toEqual([]);
            expect(run(employer + step, direct).federal.hsa!.deductionCents).toBeLessThanOrEqual(expected);
            expect(run(employer, direct + step).federal.hsa!.deductionCents).toBeGreaterThanOrEqual(expected);
            expect(run(0, limit).warnings.some(({ code }) => code === "HSA_EXCESS_CONTRIBUTION")).toBe(false);
            expect(run(0, limit + 1).warnings.some(({ code }) => code === "HSA_EXCESS_CONTRIBUTION")).toBe(true);
          },
        });
      }
    });

    it("phases out the passive rental allowance using pre-loss MAGI and preserves the suspended loss", () => {
      const start = dollars(mfs ? 50_000 : 100_000);
      const end = dollars(mfs ? 75_000 : 150_000);
      runProperty({
        name: "Form 8582 participation, MAGI and carried loss",
        runs: 48,
        baseSeed: 0x8582_2100,
        generate: (rng) => ({
          magi: rng.pick([rng.int(0, end * 2), start + rng.int(-101, 101), end + rng.int(-101, 101)]),
          loss: rng.int(1, dollars(50_000)),
          adjustment: rng.int(0, 200_000),
          active: rng.pick([undefined, true, false]),
          livedApart: rng.pick([undefined, true, false]),
          step: rng.int(1, 1_000_000),
        }),
        check: ({ magi, loss, adjustment, active, livedApart, step }) => {
          const run = (income: number, scheduleEOrdinaryIncomeCents: number) =>
            calculateReturn({
              ...base,
              w2s: [wage(income + adjustment)],
              adjustmentsToIncomeCents: adjustment,
              scheduleEActiveRentalParticipation: active,
              scheduleEMfsLivedApartAllYear: livedApart,
              scheduleEOrdinaryIncomeCents,
            });
          const allowance =
            active !== false && (!mfs || livedApart === true) ? Math.floor((Math.max(0, end - Math.max(start, magi)) + 1) / 2) : 0;
          const allowedLoss = Math.min(loss, allowance);
          const { federal, warnings, invariants } = run(magi, -loss);
          expect(federal.scheduleEOrdinaryIncomeCents).toBe(allowedLoss === 0 ? 0 : -allowedLoss);
          expect(federal.passiveLossDisallowedCents - federal.scheduleEOrdinaryIncomeCents).toBe(loss);
          expect(federal.agiCents).toBe(magi - allowedLoss);
          expect(warnings.some(({ code }) => code === "PASSIVE_LOSS_LIMITED_FORM_8582")).toBe(allowedLoss < loss);
          expect(invariants).toEqual([]);
          expect(run(magi + step, -loss).federal.passiveLossDisallowedCents).toBeGreaterThanOrEqual(federal.passiveLossDisallowedCents);
          expect(run(magi, -(loss + step)).federal.scheduleEOrdinaryIncomeCents).toBeLessThanOrEqual(federal.scheduleEOrdinaryIncomeCents);
          expect(run(magi, loss).federal.scheduleEOrdinaryIncomeCents).toBe(loss);
        },
      });
      const rentalAt = (income: number) =>
        calculateReturn({
          ...base,
          w2s: [wage(income)],
          scheduleEMfsLivedApartAllYear: true,
          scheduleEOrdinaryIncomeCents: -dollars(30_000),
        }).federal.scheduleEOrdinaryIncomeCents;
      expect(rentalAt(start)).toBe(-dollars(mfs ? 12_500 : 25_000));
      expect(rentalAt(end - 2)).toBe(-1);
      expect(rentalAt(end)).toBe(0);
    });

    it("applies the minimum to eligible QBI at the threshold without changing the loss carryforward", () => {
      runProperty({
        name: "QBI minimum, prior losses and taxable income limit",
        runs: 48,
        baseSeed: 0x8995_2100,
        generate: (rng) => ({
          netQbi: rng.pick([99_999, 100_000, 100_001, rng.int(-120_000, 350_000)]),
          taxable: rng.pick([0, 1, 39_999, 40_000, 40_001, rng.int(0, 3_000_000)]),
          carry: rng.int(0, 300_000),
          reit: rng.int(0, 250_000),
          capitalGain: rng.int(0, 300_000),
          active: rng.bool(),
        }),
        check: ({ netQbi, taxable, carry, reit, capitalGain, active }) => {
          const calc = (currentNet: number, qbiMaterialParticipation: boolean) =>
            calculateQbiDeduction(
              TaxReturnInputSchema.parse({ ...base, priorQbiLossCarryforwardCents: carry, qbiMaterialParticipation }),
              taxParamsFor(taxYear, filingStatus),
              {
                taxableIncomeBeforeQbiCents: taxable,
                netCapitalGainCents: capitalGain,
                scheduleCNetProfitCents: currentNet + carry,
                deductibleHalfSeTaxCents: 0,
                section199aDividendsCents: reit,
              },
              makeLineMath("cents"),
            );
          const result = calc(netQbi, active);
          const minimumEligible = taxYear === 2026 && active && netQbi >= 100_000;
          expect(result.qbiDeductionCents).toBeGreaterThanOrEqual(0);
          expect(result.qbiDeductionCents).toBeLessThanOrEqual(Math.max(taxable, minimumEligible ? 40_000 : 0));
          expect(result.qbiLossCarryforwardOutCents).toBe(Math.max(0, -netQbi));
          expect(calc(netQbi + 1, active).qbiDeductionCents).toBeGreaterThanOrEqual(result.qbiDeductionCents);
          if (minimumEligible) {
            expect(result.qbiDeductionCents).toBeGreaterThanOrEqual(40_000);
          }
          if (netQbi <= 0 && reit === 0) expect(result.qbiDeductionCents).toBe(0);
        },
      });
      const cliffAt = (netQbi: number, qbiMaterialParticipation: boolean) =>
        calculateQbiDeduction(
          TaxReturnInputSchema.parse({ ...base, qbiMaterialParticipation }),
          taxParamsFor(taxYear, filingStatus),
          {
            taxableIncomeBeforeQbiCents: dollars(10_000),
            netCapitalGainCents: dollars(10_000),
            scheduleCNetProfitCents: netQbi,
            deductibleHalfSeTaxCents: 0,
            section199aDividendsCents: 0,
          },
          makeLineMath("cents"),
        ).qbiDeductionCents;
      expect(cliffAt(99_999, true)).toBe(0);
      expect(cliffAt(100_000, true)).toBe(taxYear === 2026 ? 40_000 : 0);
      expect(cliffAt(100_000, false)).toBe(0);
      const income = dollars(1_000_000);
      const highIncome = { ...base, w2s: [wage(income)], scheduleCNetProfitCents: dollars(10_000) };
      expect(calculateReturn(highIncome).federal.qbiDeductionCents).toBe(taxYear === 2026 ? dollars(400) : 0);
      expect(calculateReturn({ ...highIncome, qbiIsSstb: true }).federal.qbiDeductionCents).toBe(0);
    });
  });
});

describe.each(TAX_YEARS)("household interactions in %i", (taxYear) => {
  it("applies an agreed family split and reserves each HSA catch-up for its own account", () => {
    runProperty({
      name: "HSA spouse contributions and per-account excess",
      runs: 48,
      baseSeed: 0x8889_a110,
      generate: (rng) => ({
        split: rng.int(0, dollars(hsaLimits[taxYear].family)),
        spousePayroll: rng.int(0, dollars(12_000)),
        primaryDirect: rng.int(0, dollars(12_000)),
        spouseDirect: rng.int(0, dollars(12_000)),
      }),
      check: ({ split, spousePayroll, primaryDirect, spouseDirect }) => {
        const familyLimit = dollars(hsaLimits[taxYear].family);
        const input = {
          taxYear,
          state: "none",
          w2s: [wage(0, "spouse", "spouse", [{ code: "W", amountCents: spousePayroll }])],
          hsa: {
            coverage: "family",
            spouseCoverage: "self",
            spouseAge55OrOlder: true,
            primaryFamilyLimitCents: split,
            directContributionsCents: primaryDirect,
            spouseDirectContributionsCents: spouseDirect,
          },
        } satisfies TaxReturnInputDraft;
        const { federal } = calculateReturn({ ...input, filingStatus: "mfj" });
        const result = federal.hsa!;
        const spouseLimit = familyLimit - split + dollars(1000);
        expect(result.primary.annualLimitCents).toBe(split);
        expect(result.spouse!.annualLimitCents).toBe(spouseLimit);
        expect(result.deductionCents).toBe(
          Math.min(split, primaryDirect) + Math.min(Math.max(0, spouseLimit - spousePayroll), spouseDirect),
        );
        expect(result.excessContributionCents).toBe(
          Math.max(0, primaryDirect - split) + Math.max(0, spouseDirect + spousePayroll - spouseLimit),
        );
        const separate = calculateReturn({ ...input, filingStatus: "mfs" }).federal.hsa!;
        expect(separate.deductionCents).toBe(Math.min(primaryDirect, split));
        expect(separate.spouse).toBeUndefined();
        const equal = calculateReturn({ ...input, filingStatus: "mfj", hsa: { ...input.hsa, primaryFamilyLimitCents: undefined } }).federal
          .hsa!;
        expect(equal.primary.annualLimitCents).toBe(familyLimit / 2);
        expect(equal.spouse!.annualLimitCents).toBe(familyLimit / 2 + dollars(1000));
        const separateSelf = calculateReturn({ ...input, filingStatus: "mfj", hsa: { ...input.hsa, coverage: "self" } }).federal.hsa!;
        expect(separateSelf.primary.annualLimitCents).toBe(dollars(hsaLimits[taxYear].self));
        expect(separateSelf.spouse!.annualLimitCents).toBe(dollars(hsaLimits[taxYear].self + 1000));
      },
    });
  });

  it.each(ROUNDING_MODES)("feeds HSA into rental MAGI and Schedule A, and QBI into taxable income in %s mode", (roundingMode) => {
    const result = calculateReturn({
      taxYear,
      roundingMode,
      state: "none",
      filingStatus: "single",
      w2s: [wage(dollars(151_000))],
      hsa: { coverage: "self", directContributionsCents: dollars(3000) },
      scheduleEOrdinaryIncomeCents: -dollars(6000),
      scheduleA: { medicalExpensesCents: dollars(15_000) },
    });
    expect(result.federal.passiveLossDisallowedCents).toBe(dollars(5000));
    expect(result.federal.agiCents).toBe(dollars(147_000));
    expect(result.federal.scheduleA!.medicalDeductibleCents).toBe(dollars(3975));

    const business = calculateReturn({
      taxYear,
      roundingMode,
      state: "none",
      filingStatus: "single",
      w2s: [wage(dollars(30_000))],
      scheduleCNetProfitCents: dollars(1200),
    }).federal;
    expect(business.qbiDeductionCents).toBe(
      taxYear === 2026
        ? dollars(400)
        : makeLineMath(roundingMode).applyRationalRate(dollars(1200) - business.deductibleHalfSeTaxCents, 1n, 5n),
    );
    expect(business.taxableIncomeCents).toBe(business.agiCents - business.deductionCents - business.qbiDeductionCents);
  });

  it("includes Schedule E passive rental income in NIIT (Form 8960 Line 4a)", () => {
    runProperty({
      name: `niit schedule e ${taxYear}`,
      runs: 60,
      baseSeed: 0x8960_0001 + taxYear,
      generate: (rng) => ({
        status: rng.pick(FILING_STATUSES),
        wages: dollars(rng.int(220_000, 350_000)),
        interest: dollars(rng.int(0, 25_000)),
        scheduleE: dollars(rng.int(1_000, 40_000)),
      }),
      check: ({ status, wages, interest, scheduleE }) => {
        const threshold = status === "mfj" ? dollars(250_000) : status === "mfs" ? dollars(125_000) : dollars(200_000);
        const result = calculateReturn({
          taxYear,
          state: "none",
          filingStatus: status,
          w2s: [wage(wages)],
          form1099Ints: interest > 0 ? [{ id: "i1", payer: "Bank", box1InterestCents: interest }] : [],
          scheduleEOrdinaryIncomeCents: scheduleE,
        }).federal;
        const magiOver = Math.max(0, result.agiCents - threshold);
        const expectedBase = Math.min(interest + scheduleE, magiOver);
        expect(result.niitCents).toBe(Math.round(expectedBase * 0.038));
      },
    });
  });
});
