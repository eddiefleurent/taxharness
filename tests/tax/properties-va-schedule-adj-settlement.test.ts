import { describe, expect, it } from "vitest";
import { gradeHousehold } from "../../scripts/eval/taxcalcbench/compare.js";
import { Fields } from "../../scripts/eval/taxcalcbench/fields.js";
import { vaScheduleAdjInputs } from "../../scripts/eval/taxcalcbench/va-inputs.js";
import { mapVa760Fields, VA_760_FIELDS } from "../../src/export/states/state-field-maps.js";
import { d, sumSafeCents } from "../../src/tax/core/index.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { summarizeMultiStateReturns } from "../../src/tax/states/apportionment.js";
import { runProperty } from "../helpers/property-harness.js";

function vaInput(filingStatus: FilingStatus, wagesCents: number, extra: Partial<TaxReturnInputDraft> = {}) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus,
    state: "VA",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "E",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        state: "VA",
        box17StateWithheldCents: d(500),
      },
    ],
    ...extra,
  });
}

function line(lines: readonly { line: string; amountCents: number }[], num: string): number | undefined {
  return lines.find((entry) => entry.line === num)?.amountCents;
}

function balance(result: ReturnType<typeof calculateReturn>): number {
  return result.state.refundCents - result.state.amountOwedCents;
}

