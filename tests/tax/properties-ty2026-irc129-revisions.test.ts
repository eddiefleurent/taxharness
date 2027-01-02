import { describe, expect, it } from "vitest";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { HI_N11_FIELDS } from "../../src/export/states/al-hi-field-maps.js";
import { MN_M1NR_FIELDS } from "../../src/export/states/pynr-wi-mn-ut-field-maps.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { MN_M1_FIELDS } from "../../src/export/states/wi-mn-field-maps.js";
import { d } from "../../src/tax/core/index.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function w2(
  state: string,
  wagesDollars: number,
  extra: Partial<NonNullable<TaxReturnInputDraft["w2s"]>[number]> = {},
): NonNullable<TaxReturnInputDraft["w2s"]>[number] {
  return {
    id: extra.id ?? "w1",
    owner: extra.owner ?? "primary",
    employer: "Employer",
    state,
    box1WagesCents: d(wagesDollars),
    box2FedWithheldCents: 0,
    box16StateWagesCents: d(wagesDollars),
    box17StateWithheldCents: 0,
    ...extra,
  };
}

function child(age: number) {
  return { age, qualifyingChildUnder17: age < 17, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };
}

function lineCents(lines: readonly { line: string; amountCents: number }[], line: string): number {
  return lines.find((row) => row.line === line)?.amountCents ?? 0;
}

function parseWholeDollars(text: Record<string, string>, field: string): number {
  return Number.parseInt((text[field] ?? "0").trim(), 10) || 0;
}

function preObbbaForm2441RatePercent(agiDollars: number): number {
  if (agiDollars <= 15_000) return 35;
  if (agiDollars >= 43_000) return 20;
  return Math.max(20, 35 - Math.ceil((agiDollars - 15_000) / 2_000));
}

