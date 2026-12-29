import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { analyzeReturnGaps } from "../../src/tax/quick-check.js";

const cents = fc.integer({ min: 1, max: 5_000_000 });
const wholeDollarCents = fc.integer({ min: 1, max: 50_000 }).map((dollars) => dollars * 100);
const OVERLAP = "STUDENT_LOAN_INTEREST_OVERLAP_REVIEW";

function draft(overrides: Partial<TaxReturnInputDraft>, wagesCents = 6_000_000): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NC",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 800_000,
        box3SsWagesCents: Math.min(wagesCents, 6_000_000),
        state: "NC",
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: 200_000,
      },
    ],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    ...overrides,
  };
}

const analyze = (input: TaxReturnInputDraft) => analyzeReturnGaps(input, calculateReturn(input));

describe("quick check and overlap readiness", () => {
  it("flags a $0-basis lot only while computed federal gain still equals full proceeds", async () => {
    const basis = fc.record({
      esppOrdinaryIncomeCents: fc.option(fc.oneof(fc.constant(0), wholeDollarCents), { nil: undefined }),
      adjustmentCents: fc.option(
        fc.oneof(
          fc.constant(0),
          wholeDollarCents.map((value) => -value),
        ),
        { nil: undefined },
      ),
      costBasisCents: fc.oneof(fc.constant(0), wholeDollarCents),
    });
    await fc.assert(
      fc.asyncProperty(basis, wholeDollarCents, async (fields, proceedsCents) => {
        const input = draft({
          capitalLots: [{ id: "lot", source: "1099-b", broker: "Broker", description: "RSU", term: "short", proceedsCents, ...fields }],
        });
        const result = calculateReturn(input);
        const gainEqualsFullProceeds = result.federal.scheduleD.netShortTermGainLossCents === proceedsCents;
        expect(analyzeReturnGaps(input, result).clues.some((clue) => clue.id === "zero_basis_lots")).toBe(gainEqualsFullProceeds);
      }),
      { numRuns: 60 },
    );
  });

  it("clears zero_basis_lots for Code B esppOrdinaryIncomeCents and keeps it when adjustmentCents: 0 ignores it", async () => {
    await fc.assert(
      fc.asyncProperty(wholeDollarCents, wholeDollarCents, async (proceedsCents, esppOrdinaryIncomeCents) => {
        const applied = draft({
          capitalLots: [
            {
              id: "lot-applied",
              source: "1099-b",
              broker: "Broker",
              description: "ESPP",
              term: "short",
              proceedsCents,
              costBasisCents: 0,
              esppOrdinaryIncomeCents,
            },
          ],
        });
        const appliedResult = calculateReturn(applied);
        expect(appliedResult.federal.scheduleD.netShortTermGainLossCents).toBeLessThan(proceedsCents);
        expect(analyzeReturnGaps(applied, appliedResult).clues.some((clue) => clue.id === "zero_basis_lots")).toBe(false);

        const ignored = draft({
          capitalLots: [
            {
              id: "lot-ignored",
              source: "1099-b",
              broker: "Broker",
              description: "ESPP",
              term: "short",
              proceedsCents,
              costBasisCents: 0,
              adjustmentCents: 0,
              esppOrdinaryIncomeCents,
            },
          ],
        });
        const ignoredResult = calculateReturn(ignored);
        expect(ignoredResult.federal.scheduleD.netShortTermGainLossCents).toBe(proceedsCents);
        expect(analyzeReturnGaps(ignored, ignoredResult).clues.some((clue) => clue.id === "zero_basis_lots")).toBe(true);
      }),
      { numRuns: 40 },
    );
  });

  it("cites Box 12 code V in the equity clue only when a W-2 carries it", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100_000, max: 60_000_000 }), fc.boolean(), async (wagesCents, hasCodeV) => {
        const base = draft({}, wagesCents);
        const input = hasCodeV ? { ...base, w2s: [{ ...base.w2s![0]!, box12: [{ code: "V", amountCents: 100_000 }] }] } : base;
        const clue = analyze(input).clues.find((entry) => entry.id === "equity_comp_no_brokerage");
        expect(clue !== undefined).toBe(hasCodeV || wagesCents >= 20_000_000);
        if (clue) expect(clue.detail.includes("code V")).toBe(hasCodeV);
      }),
      { numRuns: 60 },
    );
  });

  it("counts Saver's Credit contributions as retirement documentation", async () => {
    const amount = fc.oneof(fc.constant(0), cents);
    await fc.assert(
      fc.asyncProperty(amount, amount, async (primary, spouse) => {
        const input = draft({
          filingStatus: "mfj",
          saversCredit: { primary: { contributionsCents: primary }, spouse: { contributionsCents: spouse } },
        });
        const radar = analyze(input).missingDocRadar.find((entry) => entry.id === "retirement_hsa");
        expect(radar?.status).toBe(primary > 0 || spouse > 0 ? "present" : "missing");
      }),
      { numRuns: 30 },
    );
  });

  it("keeps doubly entered student loan interest out of ready until it is confirmed", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 2_500 }), fc.integer({ min: 1, max: 2_500 }), async (manualDollars, statementDollars) => {
        const input = draft({
          studentLoanInterest: { interestPaidCents: manualDollars * 100, form1098EReceived: true },
          form1098Es: [{ id: "e1", box1StudentLoanInterestCents: statementDollars * 100 }],
        });
        const result = calculateReturn(input);
        const pending = filingReadiness(input, result);
        expect(pending.status).toBe("draft");
        expect(pending.reasons.map((reason) => reason.code)).toContain(OVERLAP);
        const confirmed = filingReadiness({ ...input, reviewedWarnings: [OVERLAP] }, result);
        expect(confirmed.reasons.map((reason) => reason.code)).not.toContain(OVERLAP);
        expect(confirmed.status).toBe("ready");
      }),
      { numRuns: 30 },
    );
  });
});
