import { describe, expect, it } from "vitest";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn, type LineProvenance } from "../../src/tax/engine.js";

interface Case {
  input: TaxReturnInput;
  result: ReturnType<typeof calculateReturn>;
  prov: ReturnType<typeof buildReturnProvenance>;
}

function build(input: TaxReturnInput): Case {
  const result = calculateReturn(structuredClone(input));
  return { input, result, prov: buildReturnProvenance(input, result) };
}

const finalStep = (l: LineProvenance) => l.steps[l.steps.length - 1]!;
const byLine = (lines: LineProvenance[], line: string): LineProvenance => lines.find((l) => l.line === line)!;

describe("line 1e derivation surfaces every Form 2441 Part III input", () => {
  const careReturn = (over: Record<string, unknown>, w2: Record<string, unknown> = {}) =>
    build(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Example Employer",
            box1WagesCents: 8_000_000,
            box2FedWithheldCents: 0,
            box10DependentCareBenefitsCents: 900_000,
            ...w2,
          },
        ],
        dependentCareExpensesCents: 900_000,
        dependentCareQualifyingPersons: 1,
        ...over,
      }),
    );
  const care1z = (c: Case) => byLine(c.prov.federal, "1z");
  const labels = (l: LineProvenance) => l.given.map((g) => g.label);

  it("differs in amount and visible facts by qualifying persons and by earned income", () => {
    const one = careReturn({});
    const zero = careReturn({ dependentCareQualifyingPersons: 0 });
    expect(care1z(zero).amountCents).toBeGreaterThan(care1z(one).amountCents);
    expect(labels(care1z(one))).toContain("Qualifying persons: 1");
    expect(labels(care1z(zero))).toContain("Qualifying persons: 0");

    const lowEarn = careReturn({}, { box1WagesCents: 100_000 });
    expect(lowEarn.result.federal.form2441!.taxableEmployerBenefitsCents).toBeGreaterThan(
      one.result.federal.form2441!.taxableEmployerBenefitsCents,
    );
    const earned = care1z(lowEarn).given.find((g) => g.source === "federal.form2441.primaryEarnedIncomeCents");
    expect(earned?.amountCents).toBe(lowEarn.result.federal.form2441!.primaryEarnedIncomeCents);
    expect(JSON.stringify(care1z(lowEarn).steps)).toContain("earned income limit");
  });

  it("shows the filing-status cap and spouse earned income on joint returns", () => {
    const single = careReturn({});
    const mfsNoException = careReturn({ filingStatus: "mfs" });
    const mfsWithException = careReturn({ filingStatus: "mfs", dependentCareMfsException: true });
    const cap = (c: Case) => care1z(c).given.find((g) => g.source === "taxParams.federal.form2441")?.amountCents;
    expect(cap(mfsNoException)).toBeLessThan(cap(single)!);
    expect(cap(mfsWithException)).toBe(cap(single));
    expect(single.result.federal.form2441!.taxableEmployerBenefitsCents).toBeLessThan(
      mfsNoException.result.federal.form2441!.taxableEmployerBenefitsCents,
    );
    expect(mfsWithException.result.federal.form2441!.taxableEmployerBenefitsCents).toBe(
      single.result.federal.form2441!.taxableEmployerBenefitsCents,
    );
    const mfj = careReturn({ filingStatus: "mfj", dependentCarePrimaryStudentOrDisabledMonths: 3 });
    expect(labels(care1z(mfj))).toContain("Spouse earned income");
    expect(labels(care1z(mfj))).toContain("Primary student/disabled months: 3");
    expect(labels(care1z(single))).not.toContain("Spouse earned income");
  });

  it("shows raw box 10 and the already-in-box-1 reduction rather than the net as box 10", () => {
    const c = careReturn({ dependentCareExpensesCents: 0 }, { dependentCareBenefitsIncludedInBox1Cents: 300_000 });
    const line = care1z(c);
    const box10 = line.given.filter((g) => g.source === "input.w2s[0]" && g.amountCents !== 8_000_000).map((g) => g.amountCents);
    expect(box10).toEqual([900_000, -300_000]);
    expect(line.given.map((g) => g.summary).join("|")).toContain("already included in box 1");
    const benefits = line.steps.find((s) => s.ruleId === "2441.part3.benefits")!;
    expect(benefits.amountCents).toBe(600_000);
    expect(finalStep(line).amountCents).toBe(c.result.federal.wagesCents);
  });
});
