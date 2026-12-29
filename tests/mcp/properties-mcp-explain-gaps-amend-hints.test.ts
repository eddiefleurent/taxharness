import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { amendReturn } from "../../src/mcp/packet/amend.js";
import { d } from "../../src/tax/core/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildReturnProvenance } from "../../src/tax/provenance/line-provenance.js";
import { buildCalculationReceipts } from "../../src/tax/receipts.js";
import { runProperty } from "../helpers/property-harness.js";

function senior(wagesCents: number, benefitsCents: number, age: number, extra?: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    primaryAge: age,
    w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ssa1099s: [{ box5NetBenefitsCents: benefitsCents, box6FederalTaxWithheldCents: 0 }],
    ...extra,
  } as TaxReturnInputDraft;
}

function explain(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  const provenance = buildReturnProvenance(calculateInput(input), result);
  const receipts = buildCalculationReceipts(input, result).receipts;
  const line = (form: string, name: string) => {
    const found = provenance.federal.find((row) => row.form === form && row.line === name);
    if (!found) throw new Error(`Missing ${form} ${name}`);
    return found;
  };
  const receipt = (name: string) => {
    const found = receipts.find((row) => row.line === name);
    if (!found) throw new Error(`Missing receipt ${name}`);
    return found;
  };
  return { line, receipt };
}

function calculateInput(input: TaxReturnInputDraft) {
  return TaxReturnInputSchema.parse(input);
}

const amounts = (steps: readonly { amountCents: number }[]) => steps.map((step) => step.amountCents);

describe("benefit explanations", () => {
  it("shows the section 86 worksheet, age-65 standard deduction split, and senior phase-out", () => {
    runProperty({
      name: "senior benefit explanations",
      baseSeed: 0x6b12,
      runs: 40,
      generate: (rng) => ({ wages: rng.int(40_000, 90_000), benefits: rng.int(12_000, 30_000) * 2 }),
      check: ({ wages, benefits }) => {
        const { line, receipt } = explain(senior(d(wages), d(benefits), 70));
        const provisional = wages + benefits / 2;
        const taxable = Math.min(benefits * 0.85, 4_500 + (provisional - 34_000) * 0.85);
        const expected = [d(benefits), d(provisional), d(25_000), d(34_000), Math.round(taxable * 100)];
        expect(amounts(line("Form 1040", "6b").steps)).toEqual(expected);
        expect(amounts(receipt("6b").steps).slice(0, 5)).toEqual(expected);
        expect(amounts(line("Form 1040", "12e").steps)).toEqual([d(15_750), d(2_000), d(17_750)]);
        expect(amounts(receipt("12e").steps).slice(0, 2)).toEqual([d(15_750), d(2_000)]);
        const magi = d(wages) + Math.round(taxable * 100);
        const reduction = Math.min(d(6_000), Math.round(Math.max(0, magi - d(75_000)) * 0.06));
        const part = line("Schedule 1-A", "Part V");
        expect(amounts(part.steps)).toEqual([d(6_000), magi, d(75_000), reduction, d(6_000) - reduction]);
        expect(receipt("13b").amountCents).toBe(d(6_000) - reduction);
      },
    });
  });

  it("attributes each refundable New York credit inside payments", () => {
    const input = senior(d(30_000), 0, 40, {
      filingStatus: "hoh",
      state: "NY",
      ssa1099s: [],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 5 }],
      },
    });
    const result = calculateReturn(input);
    const lines = buildReturnProvenance(calculateInput(input), result).states.NY ?? [];
    const payments = lines.find((row) => row.line === "payments");
    const credits = lines.find((row) => row.line === "credits");
    const child = credits?.steps.find((step) => step.statement === "Empire State Child Credit");
    expect(child?.amountCents).toBe(d(330));
    expect(payments?.steps.at(-1)?.from).toContain(child?.id);
    expect(credits?.steps.at(-1)?.amountCents).toBe(result.state.status === "calculated" ? result.state.refundableCreditsCents : -1);
  });
});

function gaps(input: TaxReturnInputDraft) {
  const response = dispatchReasoningTool("taxharness_check_gaps", { input });
  return JSON.parse(response.content[0]?.text ?? "{}") as {
    eligibleTaxBreaks: Array<{ id: string; question: string; inputField: string }>;
    opportunities: Array<{ id: string; reason: string }>;
  };
}

describe("check_gaps senior and New York discovery", () => {
  it("warns about Medicare only at 65+, offers STAR to New Yorkers, and reports the applied senior deduction", () => {
    for (const age of [40, 64, 65, 80]) {
      const found = gaps(senior(d(50_000), 0, age, { state: "NY", ssa1099s: [] }));
      const hsa = found.eligibleTaxBreaks.find((row) => row.id === "hsa_contribution");
      expect(hsa?.question.includes("Medicare")).toBe(age >= 65);
      expect(found.eligibleTaxBreaks.find((row) => row.id === "ny_star_credit")?.inputField).toBe("nyStarCreditCents");
      expect(found.opportunities.find((row) => row.id === "obbb")?.reason.includes("already applied")).toBe(age >= 65);
    }
    const entered = gaps(senior(d(50_000), 0, 50, { state: "NY", ssa1099s: [], nyStarCreditCents: d(200) }));
    expect(entered.eligibleTaxBreaks.map((row) => row.id)).not.toContain("ny_star_credit");
  });
});

describe("amend_return validation hint", () => {
  it("explains the amendment shape when original or payment history is missing", async () => {
    const input = { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents" };
    const response = await amendReturn({
      input,
      amendment: { original: {}, previouslyAdjusted: false, reason: "income", confirmed: true },
    });
    expect(response.isError).toBe(true);
    const payload = JSON.parse(response.content[0]?.text ?? "{}") as { hint: Record<string, string> };
    expect(payload.hint.original).toContain("full originally-filed TaxReturnInput");
    expect(payload.hint.paidCents).toContain("excluding withholding");
    expect(payload.hint.statePayments).toContain("paidCents");
  });
});
