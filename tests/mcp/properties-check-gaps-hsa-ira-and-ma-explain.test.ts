import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { d, formatUsd } from "../../src/tax/core/index.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

interface GapsPayload {
  missingDocRadar: Array<{ id: string; status: string; matchedCount: number }>;
  opportunities: Array<{ id: string; status: string }>;
}

interface ExplainLine {
  form: string;
  line: string;
  label: string;
  amountCents: number;
  steps: Array<{ statement: string; amountCents: number; from: string[] }>;
}

interface ExplainPayload {
  line: ExplainLine;
  lines?: Array<{ form: string; line: string; label: string; amountCents: number }>;
  graph?: { upstream: Array<{ line: string; label: string; amountCents: number }> };
}

function payloadOf<T>(result: ReturnType<typeof dispatchReasoningTool>): T {
  expect(result.isError).not.toBe(true);
  const text = result.content[0]?.text;
  if (typeof text !== "string") throw new Error("Missing MCP tool response text");
  return JSON.parse(text) as T;
}

function gapPayload(input: TaxReturnInputDraft): GapsPayload {
  return payloadOf<GapsPayload>(dispatchReasoningTool("taxharness_check_gaps", { input }));
}

function explainPayload(input: TaxReturnInputDraft, line?: string): ExplainPayload {
  return payloadOf<ExplainPayload>(
    dispatchReasoningTool("taxharness_explain_line", { input, state: "MA", ...(line === undefined ? {} : { line }) }),
  );
}

function selfEmployedDraft(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: d(90_000), box2FedWithheldCents: d(12_000) }],
    scheduleCNetProfitCents: d(50_000),
    ...overrides,
  };
}

