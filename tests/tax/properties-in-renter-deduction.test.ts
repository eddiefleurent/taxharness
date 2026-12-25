import { describe, expect, it } from "vitest";
import { IN_IT40_FIELDS, mapInIt40Fields } from "../../src/export/states/co-az-md-in-field-maps.js";
import { IN_IT40PNR_FIELDS, mapInIt40PnrFields } from "../../src/export/states/ne-ky-in-field-maps.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { d } from "../../src/tax/core/index.js";
import {
  FILING_STATUSES,
  type FilingStatus,
  type InCounty,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const STATUTORY_IN_STATE_RATE_MILLIONTHS: Record<TaxYear, number> = {
  2022: 32_300,
  2023: 31_500,
  2024: 30_500,
  2025: 30_000,
  2026: 29_500,
};

const STATUTORY_MARION_RATE_MILLIONTHS = 20_200;

function roundHalfUpCents(cents: number, rateMillionths: number, wholeDollars: boolean): number {
  const num = BigInt(Math.max(0, cents)) * BigInt(rateMillionths);
  const exactCents = Number((num + 500_000n) / 1_000_000n);
  if (!wholeDollars) return exactCents;
  return Math.round(exactCents / 100) * 100;
}

function makeInInput(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  extra?: Partial<TaxReturnInputDraft>,
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state: "IN",
    w2s: [{ id: "w1", owner: "primary", employer: "Hoosier Employer", state: "IN", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ...extra,
  };
}

function makeChildDependent() {
  return {
    age: 8,
    tin: "work_ssn" as const,
    qualifyingChildUnder17: true,
    meetsCitizenshipRequirement: true,
    eicDetails: { relationship: "child", monthsInUs: 12 },
  };
}

describe("Indiana Renter's Deduction (Ind. Code § 6-3-2-6, IT-40 Schedule 2 Line 1)", () => {
  it("computes the 2025 Marion County MFJ case ($104,625 AGI, $7,000 exemptions, $19,800 rent -> $94,625 taxable, $4,750 vs $4,901 tax)", () => {
    const baseInput = makeInInput(2025, "mfj", d(104_625), {
      roundingMode: "wholeDollar",
      inCounty: "Marion",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", dependents: [makeChildDependent(), makeChildDependent()] },
    });
    const withoutRent = calculateReturn(baseInput);
    const withRentInput = { ...baseInput, inRentPaidCents: d(19_800) };
    const withRent = calculateReturn(withRentInput);

    expect(withoutRent.federal.agiCents).toBe(d(104_625));
    expect(withoutRent.state.taxableIncomeCents).toBe(d(97_625));
    expect(withoutRent.state.localTaxCents).toBe(d(1_972));
    expect(withoutRent.state.totalTaxCents).toBe(d(4_901));
    expect(withoutRent.state.lines.find((row) => row.line === "Sch 2 1")).toBeUndefined();

    expect(withRent.state.taxableIncomeCents).toBe(d(94_625));
    expect(withRent.state.localTaxCents).toBe(d(1_911));
    expect(withRent.state.totalTaxCents).toBe(d(4_750));
    expect(withoutRent.state.totalTaxCents - withRent.state.totalTaxCents).toBe(d(151));
    expect(withRent.state.lines.find((row) => row.line === "Sch 2 1")?.amountCents).toBe(d(3_000));
    expect(withRent.invariants).toEqual([]);

    const parsed = TaxReturnInputSchema.parse(withRentInput);
    const mapped = mapInIt40Fields(parsed, withRent.state, withRent);
    expect(mapped.text[IN_IT40_FIELDS.totalIncome]).toBe("104625");
    expect(mapped.text[IN_IT40_FIELDS.deductions]).toBe("3000");
    expect(mapped.text[IN_IT40_FIELDS.afterDeductions]).toBe("101625");
    expect(mapped.text[IN_IT40_FIELDS.exemptions]).toBe("7000");
    expect(mapped.text[IN_IT40_FIELDS.taxableIncome]).toBe("94625");
    expect(mapped.text[IN_IT40_FIELDS.stateTax]).toBe("2839");
    expect(mapped.text[IN_IT40_FIELDS.countyTax]).toBe("1911");
    expect(mapped.text[IN_IT40_FIELDS.totalTaxes]).toBe("4750");

    const exactCents = calculateReturn({ ...withRentInput, roundingMode: "cents" });
    expect(exactCents.state.taxableIncomeCents).toBe(d(94_625));
    expect(exactCents.state.localTaxCents).toBe(191_143);
    expect(exactCents.state.totalTaxCents).toBe(475_018);

    const explainedRes = dispatchReasoningTool("taxharness_explain_line", { input: withRentInput, state: "IN", line: "Sch 2 1" });
    expect(explainedRes.isError).toBeUndefined();
    const explained = JSON.parse(explainedRes.content[0]?.text ?? "{}") as {
      line: {
        line: string;
        amountCents: number;
        given: Array<{ source: string; amountCents?: number; summary?: string }>;
        steps: Array<{ citation: string; from: string[] }>;
      };
      graph: { upstream: Array<{ line: string }> };
    };
    expect(explained.line.line).toBe("Sch 2 1");
    expect(explained.line.amountCents).toBe(d(3_000));
    expect(explained.line.given).toEqual(
      expect.arrayContaining([expect.objectContaining({ source: "input.inRentPaidCents", amountCents: d(19_800) })]),
    );
    expect(explained.line.steps[0]?.citation).toContain("Ind. Code § 6-3-2-6");
    expect(explained.graph.upstream.some((row) => row.line === "taxable-income")).toBe(false);
  });

  it("caps renter's deduction at $3,000 ($1,500 MFS) and reduces both state and county taxable income across 2022–2026", () => {
    const counties: readonly (InCounty | undefined)[] = [undefined, "Marion"];
    runProperty({
      name: "IN-renter-deduction-statutory-cap",
      runs: 40,
      baseSeed: 0x73_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wages: rng.int(100_000, 15_000_000),
        rentPaid: rng.int(0, 3_000_000),
        inCounty: rng.pick(counties),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
      }),
      check: ({ taxYear, filingStatus, wages, rentPaid, inCounty, roundingMode }) => {
        const baseInput = makeInInput(taxYear, filingStatus, wages, { roundingMode, ...(inCounty ? { inCounty } : {}) });
        const base = calculateReturn(baseInput);
        const withRent = calculateReturn({ ...baseInput, inRentPaidCents: rentPaid });

        const statutoryCap = filingStatus === "mfs" ? d(1_500) : d(3_000);
        const rawDeduction = Math.min(rentPaid, statutoryCap);
        const expectedDeduction = roundingMode === "wholeDollar" ? Math.round(rawDeduction / 100) * 100 : rawDeduction;
        const expectedTaxable = Math.max(0, base.state.taxableIncomeCents - expectedDeduction);

        expect(withRent.state.taxableIncomeCents).toBe(expectedTaxable);
        expect(withRent.invariants).toEqual([]);

        const sch2Line = withRent.state.lines.find((row) => row.line === "Sch 2 1");
        if (expectedDeduction > 0) {
          expect(sch2Line?.amountCents).toBe(expectedDeduction);
        } else {
          expect(sch2Line).toBeUndefined();
        }

        const whole = roundingMode === "wholeDollar";
        const expectedStateTax = roundHalfUpCents(expectedTaxable, STATUTORY_IN_STATE_RATE_MILLIONTHS[taxYear], whole);
        const expectedCountyTax = inCounty ? roundHalfUpCents(expectedTaxable, STATUTORY_MARION_RATE_MILLIONTHS, whole) : undefined;
        if (expectedCountyTax !== undefined) {
          expect(withRent.state.localTaxCents).toBe(expectedCountyTax);
        } else {
          expect(withRent.state.localTaxCents).toBeUndefined();
        }
        const expectedCombined = expectedStateTax + (expectedCountyTax ?? 0);
        const eitc = withRent.federal.earnedIncomeCreditCents ?? 0;
        if (eitc === 0) {
          expect(withRent.state.totalTaxCents).toBe(expectedCombined);
        } else {
          expect(withRent.state.totalTaxCents).toBeLessThanOrEqual(base.state.totalTaxCents);
        }
      },
    });
  });

  it("applies renter's deduction on IT-40PNR Schedule C Line 1 for part-year residents only and maps PDF deductions", () => {
    runProperty({
      name: "IN-renter-deduction-part-year-vs-nonresident",
      runs: 20,
      baseSeed: 0x73_0002,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wages: rng.int(4_000_000, 12_000_000),
        rentPaid: rng.int(100_000, 2_000_000),
        ratio: rng.int(20, 80) / 100,
      }),
      check: ({ taxYear, filingStatus, wages, rentPaid, ratio }) => {
        const cap = filingStatus === "mfs" ? d(1_500) : d(3_000);
        const expectedDeduction = Math.min(rentPaid, cap);
        const pyNoRent = calculateReturn(
          makeInInput(taxYear, filingStatus, wages, {
            inCounty: "Marion",
            partYearStates: [{ state: "IN", residency: "part_year", apportionmentRatio: ratio }],
          }),
        );
        const pyWithRentInput = makeInInput(taxYear, filingStatus, wages, {
          inCounty: "Marion",
          inRentPaidCents: rentPaid,
          partYearStates: [{ state: "IN", residency: "part_year", apportionmentRatio: ratio }],
        });
        const pyWithRent = calculateReturn(pyWithRentInput);
        const nrNoRent = calculateReturn(
          makeInInput(taxYear, filingStatus, wages, {
            inNonresidentWorkCounty: "Marion",
            partYearStates: [{ state: "IN", residency: "nonresident", apportionmentRatio: ratio }],
          }),
        );
        const nrWithRent = calculateReturn(
          makeInInput(taxYear, filingStatus, wages, {
            inNonresidentWorkCounty: "Marion",
            inRentPaidCents: rentPaid,
            partYearStates: [{ state: "IN", residency: "nonresident", apportionmentRatio: ratio }],
          }),
        );

        const pyBefore = pyNoRent.stateReturns?.find((row) => row.code === "IN");
        const pyAfter = pyWithRent.stateReturns?.find((row) => row.code === "IN");
        const nrBefore = nrNoRent.stateReturns?.find((row) => row.code === "IN");
        const nrAfter = nrWithRent.stateReturns?.find((row) => row.code === "IN");
        expect(pyBefore?.code).toBe("IN");
        expect(pyAfter?.code).toBe("IN");
        expect(nrBefore?.code).toBe("IN");
        expect(nrAfter?.code).toBe("IN");

        expect(pyBefore!.taxableIncomeCents - pyAfter!.taxableIncomeCents).toBe(expectedDeduction);
        expect(pyAfter!.lines.find((row) => row.line === "Sch C 1")?.amountCents).toBe(expectedDeduction);
        expect(pyAfter!.localTaxCents!).toBeLessThan(pyBefore!.localTaxCents!);

        expect(nrAfter!.taxableIncomeCents).toBe(nrBefore!.taxableIncomeCents);
        expect(nrAfter!.totalTaxCents).toBe(nrBefore!.totalTaxCents);
        expect(nrAfter!.lines.find((row) => row.line === "Sch C 1")).toBeUndefined();

        const pnrMapped = mapInIt40PnrFields(TaxReturnInputSchema.parse(pyWithRentInput), pyAfter!, pyWithRent);
        expect(Number(pnrMapped.text[IN_IT40PNR_FIELDS.deductions])).toBe(Math.round(expectedDeduction / 100));
        expect(Number(pnrMapped.text[IN_IT40PNR_FIELDS.totalIncome]) - Number(pnrMapped.text[IN_IT40PNR_FIELDS.deductions])).toBe(
          Number(pnrMapped.text[IN_IT40PNR_FIELDS.afterDeductions]),
        );

        const pnrExplain = dispatchReasoningTool("taxharness_explain_line", { input: pyWithRentInput, state: "IN", line: "Sch C 1" });
        expect(pnrExplain.isError).toBeUndefined();
        const pnrPayload = JSON.parse(pnrExplain.content[0]?.text ?? "{}") as {
          line: { given: Array<{ source: string; amountCents?: number }>; steps: Array<{ citation: string }> };
        };
        expect(pnrPayload.line.given).toEqual(
          expect.arrayContaining([expect.objectContaining({ source: "input.inRentPaidCents", amountCents: rentPaid })]),
        );
        expect(pnrPayload.line.steps[0]?.citation).toContain("Ind. Code § 6-3-2-6");
      },
    });
  });

  it("stacks independently with homeowner property tax deduction when both occur in the same year", () => {
    const base = calculateReturn(makeInInput(2025, "mfj", d(100_000)));
    const combined = calculateReturn(
      makeInInput(2025, "mfj", d(100_000), { inRentPaidCents: d(9_000), scheduleA: { realEstateTaxesCents: d(4_000) } }),
    );
    expect(base.state.taxableIncomeCents - combined.state.taxableIncomeCents).toBe(d(3_000) + d(2_500));
    expect(combined.invariants).toEqual([]);
  });
});
