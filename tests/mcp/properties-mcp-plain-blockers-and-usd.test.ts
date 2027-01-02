import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { plainMessageFor } from "../../src/mcp/core/blocker-prompts.js";
import { buildSummaryUsd, type SummaryUsd } from "../../src/mcp/core/display-usd.js";
import { attachBlockerFieldPaths, type BlockingReason } from "../../src/mcp/core/input-diagnostics.js";
import { attachExtractionReviews, EXTRACTION_REVIEW_CODE, withPendingExtractionReviews } from "../../src/mcp/core/review-queue.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { CALCULATION_OUTPUT_SCHEMA } from "../../src/mcp/core/tool-schemas.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { DISCOVERY_TOOLS } from "../../src/mcp/tool-discovery.js";
import { evaluateWorkspaceInput, totalsOf } from "../../src/mcp/workspace/eval.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form1040BalanceLines } from "../../src/tax/index.js";

function oracleUsd(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const dollars = Math.trunc(abs / 100);
  const rem = String(abs % 100).padStart(2, "0");
  const grouped = String(dollars).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}$${grouped}.${rem}`;
}

function parseToolJson<T>(result: ReturnType<typeof dispatchToolCall>): T {
  const text = result.content[0]?.text;
  if (typeof text !== "string") throw new Error("Missing tool response text");
  return JSON.parse(text) as T;
}

const KNOWN_REAL_CODES = [
  "DEPENDENT_CREDIT_DEPENDENT_ROSTER",
  "DEPENDENT_CREDIT_SPECIAL_SITUATIONS",
  "DEPENDENT_CREDIT_TAXPAYER_TIN",
  "DEPENDENT_CREDIT_DEPENDENT_FACTS",
  "DEPENDENT_CREDIT_MEDICAID_WAIVER",
  "FORM_2210_UNDERPAYMENT_REVIEW",
  "FORM_2210_PENALTY_UNRESOLVED",
  "FORM_2210_ESTIMATED_PAYMENTS_MISMATCH",
  "FORM_2210_WITHHOLDING_MISMATCH",
  "MFS_SPOUSE_ITEMIZING_CHECK",
  "MULTI_STATE_APPORTIONMENT_UNSUPPORTED",
  "CENTS_ESTIMATE",
  "EARNED_INCOME_CREDIT_REVIEW",
  "W2_OWNER_UNCONFIRMED",
  "W2_STATE_MISSING",
  "W2_CODE_W_HSA_COVERAGE_MISSING",
  "FORM_1099_STATE_MISSING",
  "FORM_1099G_STATE_REFUND_REVIEW",
  "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW",
  "EXTRACTION_NEEDS_REVIEW",
  "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED",
  "FORM_1095_A_COVERAGE_REVIEW",
  "SCHEDULE_D_RATE_GAIN_REVIEW",
  "MEDICAID_WAIVER_REVIEW",
  "STATE_SUPERSEDED_BY_PART_YEAR_STATES",
  "FORM_1040_DEPENDENT_DETAILS",
  "FORM_8863_DETAILS_INCOMPLETE",
  "FORM_8962_DETAILS_INCOMPLETE",
  "ID_CTC_RESIDENCY_DAYS_REQUIRED",
  "ID_GROCERY_RESIDENCY_MONTHS_REQUIRED",
  "ID_GROCERY_RESIDENCY_MONTHS_ESTIMATED",
  "MA_RESIDENCY_DAYS_REQUIRED",
  "NJ_RESIDENCY_MONTHS_REQUIRED",
  "NY_PART_YEAR_LOCAL_MONTHS_REQUIRED",
  "NY_PART_YEAR_LOCAL_MONTHS_CONFLICT",
  "VA_RESIDENCY_DAYS_REQUIRED",
] as const;

type Blocker = { code: string; message: string; plainMessage?: string; fieldPath?: string };

describe("MCP summaryUsd display view", () => {
  it("matches exact formatted integer cents across randomized federal-only, single-state, refund, owed, and even returns", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2024, 2025, 2026) as fc.Arbitrary<2024 | 2025 | 2026>,
        fc.constantFrom("cents", "wholeDollar") as fc.Arbitrary<"cents" | "wholeDollar">,
        fc.constantFrom("none", "NC", "CA") as fc.Arbitrary<"none" | "NC" | "CA">,
        fc.integer({ min: 0, max: 35_000_000 }),
        fc.constantFrom("refund", "owed", "even") as fc.Arbitrary<"refund" | "owed" | "even">,
        fc.integer({ min: 100, max: 500_000 }),
        fc.integer({ min: 0, max: 2_000_000 }),
        (taxYear, roundingMode, state, wagesCents, mode, deltaCents, stateWithheldCents) => {
          const base: TaxReturnInputDraft = {
            taxYear,
            filingStatus: "single",
            state,
            roundingMode,
            federalDependentCredits: { dependents: [] },
            w2s:
              wagesCents > 0
                ? [
                    {
                      id: "w2-1",
                      owner: "primary",
                      employer: "Acme Corp",
                      ...(state !== "none" ? { state, box16StateWagesCents: wagesCents, box17StateWithheldCents: stateWithheldCents } : {}),
                      box1WagesCents: wagesCents,
                      box2FedWithheldCents: 0,
                    },
                  ]
                : [],
          };
          const probe = calculateReturn(base);
          const fedTax = probe.federal.totalTaxCents;
          const fedWithheld =
            wagesCents === 0 ? 0 : mode === "refund" ? fedTax + deltaCents : mode === "owed" ? Math.max(0, fedTax - deltaCents) : fedTax;
          const input: TaxReturnInputDraft = {
            ...base,
            w2s:
              wagesCents > 0
                ? [
                    {
                      id: "w2-1",
                      owner: "primary",
                      employer: "Acme Corp",
                      ...(state !== "none" ? { state, box16StateWagesCents: wagesCents, box17StateWithheldCents: stateWithheldCents } : {}),
                      box1WagesCents: wagesCents,
                      box2FedWithheldCents: fedWithheld,
                    },
                  ]
                : [],
          };

          const result = calculateReturn(input);
          const balance = form1040BalanceLines(result.federal);
          const expectedFederal: SummaryUsd = {
            totalIncome: oracleUsd(result.federal.totalIncomeCents),
            agi: oracleUsd(result.federal.agiCents),
            taxableIncome: oracleUsd(result.federal.taxableIncomeCents),
            federalTax: oracleUsd(result.federal.totalTaxCents),
            federalWithholding: oracleUsd(result.federal.totalWithheldCents),
            ...(balance.refundCents > 0 ? { federalRefund: oracleUsd(balance.refundCents) } : {}),
            ...(balance.owedCents > 0 ? { federalBalanceDue: oracleUsd(balance.owedCents) } : {}),
          };

          const calcPayload = parseToolJson<{ summaryUsd: SummaryUsd; federal: Record<string, unknown> }>(
            dispatchToolCall("taxharness_calculate", { input }),
          );
          expect(buildSummaryUsd(result)).toEqual(calcPayload.summaryUsd);
          expect(calcPayload.summaryUsd.totalIncome).toBe(expectedFederal.totalIncome);
          expect(calcPayload.summaryUsd.agi).toBe(expectedFederal.agi);
          expect(calcPayload.summaryUsd.taxableIncome).toBe(expectedFederal.taxableIncome);
          expect(calcPayload.summaryUsd.federalTax).toBe(expectedFederal.federalTax);
          expect(calcPayload.summaryUsd.federalWithholding).toBe(expectedFederal.federalWithholding);
          expect(calcPayload.summaryUsd.federalRefund).toBe(expectedFederal.federalRefund);
          expect(calcPayload.summaryUsd.federalBalanceDue).toBe(expectedFederal.federalBalanceDue);
          expect(Object.hasOwn(calcPayload.summaryUsd, "federalRefund")).toBe(balance.refundCents > 0);
          expect(Object.hasOwn(calcPayload.summaryUsd, "federalBalanceDue")).toBe(balance.owedCents > 0);

          for (const [key, value] of Object.entries(calcPayload.federal)) {
            if (key === "deductionUsed") expect(typeof value).toBe("string");
            else if (key === "form2210") expect(typeof value).toBe("object");
            else expect(Number.isInteger(value), `federal.${key} must remain integer`).toBe(true);
          }

          if (state === "none") {
            expect(Object.hasOwn(calcPayload.summaryUsd, "states")).toBe(false);
          } else {
            const st = result.state;
            expect(calcPayload.summaryUsd.states).toEqual([
              {
                code: st.code,
                stateTax: oracleUsd(st.totalTaxCents),
                ...(st.refundCents > 0 ? { stateRefund: oracleUsd(st.refundCents) } : {}),
                ...(st.amountOwedCents > 0 ? { stateBalanceDue: oracleUsd(st.amountOwedCents) } : {}),
              },
            ]);
          }

          const evaluated = evaluateWorkspaceInput(input);
          expect(evaluated.ok).toBe(true);
          if (evaluated.ok) {
            expect(totalsOf(evaluated.evaluation)?.summaryUsd).toEqual(calcPayload.summaryUsd);
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  it("includes per-state USD summaries for multi-state part-year returns and declares summaryUsd as a top-level schema sibling", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      partYearStates: [
        { state: "NC", residency: "part_year", apportionmentRatio: 0.5, stateSourceIncomeCents: 5_000_000 },
        { state: "MA", residency: "part_year", apportionmentRatio: 0.5, stateSourceIncomeCents: 5_000_000 },
      ],
      w2s: [
        {
          id: "w2-nc",
          owner: "primary",
          employer: "NC Co",
          state: "NC",
          box1WagesCents: 5_000_000,
          box2FedWithheldCents: 700_000,
          box16StateWagesCents: 5_000_000,
          box17StateWithheldCents: 250_000,
        },
        {
          id: "w2-ma",
          owner: "primary",
          employer: "MA Co",
          state: "MA",
          box1WagesCents: 5_000_000,
          box2FedWithheldCents: 700_000,
          box16StateWagesCents: 5_000_000,
          box17StateWithheldCents: 250_000,
        },
      ],
    };

    const result = calculateReturn(input);
    const payload = parseToolJson<{ summaryUsd: SummaryUsd }>(dispatchToolCall("taxharness_calculate", { input }));
    expect(payload.summaryUsd.states?.map((s) => s.code).sort()).toEqual(["MA", "NC"]);
    for (const raw of result.stateReturns ?? []) {
      const entry = payload.summaryUsd.states?.find((s) => s.code === raw.code);
      expect(entry).toEqual({
        code: raw.code,
        stateTax: oracleUsd(raw.totalTaxCents),
        ...(raw.refundCents > 0 ? { stateRefund: oracleUsd(raw.refundCents) } : {}),
        ...(raw.amountOwedCents > 0 ? { stateBalanceDue: oracleUsd(raw.amountOwedCents) } : {}),
      });
    }

    expect(CALCULATION_OUTPUT_SCHEMA.properties.summaryUsd.type).toBe("object");
    expect(CALCULATION_OUTPUT_SCHEMA.properties.federal.additionalProperties).toEqual({ type: "integer" });
  });
});

describe("MCP plainMessage blocker prompts", () => {
  it("provides concise plain-English taxpayer prompts for all mapped real blocker codes without altering technical messages", () => {
    for (const code of KNOWN_REAL_CODES) {
      const prompt = plainMessageFor(code);
      expect(typeof prompt, code).toBe("string");
      expect(prompt?.length, code).toBeGreaterThanOrEqual(30);
      expect(prompt?.length, code).toBeLessThanOrEqual(220);
      expect(prompt, code).not.toMatch(/IRC §|fieldPath|roundingMode|letIrsCalculatePenalty|reviewedWarnings/);
    }

    const technical = "Original engine diagnostic text.";
    const enriched = attachBlockerFieldPaths([
      ...KNOWN_REAL_CODES.map((code) => ({ code, message: `${code}: ${technical}` })),
      { code: "UNMAPPED_SYNTHETIC_CODE", message: technical },
    ]);
    for (const code of KNOWN_REAL_CODES) {
      const item = enriched.find((entry) => entry.code === code);
      expect(item?.message).toBe(`${code}: ${technical}`);
      expect(item?.plainMessage).toBe(plainMessageFor(code));
    }
    const unmapped = enriched.find((entry) => entry.code === "UNMAPPED_SYNTHETIC_CODE");
    expect(unmapped?.message).toBe(technical);
    expect(Object.hasOwn(unmapped ?? {}, "plainMessage")).toBe(false);

    const ftcPrompt = plainMessageFor(
      "DEPENDENT_CREDIT_SPECIAL_SITUATIONS",
      "A foreign tax credit above the direct-credit limit requires manual review of Schedule 8812.",
    );
    expect(ftcPrompt).toMatch(/foreign tax credit/i);
    expect(ftcPrompt).not.toMatch(/custody/i);
    expect(plainMessageFor("DEPENDENT_CREDIT_SPECIAL_SITUATIONS")).toMatch(/Puerto Rico.*foreign earned.*American Samoa/i);
    expect(plainMessageFor("DEPENDENT_CREDIT_TAXPAYER_TIN")).toMatch(/valid for work.*another taxpayer ID.*do not share/i);
    expect(plainMessageFor("W2_CODE_W_HSA_COVERAGE_MISSING")).toMatch(/self-only or family.*months.*eligible/i);
    expect(plainMessageFor("W2_CODE_W_HSA_COVERAGE_MISSING")).not.toMatch(/medical expenses/i);
    expect(plainMessageFor("FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED")).toMatch(/qualified medical expenses.*rolled over/i);
    expect(plainMessageFor("MULTI_STATE_APPORTIONMENT_UNSUPPORTED")).toMatch(/full-year, part-year, or nonresident/i);
    expect(plainMessageFor("MULTI_STATE_APPORTIONMENT_UNSUPPORTED")).not.toMatch(/W-2s cover more than one state/i);
  });

  it("uses context-specific plainMessage prompts for real diagnostic paths", () => {
    const depExclusions = parseToolJson<{ blockingReasons: Blocker[] }>(
      dispatchToolCall("taxharness_calculate", {
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "wholeDollar",
          federalDependentCredits: {
            primaryTin: "work_ssn",
            dependents: [{ qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
          },
        },
      }),
    );
    const exclBlocker = depExclusions.blockingReasons.find((b) => b.code === "DEPENDENT_CREDIT_SPECIAL_SITUATIONS");
    expect(exclBlocker?.plainMessage).toMatch(/Puerto Rico/i);
    expect(exclBlocker?.plainMessage).not.toMatch(/custody/i);

    const depFtc = parseToolJson<{ blockingReasons: Blocker[] }>(
      dispatchToolCall("taxharness_calculate", {
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "wholeDollar",
          form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: 100_000, box7ForeignTaxPaidCents: 50_000 }],
          federalDependentCredits: {
            primaryTin: "work_ssn",
            dependents: [{ qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
            specialSituations: false,
          },
        },
      }),
    );
    const ftcBlocker = depFtc.blockingReasons.find((b) => b.code === "DEPENDENT_CREDIT_SPECIAL_SITUATIONS");
    expect(ftcBlocker?.plainMessage).toMatch(/foreign tax credit/i);

    const singleStatePartYear = parseToolJson<{ blockingReasons: Blocker[] }>(
      dispatchToolCall("taxharness_calculate", {
        input: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          partYearStates: [{ state: "NC", residency: "part_year" }],
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "NC Co",
              state: "NC",
              box1WagesCents: 5_000_000,
              box2FedWithheldCents: 500_000,
              box16StateWagesCents: 5_000_000,
              box17StateWithheldCents: 200_000,
            },
          ],
        },
      }),
    );
    const stateBlocker = singleStatePartYear.blockingReasons.find((b) => b.code === "MULTI_STATE_APPORTIONMENT_UNSUPPORTED");
    expect(stateBlocker?.plainMessage).toMatch(/full-year, part-year, or nonresident/i);
    expect(stateBlocker?.plainMessage).not.toMatch(/more than one state/i);
  });

  it("attaches plainMessage in validate, calculate, filing_plan, and pending extraction review outputs", () => {
    const cases: Array<{ code: string; input: Record<string, unknown> }> = [
      {
        code: "CENTS_ESTIMATE",
        input: { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents", federalDependentCredits: { dependents: [] } },
      },
      {
        code: "DEPENDENT_CREDIT_DEPENDENT_ROSTER",
        input: { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "wholeDollar" },
      },
      {
        code: "MFS_SPOUSE_ITEMIZING_CHECK",
        input: {
          taxYear: 2025,
          filingStatus: "mfs",
          state: "none",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
        },
      },
      {
        code: "FORM_2210_UNDERPAYMENT_REVIEW",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
        },
      },
      {
        code: "W2_OWNER_UNCONFIRMED",
        input: {
          taxYear: 2025,
          filingStatus: "mfj",
          state: "none",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              ownerUncertain: true,
              employer: "Acme",
              box1WagesCents: 5_000_000,
              box2FedWithheldCents: 500_000,
            },
          ],
        },
      },
      {
        code: "W2_STATE_MISSING",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme",
              box1WagesCents: 5_000_000,
              box2FedWithheldCents: 500_000,
              box17StateWithheldCents: 100_000,
            },
          ],
        },
      },
      {
        code: "W2_CODE_W_HSA_COVERAGE_MISSING",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme",
              box1WagesCents: 5_000_000,
              box2FedWithheldCents: 500_000,
              box12: [{ code: "W", amountCents: 100_000 }],
            },
          ],
        },
      },
      {
        code: "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          form1099Ints: [{ id: "i1", payer: "Muni", box1InterestCents: 0, box9PrivateActivityBondInterestCents: 50_000 }],
        },
      },
      {
        code: "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          form1099SAs: [{ id: "sa1", box1GrossDistributionCents: 50_000 }],
        },
      },
    ];

    for (const { code, input } of cases) {
      for (const toolName of ["taxharness_validate", "taxharness_calculate", "taxharness_filing_plan"] as const) {
        const payload = parseToolJson<{ blockingReasons: Blocker[] }>(dispatchToolCall(toolName, { input }));
        const blocker = payload.blockingReasons.find((item) => item.code === code);
        expect(blocker?.code, `${toolName} missing ${code}`).toBe(code);
        expect(blocker?.plainMessage, `${toolName} ${code}`).toBe(plainMessageFor(code));
      }
    }

    const withReview: Record<string, unknown> = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
    };
    attachExtractionReviews(withReview, [{ code: "legibility", message: "Verify box 1.", pathDigest: null }]);
    const validated = parseToolJson<{ blockingReasons: Blocker[]; manualSteps: Blocker[] }>(
      dispatchToolCall("taxharness_validate", { input: withReview }),
    );
    const reviewBlocker = validated.blockingReasons.find((item) => item.code === EXTRACTION_REVIEW_CODE);
    expect(reviewBlocker?.plainMessage).toBe(plainMessageFor(EXTRACTION_REVIEW_CODE));
    const direct = withPendingExtractionReviews(
      { filingReadiness: "ready" as const, blockingReasons: [] as BlockingReason[], manualSteps: [] as BlockingReason[] },
      [{ code: "legibility", message: "Verify box 1.", pathDigest: null }],
    );
    expect(direct.blockingReasons.find((item) => item.code === EXTRACTION_REVIEW_CODE)?.plainMessage).toBe(
      plainMessageFor(EXTRACTION_REVIEW_CODE),
    );
  });

  it("stays within MCP wire-byte ceilings", () => {
    const fullBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(resolveStdioTools(false)) }));
    const compactBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(DISCOVERY_TOOLS) }));
    expect(fullBytes).toBeLessThan(29_500);
    expect(fullBytes).toBeLessThanOrEqual(30_000);
    expect(compactBytes).toBeLessThanOrEqual(2_200);

    const plan = dispatchToolCall("taxharness_filing_plan", {
      input: {
        taxYear: 2025,
        filingStatus: "single",
        state: "NC",
        roundingMode: "wholeDollar",
        w2s: [
          {
            id: "w2-1",
            owner: "primary",
            employer: "Acme Corp",
            state: "NC",
            box1WagesCents: 7_500_000,
            box2FedWithheldCents: 900_000,
            box16StateWagesCents: 7_500_000,
            box17StateWithheldCents: 300_000,
          },
        ],
      },
      compact: true,
    });
    expect(Buffer.byteLength(plan.content[0]?.text ?? "")).toBeLessThanOrEqual(6_000);
  });
});