describe("check_gaps hsa_ira and MA Form 1 charitable deduction explanation", () => {
  it("keeps hsa_ira available for self-employed retirement plans without HSA or IRA contributions", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("solo_401k" as const, "sep_ira" as const),
        fc.integer({ min: 100, max: 500_000 }),
        fc.constantFrom("none" as const, "zeroHsa" as const, "zeroIra" as const),
        (planType, amountCents, zeroKind) => {
          const draft = selfEmployedDraft({
            seRetirement: {
              planType,
              owner: "primary",
              ...(planType === "solo_401k"
                ? { employeeDeferralCents: amountCents, employerContributionCents: 0 }
                : { employerContributionCents: amountCents, employeeDeferralCents: 0 }),
            },
            ...(zeroKind === "zeroHsa" ? { hsa: { coverage: "self" as const, directContributionsCents: 0 } } : {}),
            ...(zeroKind === "zeroIra" ? { iraDeduction: { primary: { traditionalContributionCents: 0, rothContributionCents: 0 } } } : {}),
          });
          const payload = gapPayload(draft);
          expect(payload.opportunities.find((entry) => entry.id === "hsa_ira")?.status).toBe("available");
          const radar = payload.missingDocRadar.find((entry) => entry.id === "retirement_hsa");
          expect(radar?.status).toBe("present");
          expect(radar?.matchedCount).toBeGreaterThanOrEqual(1);
        },
      ),
      { numRuns: 24 },
    );
  });

  it("marks hsa_ira entered once an HSA or IRA contribution is present", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("hsa", "primaryTraditional", "primaryRoth", "spouseTraditional", "spouseRoth"),
        fc.integer({ min: 100, max: 700_000 }),
        (kind, amountCents) => {
          const spouseKind = kind === "spouseTraditional" || kind === "spouseRoth";
          const draft = selfEmployedDraft({
            filingStatus: spouseKind ? "mfj" : "single",
            seRetirement: { planType: "solo_401k", owner: "primary", employeeDeferralCents: 100_000 },
            ...(kind === "hsa" ? { hsa: { coverage: "self" as const, directContributionsCents: amountCents } } : {}),
            ...(kind === "primaryTraditional" ? { iraDeduction: { primary: { traditionalContributionCents: amountCents } } } : {}),
            ...(kind === "primaryRoth" ? { iraDeduction: { primary: { rothContributionCents: amountCents } } } : {}),
            ...(kind === "spouseTraditional" ? { iraDeduction: { spouse: { traditionalContributionCents: amountCents } } } : {}),
            ...(kind === "spouseRoth" ? { iraDeduction: { spouse: { rothContributionCents: amountCents } } } : {}),
          });
          const payload = gapPayload(draft);
          expect(payload.opportunities.find((entry) => entry.id === "hsa_ira")?.status).toBe("entered");
        },
      ),
      { numRuns: 24 },
    );
  });

  it("marks hsa_ira entered for positive W-2 Box 12 code W payroll HSA contributions", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 900_000 }), (amountCents) => {
        const draft = selfEmployedDraft({
          w2s: [
            {
              id: "w2",
              owner: "primary",
              employer: "Employer",
              box1WagesCents: d(90_000),
              box2FedWithheldCents: d(12_000),
              box12: [{ code: "W", amountCents }],
            },
          ],
        });
        const payload = gapPayload(draft);
        expect(payload.opportunities.find((entry) => entry.id === "hsa_ira")?.status).toBe("entered");
        const radar = payload.missingDocRadar.find((entry) => entry.id === "retirement_hsa");
        expect(radar?.status).toBe("present");
        expect(radar?.matchedCount).toBeGreaterThanOrEqual(1);
      }),
      { numRuns: 24 },
    );
  });

  it("caps the explained MA Part B charitable deduction at Part B taxable income after investment income", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "MA",
      roundingMode: "cents",
      form1099Ints: [{ id: "i1", owner: "primary", payer: "Bank", box1InterestCents: d(60_000) }],
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: 0,
        charitableCashCents: d(5_000),
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        otherItemizedCents: 0,
      },
    };
    const listing = explainPayload(draft);
    expect(listing.lines?.find((entry) => entry.line === "charitable-deduction")?.amountCents).toBe(0);

    const line1 = explainPayload(draft, "1").line;
    const line2 = explainPayload(draft, "2").line;
    const expectedTaxCents = (line1.amountCents * 5) / 100;
    expect(Number.isInteger(expectedTaxCents)).toBe(true);
    expect(line2.amountCents).toBe(expectedTaxCents);

    const statement = line2.steps[0]?.statement ?? "";
    expect(statement).toContain(`− ${formatUsd(0)} Massachusetts charitable deduction`);
    expect(statement).toContain(formatUsd(line1.amountCents));
    expect(statement).toContain(formatUsd(line2.amountCents));
    expect(statement).not.toContain(formatUsd(d(50_600)));
    expect(line2.steps[0]?.from.length).toBeGreaterThanOrEqual(2);
  });

  it("links the MA charitable deduction for a full-year MA resident who also files a nonresident NY return", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "MA",
      roundingMode: "cents",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Bay Corp",
          box1WagesCents: d(80_000),
          box2FedWithheldCents: d(12_000),
          state: "MA",
          box16StateWagesCents: d(80_000),
          box17StateWithheldCents: d(4_000),
        },
      ],
      partYearStates: [
        { state: "MA", residency: "full_year" },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: d(80_000) },
      ],
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: 0,
        charitableCashCents: d(5_000),
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        otherItemizedCents: 0,
      },
    };
    const listing = explainPayload(draft);
    const charityLine = listing.lines?.find((entry) => entry.line === "charitable-deduction");
    expect(charityLine?.amountCents).toBe(d(5_000));

    const line1 = explainPayload(draft, "1").line;
    const line2 = explainPayload(draft, "2").line;
    expect(line1.steps[0]?.statement).toContain(formatUsd(d(5_000)));
    expect(line2.steps[0]?.statement).toContain(formatUsd(d(5_000)));
    expect(line1.steps[0]?.from.length).toBeGreaterThanOrEqual(2);
    expect(line2.steps[0]?.from.length).toBeGreaterThanOrEqual(2);
  });

  it("surfaces the MA charitable deduction and reconciles the 5% Part B tax calculation", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("scheduleA" as const, "nonItemizer" as const),
        fc.constantFrom("single" as const, "mfs" as const, "mfj" as const),
        fc.integer({ min: 60_000, max: 400_000 }),
        fc.integer({ min: 100, max: 5_000 }),
        (source, filingStatus, wagesDollars, charityDollars) => {
          const charityCents = d(charityDollars);
          const draft: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus,
            state: "MA",
            roundingMode: "cents",
            w2s: [
              { id: "w1", owner: "primary", employer: "Bay Corp", state: "MA", box1WagesCents: d(wagesDollars), box2FedWithheldCents: 0 },
            ],
            ...(source === "scheduleA"
              ? {
                  scheduleA: {
                    stateAndLocalTaxesCents: 0,
                    mortgageInterestCents: 0,
                    charitableCashCents: charityCents,
                    charitableNonCashCents: 0,
                    medicalExpensesCents: 0,
                    otherItemizedCents: 0,
                  },
                }
              : { obbbDeductions: { nonItemizerCharitableCashCents: charityCents } }),
          };
          const listing = explainPayload(draft);
          const charityLine = listing.lines?.find((entry) => /charitable deduction/i.test(entry.label));
          expect(charityLine?.amountCents).toBe(charityCents);

          const taxableIncome = explainPayload(draft, "taxable-income").line;
          expect(taxableIncome.steps[0]?.statement).toContain(formatUsd(charityCents));

          const line1 = explainPayload(draft, "1").line;
          const line2 = explainPayload(draft, "2").line;
          const expectedBaseCents = line1.amountCents - charityCents;
          expect(expectedBaseCents).toBeGreaterThan(0);
          const expectedTaxCents = (expectedBaseCents * 5) / 100;
          expect(Number.isInteger(expectedTaxCents)).toBe(true);
          expect(line2.amountCents).toBe(expectedTaxCents);

          const statement = line2.steps[0]?.statement ?? "";
          expect(statement).toContain("Massachusetts charitable deduction");
          expect(statement).toContain(formatUsd(charityCents));
          expect(statement).toContain(formatUsd(expectedBaseCents));
          expect(statement).toContain(formatUsd(expectedTaxCents));
          expect(statement).toContain("5%");
          expect(line2.steps[0]?.from.length).toBeGreaterThanOrEqual(2);
        },
      ),
      { numRuns: 24 },
    );
  });
});
