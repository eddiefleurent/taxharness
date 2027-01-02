import * as fc from "fast-check";
import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeQuarterlyEstimatedTax as computeFromCalc,
  splitQuarterlyCents as splitFromCalc,
} from "../../src/export/federal/f1040es-calc.js";
import {
  computeQuarterlyEstimatedTax as computeFromFields,
  FORM_1040ES_VOUCHER_FIELDS,
  mapForm1040ESFields,
  splitQuarterlyCents as splitFromFields,
} from "../../src/export/federal/f1040es-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import type { EligibleTaxBreak } from "../../src/mcp/core/tax-break-discovery.js";
import { formatUsd } from "../../src/tax/core/money.js";
import type { FilingStatus, RoundingMode, StateCode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import { individualBreakAmounts } from "../../src/tax/index.js";
import { QuickCheckPanel } from "../../src/ui/review/QuickCheckPanel.js";
import { QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import { deduplicateOpportunities, taxBreakReviewAnchor } from "../../src/ui/review/quick-check-tax-breaks.js";
import { VouchersCard } from "../../src/ui/review/VouchersCard.js";
import { findAnchorElement } from "../../src/ui/shared/anchor-focus.js";
import { JSON_ONLY_FIELD_ANCHOR } from "../../src/ui/shared/review-anchor-registry.js";
import { jumpToAnchor } from "../../src/ui/shared/review-targets.js";

interface MountedDom {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const mountedDoms: MountedDom[] = [];

async function mountDom(element: ReactElement): Promise<MountedDom> {
  const win = new Window({ url: "http://localhost:5173/" });
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLDetailsElement: win.HTMLDetailsElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    CustomEvent: win.CustomEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value);
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const entry = { win, container, root };
  mountedDoms.push(entry);
  await act(async () => {
    root.render(element);
  });
  return entry;
}

afterEach(async () => {
  for (const { root, win } of mountedDoms.splice(0)) {
    await act(async () => {
      root.unmount();
    });
    await win.happyDOM.close();
  }
  vi.unstubAllGlobals();
});

function oracleQuarterlyEstimatedTax(result: TaxCalculationResult) {
  const federal = result.federal;
  const adoptionRefundable = BigInt(individualBreakAmounts(federal.individualBreaks).adoptionRefundableCreditCents);
  const refundable =
    BigInt(federal.additionalChildTaxCreditCents) +
    BigInt(federal.earnedIncomeCreditCents) +
    BigInt(federal.educationRefundableCreditCents) +
    BigInt(federal.netPremiumTaxCreditCents) +
    adoptionRefundable;
  const netTax = BigInt(federal.totalTaxCents) > refundable ? BigInt(federal.totalTaxCents) - refundable : 0n;
  const ninetyPct = (netTax * 90n + 50n) / 100n;
  const safeHarborThreshold = result.filingStatus === "mfs" ? 7_500_000n : 15_000_000n;
  const safeHarborRequired = BigInt(federal.agiCents) > safeHarborThreshold ? (netTax * 110n + 50n) / 100n : netTax;
  const requiredAnnual = ninetyPct < safeHarborRequired ? ninetyPct : safeHarborRequired;
  const withheld = federal.totalWithheldCents > 0 ? BigInt(federal.totalWithheldCents) : 0n;
  const rawTotal = requiredAnnual > withheld ? requiredAnnual - withheld : 0n;
  const wholeDollar = federal.roundingMode === "wholeDollar";
  const totalEstimated = wholeDollar ? ((rawTotal + 50n) / 100n) * 100n : rawTotal;
  const line14b = netTax > withheld ? netTax - withheld : 0n;
  const thresholdMet = totalEstimated > 0n && line14b >= 100_000n;
  let quarters: readonly [number, number, number, number] = [0, 0, 0, 0];
  if (thresholdMet) {
    if (wholeDollar) {
      const base = (totalEstimated / 400n) * 100n;
      quarters = [Number(totalEstimated - 3n * base), Number(base), Number(base), Number(base)];
    } else {
      const base = totalEstimated / 4n;
      quarters = [Number(totalEstimated - 3n * base), Number(base), Number(base), Number(base)];
    }
  }
  return {
    thresholdMet,
    totalEstimatedTaxCents: Number(totalEstimated),
    quarterlyAmountsCents: quarters,
    estimatedTaxYear: federal.taxYear + 1,
  };
}

function mcpCheckGapsBreaks(input: TaxReturnInputDraft): EligibleTaxBreak[] {
  const response = dispatchReasoningTool("taxharness_check_gaps", { input, detail: "full" });
  expect(response.isError).not.toBe(true);
  const text = response.content[0]?.text ?? "";
  const parsed = JSON.parse(text) as { eligibleTaxBreaks?: EligibleTaxBreak[] };
  return parsed.eligibleTaxBreaks ?? [];
}

function extractRenderedBreakRows(markup: string) {
  const win = new Window();
  win.document.body.innerHTML = markup;
  const items = [...win.document.querySelectorAll('[data-testid^="tax-break-item-"]')];
  const rows = items.map((el) => {
    const id = el.getAttribute("data-break-id") ?? "";
    const scope = el.getAttribute("data-break-scope") ?? "";
    const rawBenefit = el.getAttribute("data-benefit-cents") ?? "";
    const title = el.querySelector("strong")?.textContent ?? "";
    const question = el.querySelector("p")?.textContent ?? "";
    const groupEl = el.closest('[data-testid^="quick-check-breaks-"]');
    const groupId = groupEl?.getAttribute("data-testid")?.replace("quick-check-breaks-", "") ?? "";
    return {
      id,
      scope,
      maxPotentialBenefitCents: rawBenefit === "" ? null : Number(rawBenefit),
      title,
      question,
      groupId,
      text: el.textContent ?? "",
    };
  });
  const opportunityRows = [...win.document.querySelectorAll('[data-testid^="opportunity-item-"]')].map((el) => ({
    id: (el.getAttribute("data-testid") ?? "").replace("opportunity-item-", ""),
    text: el.textContent ?? "",
  }));
  win.close();
  return { rows, opportunityRows };
}

describe("Form 1040-ES calculator and VouchersCard parity properties", () => {
  it("Property: splitQuarterlyCents conserves exact cents across arbitrary non-negative totals", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 500_000_000 }), (total) => {
        const fromCalc = splitFromCalc(total);
        const fromFields = splitFromFields(total);
        expect(fromCalc).toEqual(fromFields);
        const [q1, q2, q3, q4] = fromCalc;
        expect(q1 + q2 + q3 + q4).toBe(total);
        expect(q2).toBe(q3);
        expect(q3).toBe(q4);
        expect(q1 - q2).toBeGreaterThanOrEqual(0);
        expect(q1 - q2).toBeLessThanOrEqual(3);
      }),
      { numRuns: 100, seed: 20260415 },
    );
  });

  it("Property: VouchersCard, f1040es-calc, and f1040es-fields match independent BigInt oracle across wholeDollar and cents modes", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<TaxYear>(2024, 2025, 2026),
        fc.constantFrom<FilingStatus>("single", "mfj", "hoh", "mfs"),
        fc.constantFrom<RoundingMode>("wholeDollar", "cents"),
        fc.integer({ min: 0, max: 35_000_000 }),
        fc.integer({ min: 0, max: 8_000_000 }),
        fc.integer({ min: 0, max: 2 }),
        (taxYear, filingStatus, roundingMode, wagesCents, withheldCents, dependentCount) => {
          const input: TaxReturnInputDraft = {
            taxYear,
            filingStatus,
            state: "none",
            roundingMode,
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Synthetic Employer",
                box1WagesCents: wagesCents,
                box2FedWithheldCents: Math.min(withheldCents, wagesCents),
              },
            ],
            ...(dependentCount > 0
              ? {
                  federalDependentCredits: {
                    dependents: Array.from({ length: dependentCount }, () => ({
                      qualifyingChildUnder17: true,
                      age: 7,
                      meetsCitizenshipRequirement: true,
                      tin: "work_ssn" as const,
                    })),
                  },
                }
              : {}),
          };
          const result = calculateReturn(input);
          const oracle = oracleQuarterlyEstimatedTax(result);
          const calcOut = computeFromCalc(result);
          const fieldsOut = computeFromFields(result);

          expect(calcOut).toEqual(fieldsOut);
          expect(calcOut.thresholdMet).toBe(oracle.thresholdMet);
          expect(calcOut.totalEstimatedTaxCents).toBe(oracle.totalEstimatedTaxCents);
          expect(calcOut.quarterlyAmountsCents).toEqual(oracle.quarterlyAmountsCents);
          expect(calcOut.estimatedTaxYear).toBe(oracle.estimatedTaxYear);

          const [q1, q2, q3, q4] = calcOut.quarterlyAmountsCents;
          expect(q1 + q2 + q3 + q4).toBe(calcOut.thresholdMet ? calcOut.totalEstimatedTaxCents : 0);
          if (roundingMode === "wholeDollar") {
            for (const q of calcOut.quarterlyAmountsCents) expect(q % 100).toBe(0);
          }

          const mapped = mapForm1040ESFields(result);
          if (!oracle.thresholdMet) {
            expect(mapped).toBeNull();
          } else {
            expect(mapped).not.toBeNull();
            for (let i = 0; i < 4; i++) {
              const fieldKey = FORM_1040ES_VOUCHER_FIELDS[i]?.amount;
              const expectedStr = formatIrsDollarString(oracle.quarterlyAmountsCents[i] ?? 0, roundingMode);
              expect(fieldKey ? mapped?.text[fieldKey] : undefined).toBe(expectedStr);
            }
          }

          const html = renderToStaticMarkup(createElement(VouchersCard, { input, result }));
          expect(html.includes('data-testid="voucher-1040es-download"')).toBe(oracle.thresholdMet);
          if (oracle.thresholdMet) {
            expect(html).toContain(`Download Form 1040-ES — ${formatUsd(oracle.totalEstimatedTaxCents)} for ${oracle.estimatedTaxYear}`);
          }
        },
      ),
      { numRuns: 60, seed: 10402027 },
    );
  });
});