describe("Virginia Schedule ADJ inputs and Form 760 settlement lines", () => {
  it("wires Schedule ADJ additions, subtractions and deductions into lines 2, 7/9 and 13/14 exactly", () => {
    runProperty({
      name: "VA-P6 Schedule ADJ additions/subtractions/deductions",
      runs: 40,
      baseSeed: 0x5641_0006,
      generate: (rng) => ({
        status: rng.pick(["single", "mfj", "hoh"] as const),
        wagesCents: d(rng.int(70_000, 140_000)),
        additions: d(rng.int(0, 4_000)),
        subtractions: d(rng.int(0, 4_000)),
        deductions: d(rng.int(0, 4_000)),
      }),
      check: ({ status, wagesCents, additions, subtractions, deductions }) => {
        const base = calculateReturn(vaInput(status, wagesCents));
        const adj = calculateReturn(
          vaInput(status, wagesCents, {
            vaScheduleAdj: { additionsCents: additions, subtractionsCents: subtractions, deductionsCents: deductions },
          }),
        );
        const delta = (num: string) => (line(adj.state.lines, num) ?? 0) - (line(base.state.lines, num) ?? 0);
        expect(line(adj.state.lines, "2")).toBe(additions);
        expect(line(adj.state.lines, "4")).toBe(0);
        expect(line(adj.state.lines, "5")).toBe(0);
        expect(delta("7")).toBe(subtractions);
        expect(delta("9")).toBe(additions - subtractions);
        expect(delta("13")).toBe(deductions);
        expect(delta("14")).toBe(deductions);
        expect(delta("15")).toBe(additions - subtractions - deductions);
        expect(adj.invariants).toEqual([]);
      },
    });
  });

  it("reports signed Virginia AGI and taxable income while taxing and exposing only non-negative taxable income", () => {
    runProperty({
      name: "VA-P7 Signed VAGI and taxable income",
      runs: 40,
      baseSeed: 0x5641_0007,
      generate: (rng) => ({ wagesCents: d(rng.int(5_000, 20_000)), excess: d(rng.int(1, 30_000)), primaryAge: rng.pick([40, 70]) }),
      check: ({ wagesCents, excess, primaryAge }) => {
        const input = vaInput("single", wagesCents, { primaryAge, vaScheduleAdj: { subtractionsCents: wagesCents + excess } });
        const result = calculateReturn(input);
        const l9 = line(result.state.lines, "9") ?? Number.NaN;
        const l14 = line(result.state.lines, "14") ?? Number.NaN;
        const l15 = line(result.state.lines, "15") ?? Number.NaN;
        expect(l9).toBeLessThan(0);
        expect(l15).toBe(sumSafeCents([l9, -l14]));
        expect(l15).toBeLessThan(0);
        expect(result.state.taxableIncomeCents).toBe(0);
        expect(line(result.state.lines, "16")).toBe(0);
        expect(result.invariants).toEqual([]);
        const cells = gradeHousehold("synthetic-va", "va", "<ReturnState/>", input, result, new Map());
        expect(cells.find((c) => c.label === "VA Form 760 line 15")?.actual).toBe(Math.round(l15 / 100));
        expect(cells.find((c) => c.label === "VA Form 760 line 9")?.actual).toBe(Math.round(l9 / 100));
      },
    });
  });

  it("folds consumer's use tax into line 33 and the settlement, and always emits line 33", () => {
    runProperty({
      name: "VA-P8 Consumer's use tax line 33",
      runs: 40,
      baseSeed: 0x5641_0008,
      generate: (rng) => ({
        status: rng.pick(["single", "mfj", "mfs"] as const),
        wagesCents: d(rng.int(20_000, 120_000)),
        useTax: d(rng.int(0, 900)),
      }),
      check: ({ status, wagesCents, useTax }) => {
        const base = calculateReturn(vaInput(status, wagesCents));
        const withUseTax = calculateReturn(vaInput(status, wagesCents, useTax > 0 ? { stateUseTaxCents: { VA: useTax } } : {}));
        expect(line(base.state.lines, "33")).toBe(0);
        expect(line(withUseTax.state.lines, "33")).toBe(useTax);
        expect(balance(withUseTax)).toBe(balance(base) - useTax);
        const settled = balance(withUseTax);
        expect(line(withUseTax.state.lines, settled >= 0 ? "36" : "35")).toBe(Math.abs(settled));
        expect(withUseTax.state.totalTaxCents).toBe(base.state.totalTaxCents);
      },
    });
  });

  it("keeps quarterly estimates on line 20 and adds prior-year credit and extension payments on lines 21/22 and total payments", () => {
    runProperty({
      name: "VA-P9 Lines 20/21/22 separation",
      runs: 40,
      baseSeed: 0x5641_0009,
      generate: (rng) => ({
        wagesCents: d(rng.int(30_000, 100_000)),
        estimated: d(rng.int(0, 2_000)),
        prior: d(rng.int(0, 800)),
        extension: d(rng.int(0, 800)),
      }),
      check: ({ wagesCents, estimated, prior, extension }) => {
        const base = calculateReturn(
          vaInput("single", wagesCents, estimated > 0 ? { stateEstimatedPaymentsCents: { VA: estimated } } : {}),
        );
        const input = vaInput("single", wagesCents, {
          ...(estimated > 0 ? { stateEstimatedPaymentsCents: { VA: estimated } } : {}),
          statePriorYearAppliedCents: { VA: prior },
          stateExtensionPaymentsCents: { VA: extension },
        });
        const result = calculateReturn(input);
        expect(result.state.estimatedPaymentsCents).toBe(estimated);
        expect(line(result.state.lines, "21")).toBe(prior > 0 ? prior : undefined);
        expect(line(result.state.lines, "22")).toBe(extension > 0 ? extension : undefined);
        expect(balance(result)).toBe(balance(base) + prior + extension);
        const cells = gradeHousehold("synthetic-va", "va", "<ReturnState/>", input, result, new Map());
        const l23 = line(result.state.lines, "23") ?? 0;
        expect(cells.find((c) => c.label === "VA Form 760 line 20")?.actual).toBe(Math.round(estimated / 100));
        expect(cells.find((c) => c.label === "VA Form 760 line 26")?.actual).toBe(
          Math.round(sumSafeCents([result.state.withholdingCents, estimated, prior, extension, l23]) / 100),
        );
      },
    });
  });

  it("routes every Form 1099 Virginia withholding to line 19a and only the spouse's W-2 withholding to line 19b", () => {
    runProperty({
      name: "VA-P10 19a/19b convention",
      runs: 40,
      baseSeed: 0x5641_000a,
      generate: (rng) => ({
        primaryW2: d(rng.int(0, 900)),
        spouseW2: d(rng.int(0, 900)),
        primary1099: d(rng.int(0, 400)),
        spouse1099: d(rng.int(0, 400)),
      }),
      check: ({ primaryW2, spouseW2, primary1099, spouse1099 }) => {
        const w2 = (owner: "primary" | "spouse", wh: number) => ({
          id: `w-${owner}`,
          owner,
          employer: "E",
          box1WagesCents: d(40_000),
          box2FedWithheldCents: 0,
          state: "VA",
          box17StateWithheldCents: wh,
        });
        const nec = (owner: "primary" | "spouse", wh: number) => ({
          id: `n-${owner}`,
          owner,
          payer: "Client",
          box1NonemployeeCompensationCents: d(1_000),
          state: "VA",
          stateWithheldCents: wh,
        });
        const input = vaInput("mfj", d(40_000), {
          w2s: [w2("primary", primaryW2), w2("spouse", spouseW2)],
          form1099Necs: [nec("primary", primary1099), nec("spouse", spouse1099)],
        });
        const result = calculateReturn(input);
        const cells = gradeHousehold("synthetic-va", "va", "<ReturnState/>", input, result, new Map());
        const cell = (n: string) => cells.find((c) => c.label === `VA Form 760 line ${n}`)?.actual;
        expect(cell("19a")).toBe(Math.round((primaryW2 + primary1099 + spouse1099) / 100));
        expect(cell("19b")).toBe(Math.round(spouseW2 / 100));
      },
    });
  });

  it("excludes Schedule ADJ additions from AFAGI so the full age deduction survives additions", () => {
    runProperty({
      name: "VA-P11 AFAGI excludes additions",
      runs: 40,
      baseSeed: 0x5641_000b,
      generate: (rng) => ({ additions: d(rng.int(0, 20_000)) }),
      check: ({ additions }) => {
        const base = calculateReturn(vaInput("single", d(45_000), { primaryAge: 70 }));
        const withAdditions = calculateReturn(
          vaInput("single", d(45_000), { primaryAge: 70, vaScheduleAdj: { additionsCents: additions } }),
        );
        expect(line(base.state.lines, "4")).toBe(d(12_000));
        expect(line(withAdditions.state.lines, "4")).toBe(d(12_000));
        expect(sumSafeCents([line(withAdditions.state.lines, "9") ?? 0, -(line(base.state.lines, "9") ?? 0)])).toBe(additions);
        expect(withAdditions.invariants).toEqual([]);
      },
    });
    const tenK = calculateReturn(vaInput("single", d(45_000), { primaryAge: 70, vaScheduleAdj: { additionsCents: d(10_000) } }));
    const zero = calculateReturn(vaInput("single", d(45_000), { primaryAge: 70 }));
    expect(sumSafeCents([line(tenK.state.lines, "9") ?? 0, -(line(zero.state.lines, "9") ?? 0)])).toBe(d(10_000));
  });

  it("applies prior-year credit, extension payments, and use tax to part-year and nonresident results", () => {
    runProperty({
      name: "VA-P12 Apportioned settlement",
      runs: 40,
      baseSeed: 0x5641_000c,
      generate: (rng) => ({
        residency: rng.pick(["part_year", "nonresident"] as const),
        wagesCents: d(rng.int(30_000, 80_000)),
        prior: d(rng.int(0, 800)),
        extension: d(rng.int(0, 800)),
        useTax: d(rng.int(0, 900)),
      }),
      check: ({ residency, wagesCents, prior, extension, useTax }) => {
        const entry = { state: "VA" as const, residency, stateSourceIncomeCents: wagesCents };
        const base = calculateReturn(vaInput("single", wagesCents, { partYearStates: [entry] }));
        const settled = calculateReturn(
          vaInput("single", wagesCents, {
            partYearStates: [entry],
            statePriorYearAppliedCents: { VA: prior },
            stateExtensionPaymentsCents: { VA: extension },
            stateUseTaxCents: { VA: useTax },
          }),
        );
        const baseReturn = base.stateReturns![0]!;
        const settledReturn = settled.stateReturns![0]!;
        const baseBalance = sumSafeCents([baseReturn.refundCents, -baseReturn.amountOwedCents]);
        const settledBalance = sumSafeCents([settledReturn.refundCents, -settledReturn.amountOwedCents]);
        expect(settledBalance).toBe(sumSafeCents([baseBalance, prior, extension, -useTax]));
        expect(line(settledReturn.lines, "21")).toBe(prior > 0 ? prior : undefined);
        expect(line(settledReturn.lines, "22")).toBe(extension > 0 ? extension : undefined);
        expect(line(settledReturn.lines, "33")).toBe(useTax);
        expect(settledReturn.totalTaxCents).toBe(baseReturn.totalTaxCents);
        expect(settled.invariants).toEqual([]);
      },
    });
  });

  it("applies prior-year credit, extension payments, and use tax to a full-year VA resident in a multi-state return with and without other-state credit", () => {
    runProperty({
      name: "VA-P13 Full-year VA multi-state settlement",
      runs: 40,
      baseSeed: 0x5641_000d,
      generate: (rng) => ({
        wagesCents: d(rng.int(60_000, 120_000)),
        sourceCents: d(rng.int(10_000, 40_000)),
        prior: d(rng.int(1, 800)),
        extension: d(rng.int(1, 800)),
        useTax: d(rng.int(1, 900)),
      }),
      check: ({ wagesCents, sourceCents, prior, extension, useTax }) => {
        const adjustment = sumSafeCents([prior, extension, -useTax]);
        for (const scenario of [
          { work: "MD" as const, paid: d(500) },
          { work: "DC" as const, paid: 0 },
        ]) {
          const build = (settled: boolean) =>
            TaxReturnInputSchema.parse({
              taxYear: 2025,
              filingStatus: "single",
              state: "VA",
              w2s: [
                {
                  id: "w",
                  owner: "primary",
                  employer: "Synthetic",
                  state: scenario.work,
                  box1WagesCents: wagesCents,
                  box2FedWithheldCents: 0,
                },
              ],
              partYearStates: [
                { state: "VA", residency: "full_year" },
                {
                  state: scenario.work,
                  residency: "nonresident",
                  stateSourceIncomeCents: sourceCents,
                  doubleTaxedIncomeCents: sourceCents,
                  actualOtherStateTaxPaidCents: scenario.paid,
                },
              ],
              ...(settled
                ? {
                    statePriorYearAppliedCents: { VA: prior },
                    stateExtensionPaymentsCents: { VA: extension },
                    stateUseTaxCents: { VA: useTax },
                  }
                : {}),
            });
          const base = calculateReturn(build(false));
          const settled = calculateReturn(build(true));
          const findVa = (result: ReturnType<typeof calculateReturn>) => result.stateReturns!.find((row) => row.code === "VA")!;
          const baseVa = findVa(base);
          const settledVa = findVa(settled);
          const rowBalance = (row: { refundCents: number; amountOwedCents: number }) =>
            sumSafeCents([row.refundCents, -row.amountOwedCents]);
          expect(rowBalance(settledVa)).toBe(sumSafeCents([rowBalance(baseVa), adjustment]));
          expect(settledVa.paymentsAdjustmentCents ?? 0).toBe(adjustment);
          expect(settledVa.otherStateTaxCreditCents).toBe(baseVa.otherStateTaxCreditCents);
          if (scenario.work === "MD") expect(settledVa.otherStateTaxCreditCents).toBeGreaterThan(0);
          else expect(settledVa.otherStateTaxCreditCents).toBe(0);
          expect(line(settledVa.lines, "21")).toBe(prior);
          expect(line(settledVa.lines, "22")).toBe(extension);
          expect(line(settledVa.lines, "33")).toBe(useTax);
          const otherBalance = (result: ReturnType<typeof calculateReturn>) =>
            rowBalance(result.stateReturns!.find((row) => row.code === scenario.work)!);
          expect(otherBalance(settled)).toBe(otherBalance(base));
          const baseSummary = summarizeMultiStateReturns(base.stateReturns!);
          const summary = summarizeMultiStateReturns(settled.stateReturns!);
          expect(summary.netBalanceCents).toBe(sumSafeCents([baseSummary.netBalanceCents, adjustment]));
          expect(summary.totalPaymentsCents).toBe(sumSafeCents([baseSummary.totalPaymentsCents, adjustment]));
          expect(sumSafeCents([summary.totalRefundCents, -summary.totalAmountOwedCents])).toBe(summary.netBalanceCents);
          expect(settledVa.totalTaxCents).toBe(baseVa.totalTaxCents);
          expect(settled.invariants).toEqual([]);
        }
      },
    });
  });

  it("rebuilds Form 760 lines 26/27/28 post-credit for a full-year VA resident with an MD other-state credit", () => {
    const build = (vaWithholdingCents: number) =>
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "VA",
        roundingMode: "wholeDollar",
        w2s: [
          {
            id: "w",
            owner: "primary",
            employer: "Synthetic",
            state: "VA",
            box1WagesCents: d(80_000),
            box2FedWithheldCents: 0,
            box16StateWagesCents: d(80_000),
            box17StateWithheldCents: vaWithholdingCents,
          },
        ],
        partYearStates: [
          { state: "VA", residency: "full_year" },
          {
            state: "MD",
            residency: "nonresident",
            stateSourceIncomeCents: d(20_000),
            doubleTaxedIncomeCents: d(20_000),
            actualOtherStateTaxPaidCents: d(800),
          },
        ],
        statePriorYearAppliedCents: { VA: d(300) },
        stateExtensionPaymentsCents: { VA: d(200) },
        stateUseTaxCents: { VA: d(100) },
      });
    for (const vaWithholdingCents of [d(2_500), d(4_500)]) {
      const input = build(vaWithholdingCents);
      const result = calculateReturn(input);
      const va = result.stateReturns!.find((row) => row.code === "VA")!;
      expect(va.otherStateTaxCreditCents).toBe(d(800));
      expect(line(va.lines, "24")).toBe(d(800));
      const engine18 = line(va.lines, "18")!;
      const engine26 = line(va.lines, "26")!;
      const engine27 = line(va.lines, "27")!;
      const engine28 = line(va.lines, "28")!;
      const engine33 = line(va.lines, "33")!;
      expect(sumSafeCents([engine26, -engine18])).toBe(sumSafeCents([engine28, -engine27]));
      expect(sumSafeCents([engine28, -engine27, -engine33])).toBe(sumSafeCents([va.refundCents, -va.amountOwedCents]));
      const text = mapVa760Fields(input, va, result).text;
      const pdf = (field: string) => Number(text[field]) * 100;
      const pdf26 = pdf(VA_760_FIELDS.totalPayments);
      const pdf18 = pdf(VA_760_FIELDS.netTax);
      const pdf27 = pdf(VA_760_FIELDS.taxOwed);
      const pdf28 = pdf(VA_760_FIELDS.overpayment);
      const pdf33 = pdf(VA_760_FIELDS.useTax);
      const pdf35 = pdf(VA_760_FIELDS.amountOwed);
      const pdf36 = pdf(VA_760_FIELDS.refund);
      expect(pdf26).toBe(engine26);
      expect(sumSafeCents([pdf26, -pdf18])).toBe(sumSafeCents([pdf28, -pdf27]));
      expect(sumSafeCents([pdf28, -pdf27, -pdf33])).toBe(sumSafeCents([pdf36, -pdf35]));
      expect(pdf35).toBe(va.amountOwedCents);
      expect(pdf36).toBe(va.refundCents);
      const pdf23 = Number(text[VA_760_FIELDS.creditLowIncome] ?? 0) * 100;
      const pdf24 = Number(text[VA_760_FIELDS.creditOtherState] ?? 0) * 100;
      expect(pdf23).toBe(line(va.lines, "23") ?? 0);
      expect(pdf24).toBe(d(800));
      const pdf19a = Number(text[VA_760_FIELDS.withholding] ?? 0) * 100;
      const pdf20 = Number(text[VA_760_FIELDS.estimatedPayments] ?? 0) * 100;
      expect(sumSafeCents([pdf19a, pdf20, pdf(VA_760_FIELDS.priorYearApplied), pdf(VA_760_FIELDS.extensionPayments), pdf23, pdf24])).toBe(
        pdf26,
      );
      const cells = gradeHousehold("synthetic-va", "va", "<ReturnState/>", input, result, new Map());
      expect(cells.find((cell) => cell.label === "VA Form 760 line 26")?.actual).toBe(engine26 / 100);
      expect(result.invariants).toEqual([]);
    }
  });

  it("applies prorated Schedule ADJ deductions on a part-year Form 760PY return without warning", () => {
    const entry = { state: "VA" as const, residency: "part_year" as const, residentDays: 200, stateSourceIncomeCents: d(40_000) };
    const withDeductions = calculateReturn(
      vaInput("single", d(80_000), { partYearStates: [entry], vaScheduleAdj: { deductionsCents: d(2_000) } }),
    );
    const without = calculateReturn(vaInput("single", d(80_000), { partYearStates: [entry] }));
    expect(withDeductions.stateReturns![0]!.warnings.map((warning) => warning.code)).not.toContain("VA_760PY_DEDUCTIONS_REVIEW");
    expect(withDeductions.warnings.map((warning) => warning.code)).not.toContain("VA_760PY_DEDUCTIONS_REVIEW");
    expect(line(withDeductions.stateReturns![0]!.lines, "14")).toBe(d(1_000));
    expect(withDeductions.stateReturns![0]!.taxableIncomeCents).toBe(without.stateReturns![0]!.taxableIncomeCents - d(1_000));
    expect(withDeductions.stateReturns![0]!.totalTaxCents).toBeLessThan(without.stateReturns![0]!.totalTaxCents);
    expect(withDeductions.invariants).toEqual([]);
  });

  it("skips TCB Schedule ADJ rows the engine already derives from federal inputs", () => {
    const field = (value: unknown) => ({ label: "x", value });
    const data = {
      va_sch760_adj: {
        va_add_sub_ded: {
          va_additions: { va_other_additions: { do_you_have_additions: field(false) } },
          va_subtractions: {
            do_you_have_disability_income: field(false),
            disability_income_wages_disability_incm_input: field(0),
            disability_income_wages_disability_incm_spouse_input: field(0),
            va_other_subtractions: {
              do_you_have_subtractions: field(true),
              va_other_subtraction: [
                { code: field("41 - Interest on U.S. Obligations"), amount_tp: field(111), amount_sp: field(0) },
                { code: field("42 - Other Subtraction"), amount_tp: field(222), amount_sp: field(0) },
              ],
            },
          },
          va_deductions: {
            do_you_have_deductions: field(true),
            va_deduction: [
              { code: field("101 - Child and Dependent Care Expenses"), amount_tp: field(333), amount_sp: field(0) },
              { code: field("105 - Continuing Teacher Education"), amount_tp: field(444), amount_sp: field(0) },
            ],
          },
        },
      },
    };
    const adj = vaScheduleAdjInputs(new Fields(data, "remaining_data", []), (_fields, _flag, amount) => amount, false);
    expect(adj?.subtractionsCents).toBe(d(222));
    expect(adj?.deductionsCents).toBe(d(444));
    expect(adj?.additionsCents).toBeUndefined();
  });

  it("measures the VA itemized medical floor against federal AGI, not Schedule ADJ-adjusted AGI", () => {
    runProperty({
      name: "VA-P14 Medical floor uses federal AGI",
      runs: 40,
      baseSeed: 0x5641_000e,
      generate: (rng) => ({
        wagesCents: d(rng.int(40_000, 80_000)),
        medicalCents: d(rng.int(15_000, 30_000)),
        additions: d(rng.int(0, 20_000)),
        subtractions: d(rng.int(0, 20_000)),
      }),
      check: ({ wagesCents, medicalCents, additions, subtractions }) => {
        const scheduleA = { medicalExpensesCents: medicalCents, mortgageInterestCents: d(30_000) };
        const base = calculateReturn(vaInput("single", wagesCents, { scheduleA }));
        const adjusted = calculateReturn(
          vaInput("single", wagesCents, { scheduleA, vaScheduleAdj: { additionsCents: additions, subtractionsCents: subtractions } }),
        );
        const baseLine11 = line(base.state.lines, "11") ?? Number.NaN;
        const adjustedLine11 = line(adjusted.state.lines, "11") ?? Number.NaN;
        expect(base.federal.deductionUsed).toBe("itemized");
        expect(baseLine11).toBeGreaterThan(d(30_000));
        expect(sumSafeCents([adjustedLine11, -baseLine11])).toBe(0);
        expect(adjusted.invariants).toEqual([]);
      },
    });
  });
});