describe("TY2026 IRC 129 pre-OBBBA state review fixes (MN, HI, AR)", () => {
  it("exports and reconciles M1M-129 on Minnesota resident Form M1 and part-year/nonresident M1 + M1NR", () => {
    const residentDraft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "MN",
      roundingMode: "wholeDollar",
      w2s: [
        w2("MN", 30_000, { id: "p", owner: "primary", box10DependentCareBenefitsCents: d(7_500) }),
        w2("MN", 30_000, { id: "s", owner: "spouse" }),
      ],
      dependentCareExpensesCents: d(7_500),
      dependentCareQualifyingPersons: 2,
    };
    const residentResult = calculateReturn(residentDraft);
    const residentPlan = planStatePdfExports(residentDraft, residentResult).find((p) => p.code === "MN");
    const m1Spec = residentPlan?.specs.find((s) => s.key === "mn_m1");
    if (!residentPlan || !m1Spec) throw new Error("expected resident MN Form M1 plan");
    const m1Values = m1Spec.mapFields(residentDraft, residentPlan.stateReturn, residentResult, residentPlan.residency);
    expect(parseWholeDollars(m1Values.text, MN_M1_FIELDS.fedAgi)).toBe(60_000);
    expect(parseWholeDollars(m1Values.text, MN_M1_FIELDS.additions)).toBe(2_500);
    expect(parseWholeDollars(m1Values.text, MN_M1_FIELDS.afterAdditions)).toBe(62_500);
    expect(() =>
      reconcileStateReadback(m1Spec, m1Values, residentDraft, residentPlan.stateReturn, residentResult, residentPlan.residency),
    ).not.toThrow();
    expect(() =>
      reconcileStateReadback(
        m1Spec,
        { ...m1Values, text: { ...m1Values.text, [MN_M1_FIELDS.additions]: "0", [MN_M1_FIELDS.afterAdditions]: "60000" } },
        residentDraft,
        residentPlan.stateReturn,
        residentResult,
        residentPlan.residency,
      ),
    ).toThrow(ExportReconciliationError);

    const partYearDraft: TaxReturnInputDraft = {
      ...residentDraft,
      partYearStates: [{ state: "MN", residency: "part_year", apportionmentRatio: 0.5, startDate: "2026-01-01", endDate: "2026-06-30" }],
    };
    const partYearResult = calculateReturn(partYearDraft);
    const partYearPlan = planStatePdfExports(partYearDraft, partYearResult).find((p) => p.code === "MN");
    const pyM1Spec = partYearPlan?.specs.find((s) => s.key === "mn_m1");
    const pyM1NrSpec = partYearPlan?.specs.find((s) => s.key === "mn_m1nr");
    if (!partYearPlan || !pyM1Spec || !pyM1NrSpec) throw new Error("expected part-year MN Form M1 and M1NR plan");
    const pyM1Values = pyM1Spec.mapFields(partYearDraft, partYearPlan.stateReturn, partYearResult, partYearPlan.residency);
    const pyM1NrValues = pyM1NrSpec.mapFields(partYearDraft, partYearPlan.stateReturn, partYearResult, partYearPlan.residency);
    expect(parseWholeDollars(pyM1Values.text, MN_M1_FIELDS.additions)).toBe(2_500);
    expect(parseWholeDollars(pyM1Values.text, MN_M1_FIELDS.afterAdditions)).toBe(62_500);
    expect(parseWholeDollars(pyM1NrValues.text, MN_M1NR_FIELDS.totalIncomeA)).toBe(62_500);
    expect(parseWholeDollars(pyM1NrValues.text, MN_M1NR_FIELDS.totalAdjustmentsA)).toBe(0);
    expect(parseWholeDollars(pyM1NrValues.text, MN_M1NR_FIELDS.worldwideAgi)).toBe(62_500);
    expect(() =>
      reconcileStateReadback(pyM1Spec, pyM1Values, partYearDraft, partYearPlan.stateReturn, partYearResult, partYearPlan.residency),
    ).not.toThrow();
    expect(() =>
      reconcileStateReadback(pyM1NrSpec, pyM1NrValues, partYearDraft, partYearPlan.stateReturn, partYearResult, partYearPlan.residency),
    ).not.toThrow();
    expect(() =>
      reconcileStateReadback(
        pyM1NrSpec,
        { ...pyM1NrValues, text: { ...pyM1NrValues.text, [MN_M1NR_FIELDS.otherIncomeA]: "60000", [MN_M1NR_FIELDS.totalIncomeA]: "60000" } },
        partYearDraft,
        partYearPlan.stateReturn,
        partYearResult,
        partYearPlan.residency,
      ),
    ).toThrow(ExportReconciliationError);

    runProperty({
      name: "MN M1 and M1NR exports include M1M-129 alongside muni interest",
      runs: 30,
      baseSeed: 0x4d4e_0129,
      generate: (rng) => ({
        primaryWages: rng.int(25_000, 60_000),
        spouseWages: rng.int(25_000, 60_000),
        box10: rng.int(5_100, 7_500),
        muni: rng.bool() ? rng.int(100, 2_000) : 0,
        residency: rng.pick(["full_year", "part_year", "nonresident"] as const),
      }),
      check: ({ primaryWages, spouseWages, box10, muni, residency }) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2026,
          filingStatus: "mfj",
          state: "MN",
          roundingMode: "wholeDollar",
          w2s: [
            w2("MN", primaryWages, { id: "p", owner: "primary", box10DependentCareBenefitsCents: d(box10) }),
            w2("MN", spouseWages, { id: "s", owner: "spouse" }),
          ],
          dependentCareExpensesCents: d(box10 + 1_000),
          dependentCareQualifyingPersons: 2,
          ...(muni > 0
            ? {
                form1099Ints: [
                  {
                    id: "m1",
                    owner: "joint",
                    payer: "Bond",
                    box1InterestCents: 0,
                    box3UsTreasuryInterestCents: 0,
                    box4FedWithheldCents: 0,
                    box8TaxExemptInterestCents: d(muni),
                    bondIssuerState: "WI",
                  },
                ],
              }
            : {}),
          ...(residency === "full_year"
            ? {}
            : {
                partYearStates: [
                  {
                    state: "MN",
                    residency,
                    apportionmentRatio: 0.5,
                    ...(residency === "part_year" ? { startDate: "2026-01-01", endDate: "2026-06-30" } : {}),
                  },
                ],
              }),
        };
        const result = calculateReturn(draft);
        const plan = planStatePdfExports(draft, result).find((p) => p.code === "MN");
        if (!plan) throw new Error("expected MN plan");
        const expectedAddback = box10 - 5_000;
        const expectedAdditions = muni + expectedAddback;
        const expectedAfter = primaryWages + spouseWages + expectedAdditions;
        for (const spec of plan.specs) {
          const values = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
          reconcileStateReadback(spec, values, draft, plan.stateReturn, result, plan.residency);
          if (spec.key === "mn_m1") {
            expect(parseWholeDollars(values.text, MN_M1_FIELDS.additions)).toBe(expectedAdditions);
            expect(parseWholeDollars(values.text, MN_M1_FIELDS.afterAdditions)).toBe(expectedAfter);
          }
          if (spec.key === "mn_m1nr") {
            expect(parseWholeDollars(values.text, MN_M1NR_FIELDS.totalIncomeA)).toBe(expectedAfter);
            expect(parseWholeDollars(values.text, MN_M1NR_FIELDS.worldwideAgi)).toBe(expectedAfter);
          }
        }
      },
    });
  });

  it("exports and reconciles IRC129-ADD on Hawaii Form N-11", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "HI",
      roundingMode: "wholeDollar",
      w2s: [
        w2("HI", 45_000, { id: "p", owner: "primary", box10DependentCareBenefitsCents: d(7_500) }),
        w2("HI", 45_000, { id: "s", owner: "spouse" }),
      ],
      dependentCareExpensesCents: d(12_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    };
    const result = calculateReturn(draft);
    const plan = planStatePdfExports(draft, result).find((p) => p.code === "HI");
    const spec = plan?.specs.find((s) => s.key === "hi_n11");
    if (!plan || !spec) throw new Error("expected HI Form N-11 plan");
    const values = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
    expect(parseWholeDollars(values.text, HI_N11_FIELDS.federalAgi)).toBe(90_000);
    expect(parseWholeDollars(values.text, HI_N11_FIELDS.additionsOther)).toBe(2_500);
    expect(parseWholeDollars(values.text, HI_N11_FIELDS.totalAdditions)).toBe(2_500);
    expect(parseWholeDollars(values.text, HI_N11_FIELDS.line12)).toBe(92_500);
    expect(parseWholeDollars(values.text, HI_N11_FIELDS.hiAgi)).toBe(92_500);
    expect(() => reconcileStateReadback(spec, values, draft, plan.stateReturn, result, plan.residency)).not.toThrow();
    expect(() =>
      reconcileStateReadback(
        spec,
        {
          ...values,
          text: {
            ...values.text,
            [HI_N11_FIELDS.additionsOther]: "0",
            [HI_N11_FIELDS.totalAdditions]: "0",
            [HI_N11_FIELDS.line12]: "90000",
            [HI_N11_FIELDS.hiAgi]: "90000",
          },
        },
        draft,
        plan.stateReturn,
        result,
        plan.residency,
      ),
    ).toThrow(ExportReconciliationError);

    runProperty({
      name: "HI Form N-11 includes IRC129-ADD in line 10, line 11, line 12, and line 20",
      runs: 30,
      baseSeed: 0x4849_0129,
      generate: (rng) => ({
        primaryWages: rng.int(30_000, 70_000),
        spouseWages: rng.int(30_000, 70_000),
        box10: rng.int(5_100, 7_500),
        muni: rng.bool() ? rng.int(100, 2_000) : 0,
      }),
      check: ({ primaryWages, spouseWages, box10, muni }) => {
        const hiDraft: TaxReturnInputDraft = {
          taxYear: 2026,
          filingStatus: "mfj",
          state: "HI",
          roundingMode: "wholeDollar",
          w2s: [
            w2("HI", primaryWages, { id: "p", owner: "primary", box10DependentCareBenefitsCents: d(box10) }),
            w2("HI", spouseWages, { id: "s", owner: "spouse" }),
          ],
          dependentCareExpensesCents: d(box10 + 4_000),
          dependentCareQualifyingPersons: 2,
          federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
          ...(muni > 0
            ? {
                form1099Ints: [
                  {
                    id: "m1",
                    owner: "joint",
                    payer: "Bond",
                    box1InterestCents: 0,
                    box3UsTreasuryInterestCents: 0,
                    box4FedWithheldCents: 0,
                    box8TaxExemptInterestCents: d(muni),
                    bondIssuerState: "CA",
                  },
                ],
              }
            : {}),
        };
        const hiResult = calculateReturn(hiDraft);
        const hiPlan = planStatePdfExports(hiDraft, hiResult).find((p) => p.code === "HI");
        const hiSpec = hiPlan?.specs.find((s) => s.key === "hi_n11");
        if (!hiPlan || !hiSpec) throw new Error("expected HI plan");
        const mapped = hiSpec.mapFields(hiDraft, hiPlan.stateReturn, hiResult, hiPlan.residency);
        reconcileStateReadback(hiSpec, mapped, hiDraft, hiPlan.stateReturn, hiResult, hiPlan.residency);
        const expectedAddback = box10 - 5_000;
        const expectedHiAgi = primaryWages + spouseWages + muni + expectedAddback;
        expect(parseWholeDollars(mapped.text, HI_N11_FIELDS.additionsOther)).toBe(expectedAddback);
        expect(parseWholeDollars(mapped.text, HI_N11_FIELDS.totalAdditions)).toBe(muni + expectedAddback);
        expect(parseWholeDollars(mapped.text, HI_N11_FIELDS.hiAgi)).toBe(expectedHiAgi);
      },
    });
  });

  it("computes 2026 Minnesota dependent care credit rate and phaseout using AGI including the pre-OBBBA add-back", () => {
    const rateRepro = calculateReturn({
      taxYear: 2026,
      filingStatus: "single",
      state: "MN",
      roundingMode: "wholeDollar",
      w2s: [w2("MN", 20_000, { box10DependentCareBenefitsCents: d(7_500) })],
      dependentCareExpensesCents: d(9_000),
      dependentCareQualifyingPersons: 2,
    });
    const noCareAt20k = calculateReturn({
      taxYear: 2026,
      filingStatus: "single",
      state: "MN",
      roundingMode: "wholeDollar",
      w2s: [w2("MN", 20_000)],
    });
    expect(lineCents(rateRepro.state.lines, "22") - lineCents(noCareAt20k.state.lines, "22")).toBe(d(310));

    const phaseoutRepro = calculateReturn({
      taxYear: 2026,
      filingStatus: "single",
      state: "MN",
      roundingMode: "wholeDollar",
      w2s: [w2("MN", 87_000, { box10DependentCareBenefitsCents: d(7_500) })],
      dependentCareExpensesCents: d(9_000),
      dependentCareQualifyingPersons: 2,
    });
    expect(lineCents(phaseoutRepro.state.lines, "22")).toBe(d(5));

    runProperty({
      name: "TY2026 MN CDCC matches pre-OBBBA rate and phaseout oracle across AGI brackets",
      runs: 40,
      baseSeed: 0x4d4e_2441,
      generate: (rng) => ({
        wagesDollars: rng.pick([rng.int(14_000, 42_000), rng.int(64_000, 88_000)]),
        box10Dollars: rng.int(5_100, 7_500),
        extraExpensesDollars: rng.int(1_000, 3_000),
      }),
      check: ({ wagesDollars, box10Dollars, extraExpensesDollars }) => {
        const expensesDollars = box10Dollars + extraExpensesDollars;
        const withCare = calculateReturn({
          taxYear: 2026,
          filingStatus: "single",
          state: "MN",
          roundingMode: "wholeDollar",
          w2s: [w2("MN", wagesDollars, { box10DependentCareBenefitsCents: d(box10Dollars) })],
          dependentCareExpensesCents: d(expensesDollars),
          dependentCareQualifyingPersons: 2,
        });
        const noCare = calculateReturn({
          taxYear: 2026,
          filingStatus: "single",
          state: "MN",
          roundingMode: "wholeDollar",
          w2s: [w2("MN", wagesDollars)],
        });
        const addbackDollars = box10Dollars - 5_000;
        const preObbbaAgiDollars = wagesDollars + addbackDollars;
        const ratePercent = preObbbaForm2441RatePercent(preObbbaAgiDollars);
        const rawCreditDollars = Math.round((1_000 * ratePercent) / 100);
        const excessDollars = Math.max(0, preObbbaAgiDollars - 65_610);
        const cappedMaxDollars = Math.max(0, 1_200 - Math.round((excessDollars * 5) / 100));
        const expectedCdccDollars = excessDollars > 0 ? Math.min(rawCreditDollars, cappedMaxDollars) : rawCreditDollars;
        expect(lineCents(withCare.state.lines, "22") - lineCents(noCare.state.lines, "22")).toBe(d(expectedCdccDollars));
      },
    });
  });

  it("attributes Arkansas Status 4 dependent care add-back to the spouse whose W-2 reported box 10 benefits", () => {
    const primaryBox10 = calculateReturn({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "AR",
      roundingMode: "wholeDollar",
      w2s: [
        w2("AR", 50_000, { id: "p", owner: "primary", box10DependentCareBenefitsCents: d(7_500) }),
        w2("AR", 10_000, { id: "s", owner: "spouse" }),
      ],
      dependentCareExpensesCents: d(7_500),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    const primaryBox1Equivalent = calculateReturn({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "AR",
      roundingMode: "wholeDollar",
      w2s: [
        w2("AR", 52_500, { id: "p", owner: "primary", box10DependentCareBenefitsCents: d(5_000) }),
        w2("AR", 10_000, { id: "s", owner: "spouse" }),
      ],
      dependentCareExpensesCents: d(7_500),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    expect(primaryBox10.invariants).toEqual([]);
    expect(primaryBox10.state.taxableIncomeCents).toBe(primaryBox1Equivalent.state.taxableIncomeCents);
    expect(lineCents(primaryBox10.state.lines, "6")).toBe(lineCents(primaryBox1Equivalent.state.lines, "6"));
    expect(primaryBox10.state.totalTaxCents).toBe(primaryBox1Equivalent.state.totalTaxCents);

    runProperty({
      name: "AR Status 4 matches extra Box 1 wages on whichever spouse received W-2 Box 10 benefits",
      runs: 40,
      baseSeed: 0x4152_0404,
      generate: (rng) => ({
        recipient: rng.pick(["primary", "spouse"] as const),
        primaryWages: rng.int(8_000, 65_000),
        spouseWages: rng.int(8_000, 65_000),
        box10: rng.int(5_200, 7_500),
      }),
      check: ({ recipient, primaryWages, spouseWages, box10 }) => {
        const excess = box10 - 5_000;
        const shared: Omit<TaxReturnInputDraft, "w2s"> = {
          taxYear: 2026,
          filingStatus: "mfj",
          state: "AR",
          roundingMode: "wholeDollar",
          dependentCareExpensesCents: d(box10),
          dependentCareQualifyingPersons: 2,
          federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
        };
        const withExcess = calculateReturn({
          ...shared,
          w2s: [
            w2("AR", primaryWages, {
              id: "p",
              owner: "primary",
              ...(recipient === "primary" ? { box10DependentCareBenefitsCents: d(box10) } : {}),
            }),
            w2("AR", spouseWages, {
              id: "s",
              owner: "spouse",
              ...(recipient === "spouse" ? { box10DependentCareBenefitsCents: d(box10) } : {}),
            }),
          ],
        });
        const equivalent = calculateReturn({
          ...shared,
          w2s: [
            w2("AR", primaryWages + (recipient === "primary" ? excess : 0), {
              id: "p",
              owner: "primary",
              ...(recipient === "primary" ? { box10DependentCareBenefitsCents: d(5_000) } : {}),
            }),
            w2("AR", spouseWages + (recipient === "spouse" ? excess : 0), {
              id: "s",
              owner: "spouse",
              ...(recipient === "spouse" ? { box10DependentCareBenefitsCents: d(5_000) } : {}),
            }),
          ],
        });
        expect(withExcess.invariants).toEqual([]);
        expect(lineCents(withExcess.state.lines, "6")).toBe(lineCents(equivalent.state.lines, "6"));
        expect(withExcess.state.totalTaxCents).toBe(equivalent.state.totalTaxCents);
      },
    });
  });

  it("includes dependent care add-back in Arkansas all-sources income for low-income tax table eligibility", () => {
    const hohOverCeiling = calculateReturn({
      taxYear: 2026,
      filingStatus: "hoh",
      state: "AR",
      roundingMode: "wholeDollar",
      w2s: [w2("AR", 29_900, { box10DependentCareBenefitsCents: d(7_500) })],
      dependentCareExpensesCents: d(7_500),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    const hohEquivalent = calculateReturn({
      taxYear: 2026,
      filingStatus: "hoh",
      state: "AR",
      roundingMode: "wholeDollar",
      w2s: [w2("AR", 32_400, { box10DependentCareBenefitsCents: d(5_000) })],
      dependentCareExpensesCents: d(7_500),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    expect(hohOverCeiling.invariants).toEqual([]);
    expect(hohOverCeiling.state.taxableIncomeCents).toBe(hohEquivalent.state.taxableIncomeCents);
    expect(lineCents(hohOverCeiling.state.lines, "7")).toBe(lineCents(hohEquivalent.state.lines, "7"));
    expect(hohOverCeiling.state.totalTaxCents).toBe(hohEquivalent.state.totalTaxCents);

    runProperty({
      name: "AR low-income eligibility matches pre-OBBBA equivalent across tiers when add-back crosses ceiling",
      runs: 30,
      baseSeed: 0x4152_1000,
      generate: (rng) => {
        const tier = rng.pick([
          { filingStatus: "single" as const, deps: 1, ceiling: 18_000 },
          { filingStatus: "hoh" as const, deps: 1, ceiling: 26_100 },
          { filingStatus: "hoh" as const, deps: 2, ceiling: 29_900 },
          { filingStatus: "mfj" as const, deps: 2, ceiling: 37_200 },
        ]);
        const box10 = rng.int(5_500, 7_500);
        const addback = box10 - 5_000;
        const wages = rng.int(tier.ceiling - addback + 100, tier.ceiling);
        return { ...tier, box10, addback, wages };
      },
      check: ({ filingStatus, deps, box10, addback, wages }) => {
        const dependents = Array.from({ length: deps }, () => child(6));
        const shared: Omit<TaxReturnInputDraft, "w2s"> = {
          taxYear: 2026,
          filingStatus,
          state: "AR",
          roundingMode: "wholeDollar",
          dependentCareExpensesCents: d(box10),
          dependentCareQualifyingPersons: deps,
          federalDependentCredits: { primaryTin: "work_ssn", dependents },
        };
        const buildW2s = (primaryExtra: number, box10Val: number) =>
          filingStatus === "mfj"
            ? [
                w2("AR", Math.floor(wages / 2) + (wages % 2) + primaryExtra, {
                  id: "p",
                  owner: "primary",
                  box10DependentCareBenefitsCents: d(box10Val),
                }),
                w2("AR", Math.floor(wages / 2), { id: "s", owner: "spouse" }),
              ]
            : [w2("AR", wages + primaryExtra, { id: "p", owner: "primary", box10DependentCareBenefitsCents: d(box10Val) })];
        const withAddback = calculateReturn({ ...shared, w2s: buildW2s(0, box10) });
        const equivalent = calculateReturn({ ...shared, w2s: buildW2s(addback, 5_000) });
        expect(withAddback.invariants).toEqual([]);
        expect(withAddback.state.totalTaxCents).toBe(equivalent.state.totalTaxCents);
        expect(lineCents(withAddback.state.lines, "7")).toBe(lineCents(equivalent.state.lines, "7"));
      },
    });
  });
});