describe("QuickCheckPanel eligibleTaxBreaks parity with taxharness_check_gaps", () => {
  it("Property: QuickCheckPanel renders the exact eligibleTaxBreaks from taxharness_check_gaps without duplicates or contradictory opportunities", () => {
    const breakStates: readonly StateCode[] = ["none", "CA", "MA", "NJ", "MN", "WI", "IN", "IL", "NY", "GA", "SC", "OR"];
    fc.assert(
      fc.property(
        fc.constantFrom<TaxYear>(2024, 2025, 2026),
        fc.constantFrom<FilingStatus>("single", "mfj", "hoh", "mfs"),
        fc.constantFrom<StateCode>(...breakStates),
        fc.integer({ min: 0, max: 220_000 }),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (taxYear, filingStatus, state, wagesDollars, hasYoungChild, hasSeIncome, hasEnteredHsa, hasEnteredStudentLoan) => {
          const input: TaxReturnInputDraft = {
            taxYear,
            filingStatus,
            state,
            roundingMode: "wholeDollar",
            w2s:
              wagesDollars > 0
                ? [
                    {
                      id: "w1",
                      owner: "primary",
                      employer: "Synthetic Corp",
                      box1WagesCents: wagesDollars * 100,
                      box2FedWithheldCents: Math.floor(wagesDollars * 0.12) * 100,
                      ...(state !== "none" ? { state } : {}),
                    },
                  ]
                : [],
            ...(hasYoungChild
              ? {
                  federalDependentCredits: {
                    dependents: [{ qualifyingChildUnder17: true, age: 6, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
                  },
                }
              : {}),
            ...(hasSeIncome
              ? {
                  form1099Necs: [
                    {
                      id: "n1",
                      owner: "primary",
                      payer: "Client LLC",
                      box1NonemployeeCompensationCents: 2_500_000,
                      box4FedWithheldCents: 0,
                    },
                  ],
                }
              : {}),
            ...(hasEnteredHsa ? { hsa: { coverage: "self", directContributionsCents: 100_000 } } : {}),
            ...(hasEnteredStudentLoan ? { studentLoanInterest: { interestPaidCents: 100_000 } } : {}),
          };
          const result = calculateReturn(input);
          const mcpBreaks = mcpCheckGapsBreaks(input);
          const markup = renderToStaticMarkup(
            createElement(QuickCheckPanel, {
              input,
              result,
              priorSummary: null,
              onChange: () => undefined,
              onOptionsChange: () => undefined,
              onJumpToReview: () => undefined,
              onContinueToSheet: () => undefined,
              onAddMissingFiles: () => undefined,
            }),
          );
          const { rows, opportunityRows } = extractRenderedBreakRows(markup);

          const renderedIds = rows.map((row) => row.id);
          const mcpIds = mcpBreaks.map((entry) => entry.id);
          expect(new Set(renderedIds).size).toBe(renderedIds.length);
          expect([...renderedIds].sort()).toEqual([...mcpIds].sort());

          const byId = new Map(rows.map((row) => [row.id, row]));
          for (const expected of mcpBreaks) {
            const actual = byId.get(expected.id);
            expect(actual?.scope).toBe(expected.scope);
            expect(actual?.maxPotentialBenefitCents).toBe(expected.maxPotentialBenefitCents);
            expect(actual?.title).toBe(expected.title);
            expect(actual?.question).toBe(expected.question);
            const expectedGroup = expected.id.startsWith("obbb_") ? "obbb" : expected.scope === "federal" ? "federal" : "state";
            expect(actual?.groupId).toBe(expectedGroup);
            if (expected.maxPotentialBenefitCents !== null) {
              expect(actual?.text).toContain(`Up to ${formatUsd(expected.maxPotentialBenefitCents)}`);
            } else {
              expect(actual?.text).toContain("Verify eligibility");
            }
          }

          const oppMap = new Map(opportunityRows.map((row) => [row.id, row.text]));
          const renderedIdSet = new Set(renderedIds);
          if (renderedIdSet.has("student_loan_interest")) {
            expect(oppMap.has("student_loan")).toBe(false);
          }
          if (renderedIdSet.has("child_dependent_care_credit")) {
            expect(oppMap.has("care")).toBe(false);
          }
          if (renderedIdSet.has("hsa_contribution") || renderedIdSet.has("traditional_ira")) {
            const hsaOpp = oppMap.get("hsa_ira");
            if (hsaOpp !== undefined) expect(hsaOpp).toContain("Entered");
          }
          if (renderedIds.some((id) => id.startsWith("obbb_"))) {
            const obbbOpp = oppMap.get("obbb");
            if (obbbOpp !== undefined) expect(obbbOpp).toContain("Entered");
          }
        },
      ),
      { numRuns: 35, seed: 20260704 },
    );
  });

  it("jumps from every rendered federal, OBBB, modeled, and state tax-break card to a live QuickEditInspector DOM anchor", async () => {
    const scenarios: readonly TaxReturnInputDraft[] = [
      {
        taxYear: 2025,
        filingStatus: "single",
        state: "SC",
        roundingMode: "wholeDollar",
        primaryAge: 72,
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 4_500_000, box2FedWithheldCents: 500_000, state: "SC" }],
        form1099Necs: [{ id: "n1", owner: "primary", payer: "Gig", box1NonemployeeCompensationCents: 1_500_000, box4FedWithheldCents: 0 }],
        form1099Rs: [
          {
            id: "r1",
            owner: "primary",
            payer: "Custodian",
            box1GrossDistributionCents: 500_000,
            box2aTaxableAmountCents: 500_000,
            box7DistributionCode: "7",
            iraSepSimple: true,
          },
        ],
        federalDependentCredits: {
          dependents: [{ qualifyingChildUnder17: true, age: 5, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        },
      },
      {
        taxYear: 2026,
        filingStatus: "single",
        state: "MN",
        roundingMode: "wholeDollar",
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 4_000_000, box2FedWithheldCents: 400_000, state: "MN" }],
      },
      {
        taxYear: 2025,
        filingStatus: "single",
        state: "OR",
        roundingMode: "wholeDollar",
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000, state: "OR" }],
      },
      {
        taxYear: 2025,
        filingStatus: "single",
        state: "NJ",
        roundingMode: "wholeDollar",
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 6_000_000, box2FedWithheldCents: 600_000, state: "NJ" }],
      },
    ];

    const seenBreakIds = new Set<string>();
    for (const input of scenarios) {
      const result = calculateReturn(input);
      const jumped: string[] = [];
      const dom = await mountDom(
        createElement(
          "div",
          null,
          createElement(QuickCheckPanel, {
            input,
            result,
            priorSummary: null,
            onChange: () => undefined,
            onOptionsChange: () => undefined,
            onJumpToReview: (sectionId) => {
              jumped.push(sectionId);
              expect(findAnchorElement(sectionId)).not.toBeNull();
              expect(jumpToAnchor(sectionId)).toBe(true);
            },
            onContinueToSheet: () => undefined,
            onAddMissingFiles: () => undefined,
          }),
          createElement(QuickEditInspector, { input, result, onChange: () => undefined }),
        ),
      );

      const breakItems = [...dom.container.querySelectorAll<HTMLElement>('[data-testid^="tax-break-item-"]')];
      expect(breakItems.length).toBeGreaterThan(0);
      for (const item of breakItems) {
        const id = item.getAttribute("data-break-id") ?? "";
        seenBreakIds.add(id);
        const openButton = [...item.querySelectorAll("button")].find((btn) => btn.textContent?.trim() === "Open");
        if (!openButton) throw new Error(`Missing Open button for tax break ${id}`);
        await act(async () => {
          openButton.click();
        });
      }
      expect(jumped).toHaveLength(breakItems.length);
    }

    expect(seenBreakIds.has("sc_529_deduction")).toBe(true);
    expect(seenBreakIds.has("se_retirement")).toBe(true);
    expect(seenBreakIds.has("se_health_insurance")).toBe(true);
    expect(seenBreakIds.has("home_office")).toBe(true);
    expect(seenBreakIds.has("qcd")).toBe(true);
    expect(seenBreakIds.has("obbb_non_itemizer_charitable")).toBe(true);
    expect(seenBreakIds.has("mn_charitable_subtraction")).toBe(true);
    expect(seenBreakIds.has("or_kicker_credit")).toBe(true);
    expect(seenBreakIds.has("nj_property_tax_benefit")).toBe(true);
  });

  it("maps eitc and education_credits anchors to JSON_ONLY_FIELD_ANCHOR instead of dependents", () => {
    expect(taxBreakReviewAnchor({ id: "eitc" }, 2025)).toBe(JSON_ONLY_FIELD_ANCHOR);
    expect(taxBreakReviewAnchor({ id: "education_credits" }, 2025)).toBe(JSON_ONLY_FIELD_ANCHOR);
    expect(taxBreakReviewAnchor({ id: "savers_credit" }, 2025)).toBe("review-section-breaks-saversCredit");
    expect(taxBreakReviewAnchor({ id: "child_dependent_care_credit" }, 2025)).toBe("review-section-obbb");
  });

  it("preserves HSA/IRA and student-loan reminders when discovery returns no replacement card", () => {
    const pensionHsaInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      primaryAge: 60,
      roundingMode: "wholeDollar",
      form1099Rs: [
        {
          id: "r1",
          owner: "primary",
          payer: "Pension Plan",
          box1GrossDistributionCents: 4_000_000,
          box2aTaxableAmountCents: 4_000_000,
          box7DistributionCode: "7",
        },
      ],
      hsa: { coverage: "self", eligibleMonths: 12 },
    };
    const pensionResult = calculateReturn(pensionHsaInput);
    const markup = renderToStaticMarkup(
      createElement(QuickCheckPanel, {
        input: pensionHsaInput,
        result: pensionResult,
        priorSummary: null,
        onChange: () => undefined,
        onOptionsChange: () => undefined,
        onJumpToReview: () => undefined,
        onContinueToSheet: () => undefined,
        onAddMissingFiles: () => undefined,
      }),
    );
    const { rows, opportunityRows } = extractRenderedBreakRows(markup);
    expect(rows.some((r) => r.id === "hsa_contribution")).toBe(false);
    expect(rows.some((r) => r.id === "traditional_ira")).toBe(false);
    expect(opportunityRows.some((r) => r.id === "hsa_ira")).toBe(true);

    const studentLoanOpp = {
      id: "student_loan",
      title: "Student loan interest",
      reason: "Up to $2,500 above-the-line deduction.",
      status: "available" as const,
      targetAnchor: "#review-section-breaks-studentLoanInterest",
    };
    expect(
      deduplicateOpportunities([studentLoanOpp], { evaluated: true, breaks: [] }, pensionHsaInput, pensionResult).map((o) => o.id),
    ).toEqual(["student_loan"]);
    expect(
      deduplicateOpportunities(
        [studentLoanOpp],
        {
          evaluated: true,
          breaks: [
            {
              id: "student_loan_interest",
              title: "Student Loan Interest Deduction",
              scope: "federal",
              question: "Did you pay student loan interest?",
              inputField: "studentLoanInterest",
              maxPotentialBenefitCents: 25_000,
            },
          ],
        },
        pensionHsaInput,
        pensionResult,
      ),
    ).toEqual([]);
  });

  it("ignores unloaded server-computed state balances during simulation and hydrates the state module in QuickCheckPanel", async () => {
    const caInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 4_000_000, box2FedWithheldCents: 400_000, state: "CA" }],
    };
    const serverResult = calculateReturn(caInput);
    const caTaxBefore = serverResult.state.amountOwedCents;
    expect(serverResult.state.status).toBe("calculated");
    expect(caTaxBefore).toBeGreaterThan(0);

    vi.resetModules();
    const freshLoader = await import("../../src/tax/states/loader.js");
    expect(freshLoader.resolveRegisteredStateModule("CA")).toBeUndefined();

    const freshDiscovery = await import("../../src/mcp/core/tax-break-discovery-core.js");
    const { TaxReturnInputSchema } = await import("../../src/tax/core/schemas.js");
    const parsedInput = TaxReturnInputSchema.parse(caInput);

    const fedOnlyInput: TaxReturnInputDraft = {
      ...caInput,
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 4_000_000, box2FedWithheldCents: 400_000 }],
    };
    const fedOnlyResult = calculateReturn(fedOnlyInput);
    const fedOnlyBreaks = freshDiscovery.discoverEligibleTaxBreaksCore(TaxReturnInputSchema.parse(fedOnlyInput), fedOnlyResult);
    const unloadedBreaks = freshDiscovery.discoverEligibleTaxBreaksCore(parsedInput, serverResult);
    expect(unloadedBreaks.map((brk) => ({ id: brk.id, scope: brk.scope, benefit: brk.maxPotentialBenefitCents }))).toEqual(
      fedOnlyBreaks.map((brk) => ({ id: brk.id, scope: brk.scope, benefit: brk.maxPotentialBenefitCents })),
    );

    const { QuickCheckPanel: FreshQuickCheckPanel } = await import("../../src/ui/review/QuickCheckPanel.js");
    const dom = await mountDom(
      createElement(FreshQuickCheckPanel, {
        input: caInput,
        result: serverResult,
        priorSummary: null,
        onChange: () => undefined,
        onOptionsChange: () => undefined,
        onJumpToReview: () => undefined,
        onContinueToSheet: () => undefined,
        onAddMissingFiles: () => undefined,
      }),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    expect(freshLoader.resolveRegisteredStateModule("CA")?.code).toBe("CA");
    const stateGroup = dom.container.querySelector('[data-testid="quick-check-breaks-state"]');
    expect(stateGroup).not.toBeNull();
    expect(stateGroup?.textContent ?? "").toContain("California");
  });
});
