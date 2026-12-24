import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { InfoReturnSlipsEditor } from "../../src/ui/review/InfoReturnSlipsEditor.js";
import { QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import { ReviewQueueRail } from "../../src/ui/review/ReviewQueueRail.js";
import { correctSpouseOwnersToPrimary } from "../../src/ui/review/review-edits.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import { fieldAnchorId } from "../../src/ui/shared/review-anchor-registry.js";
import { reviewFindingsForW2s } from "../../src/ui/shared/review-findings.js";
import { recordAnchorId, warningAnchor } from "../../src/ui/shared/review-targets.js";
import { runProperty } from "../helpers/property-harness.js";
import { cleanReturn } from "../helpers/warning-readiness-fixtures.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const NON_JOINT_MODES: readonly { filingStatus: FilingStatus; qualifyingSurvivingSpouse?: boolean }[] = [
  { filingStatus: "single" },
  { filingStatus: "mfs" },
  { filingStatus: "hoh" },
  { filingStatus: "mfj", qualifyingSurvivingSpouse: true },
];

interface SpouseFormCase {
  name: string;
  expectedAnchor: string;
  makeDraft: (amountCents: number) => Partial<TaxReturnInputDraft>;
}

const SPOUSE_FORM_CASES: readonly SpouseFormCase[] = [
  {
    name: "form1099Ints",
    expectedAnchor: fieldAnchorId("form1099Ints", 0, "owner"),
    makeDraft: (amountCents) => ({ form1099Ints: [{ id: "int-s", payer: "Bank", owner: "spouse", box1InterestCents: amountCents }] }),
  },
  {
    name: "form1099Divs",
    expectedAnchor: fieldAnchorId("form1099Divs", 0, "owner"),
    makeDraft: (amountCents) => ({
      form1099Divs: [
        {
          id: "div-s",
          payer: "Broker",
          owner: "spouse",
          box1aOrdinaryDividendsCents: amountCents,
          box1bQualifiedDividendsCents: Math.trunc(amountCents / 2),
        },
      ],
    }),
  },
  {
    name: "form1099Necs",
    expectedAnchor: "review-section-tech",
    makeDraft: (amountCents) => ({
      form1099Necs: [{ id: "nec-s", payer: "Client", owner: "spouse", box1NonemployeeCompensationCents: amountCents }],
    }),
  },
  {
    name: "form1099Miscs",
    expectedAnchor: "review-section-tech",
    makeDraft: (amountCents) => ({ form1099Miscs: [{ id: "misc-s", payer: "Payer", owner: "spouse", box3OtherIncomeCents: amountCents }] }),
  },
  {
    name: "form1099Gs",
    expectedAnchor: fieldAnchorId("form1099Gs", 0, "owner"),
    makeDraft: (amountCents) => ({
      form1099Gs: [{ id: "g-s", payerName: "State UI", owner: "spouse", box1UnemploymentCents: amountCents }],
    }),
  },
  {
    name: "form1099Ks",
    expectedAnchor: fieldAnchorId("form1099Ks", 0, "owner"),
    makeDraft: (amountCents) => ({
      form1099Ks: [
        { id: "k-s", payerName: "Processor", owner: "spouse", box1aGrossAmountCents: amountCents, isPersonalOrNonBusiness: true },
      ],
    }),
  },
  {
    name: "formW2Gs",
    expectedAnchor: fieldAnchorId("formW2Gs", 0, "owner"),
    makeDraft: (amountCents) => ({
      formW2Gs: [{ id: "w2g-s", payerName: "Casino", owner: "spouse", box1GrossWinningsCents: amountCents }],
    }),
  },
  {
    name: "ssa1099s",
    expectedAnchor: "review-group-ssa1099s",
    makeDraft: (amountCents) => ({ ssa1099s: [{ recipient: "spouse", box5NetBenefitsCents: amountCents }] }),
  },
  {
    name: "capitalLots",
    expectedAnchor: fieldAnchorId("capitalLots", 0, "owner"),
    makeDraft: (amountCents) => ({
      capitalLots: [
        {
          id: "lot-s",
          source: "1099-b",
          broker: "Broker",
          description: "ETF",
          owner: "spouse",
          term: "long",
          dateAcquired: "2020-01-10",
          dateSold: "2025-06-15",
          proceedsCents: amountCents + d(5_000),
          costBasisCents: d(5_000),
        },
      ],
    }),
  },
];

function baseReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return cleanReturn({ state: "none", ...overrides });
}

describe("non-joint spouse income warning targets and corrections", () => {
  it("property: every spouse-tagged form warning anchor is rendered and resolves in Review & Fix", () => {
    runProperty({
      name: "non-joint spouse warning anchor is rendered",
      runs: 54,
      baseSeed: 0x5007_2025,
      generate: (rng) => ({ formCase: rng.pick(SPOUSE_FORM_CASES), mode: rng.pick(NON_JOINT_MODES), amountCents: rng.cents(500, 15_000) }),
      check: ({ formCase, mode, amountCents }) => {
        const input = baseReturn({
          filingStatus: mode.filingStatus,
          ...(mode.qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse: true } : {}),
          ...formCase.makeDraft(amountCents),
        });
        const result = calculateReturn(input);
        const warning = result.warnings.find((item) => item.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN");
        expect(warning?.code).toBe("SPOUSE_INCOME_ON_NON_JOINT_RETURN");
        const anchor = warningAnchor(warning!.code, input, warning!.target);
        expect(anchor).toBe(formCase.expectedAnchor);
        const html = renderToStaticMarkup(createElement(QuickEditInspector, { input, result, onChange: () => undefined }));
        expect(html.includes(`id="${anchor}"`)).toBe(true);
        const readiness = filingReadiness(input, result);
        const queue = buildReviewQueue({ input, result, readiness, openFindings: [], audit: [], importWarnings: [] });
        const queued = queue.items.find((item) => item.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN");
        expect(queued?.category).toBe("blocking");
        expect(queued?.anchor).toBe(anchor);
      },
    });
  });

  it("property: W-2 state withholding without a state targets the existing W-2 record anchor", () => {
    runProperty({
      name: "W-2 missing state anchor resolves to W-2 record",
      runs: 36,
      baseSeed: 0x5011_2025,
      generate: (rng) => ({
        mode: rng.pick(NON_JOINT_MODES),
        owner: rng.pick(["primary", "spouse"] as const),
        withheldCents: rng.cents(1, 9_000),
        count: rng.int(1, 3),
      }),
      check: ({ mode, owner, withheldCents, count }) => {
        const input = baseReturn({
          filingStatus: mode.filingStatus,
          ...(mode.qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse: true } : {}),
          w2s: Array.from({ length: count }, (_, index) => ({
            id: `w2-${index}`,
            owner: index === 0 ? owner : ("primary" as const),
            employer: "Acme Corp",
            state: index === 0 ? "" : "NC",
            box1WagesCents: d(10_000),
            box2FedWithheldCents: d(1_000),
            box16StateWagesCents: d(10_000),
            box17StateWithheldCents: index === 0 ? withheldCents : d(100),
          })),
        });
        const result = calculateReturn(input);
        const readiness = filingReadiness(input, result);
        expect(readiness.reasons.map((reason) => reason.code)).toContain("W2_STATE_MISSING");
        const recordAnchor = recordAnchorId("w2s", 0);
        const queue = buildReviewQueue({
          input,
          result,
          readiness,
          openFindings: reviewFindingsForW2s(input.w2s, []),
          audit: [],
          importWarnings: [],
        });
        const readinessItem = queue.items.find((item) => item.category === "blocking" && item.code === "W2_STATE_MISSING");
        expect(readinessItem?.anchor).toBe(recordAnchor);
        const findingItem = queue.items.find((item) => item.id === "finding-w2-0-state");
        expect(findingItem?.anchor).toBe(recordAnchor);
        const html = renderToStaticMarkup(createElement(QuickEditInspector, { input, result, onChange: () => undefined }));
        expect(html).toContain(`id="${recordAnchor}"`);
        expect(html.includes(`id="review-field-w2s-0-state"`)).toBe(false);
      },
    });
  });

  it("exposes an owner selector at the warning anchor for a spouse-tagged slip on a single return", () => {
    const input = baseReturn({ form1099Ints: [{ id: "int-s", payer: "Bank", owner: "spouse", box1InterestCents: d(10_000) }] });
    const result = calculateReturn(input);
    const warning = result.warnings.find((item) => item.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN");
    const anchor = warningAnchor(warning!.code, input, warning!.target);
    expect(anchor).toBe(fieldAnchorId("form1099Ints", 0, "owner"));
    const html = renderToStaticMarkup(createElement(InfoReturnSlipsEditor, { input, result, onChange: () => undefined }));
    expect(html).toContain(`id="${anchor}"`);
    expect(html).toContain("Whose slip");
    expect(html).not.toContain("Both of us");
    const primaryOnly = baseReturn({ form1099Ints: [{ id: "int-p", payer: "Bank", box1InterestCents: d(10_000) }] });
    const primaryHtml = renderToStaticMarkup(
      createElement(InfoReturnSlipsEditor, { input: primaryOnly, result: calculateReturn(primaryOnly), onChange: () => undefined }),
    );
    expect(primaryHtml).not.toContain("Whose slip");
    const readiness = filingReadiness(input, result);
    const queue = buildReviewQueue({ input, result, readiness, openFindings: [], audit: [], importWarnings: [] });
    const item = queue.items.find((entry) => entry.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN");
    expect(item?.anchor).toBe(anchor);
    const noop = () => undefined;
    const rail = renderToStaticMarkup(
      createElement(ReviewQueueRail, {
        items: item ? [item] : [],
        activeIndex: 0,
        onSelect: noop,
        onPrevious: noop,
        onNext: noop,
        onConfirmFinding: noop,
        onConfirmW2Owner: noop,
        onCorrectSpouseOwners: noop,
      }),
    );
    expect(rail).toContain('data-testid="review-queue-correct-spouse-owners"');
    expect(rail).toContain("Correct spouse owners to primary");
  });

  it("property: correcting spouse-tagged owners to primary clears the blocking warning and is idempotent", () => {
    runProperty({
      name: "correct spouse owners clears warning",
      runs: 60,
      baseSeed: 0x5008_2025,
      generate: (rng) => ({ formCase: rng.pick(SPOUSE_FORM_CASES), mode: rng.pick(NON_JOINT_MODES), amountCents: rng.cents(500, 15_000) }),
      check: ({ formCase, mode, amountCents }) => {
        const input = baseReturn({
          filingStatus: mode.filingStatus,
          ...(mode.qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse: true } : {}),
          ...formCase.makeDraft(amountCents),
        });
        expect(filingReadiness(input, calculateReturn(input)).reasons.map((reason) => reason.code)).toContain(
          "SPOUSE_INCOME_ON_NON_JOINT_RETURN",
        );
        const corrected = correctSpouseOwnersToPrimary(input);
        expect(corrected).not.toBe(input);
        const correctedResult = calculateReturn(corrected);
        expect(correctedResult.warnings.some((item) => item.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(false);
        expect(correctedResult.invariants).toEqual([]);
        expect(correctSpouseOwnersToPrimary(corrected)).toBe(corrected);
      },
    });
  });

  it("correcting a standalone spouse Schedule C scalar on an MFS return folds it into primary profit", () => {
    const input = baseReturn({ filingStatus: "mfs", spouseScheduleCNetProfitCents: d(15_000) });
    expect(calculateReturn(input).warnings.some((item) => item.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(true);
    const corrected = correctSpouseOwnersToPrimary(input);
    expect(corrected).not.toBe(input);
    expect(corrected.spouseScheduleCNetProfitCents).toBe(0);
    expect(corrected.scheduleCNetProfitCents).toBe(d(15_000));
    expect(corrected.scheduleCOwner ?? "primary").toBe("primary");
    const correctedResult = calculateReturn(corrected);
    expect(correctedResult.warnings.some((item) => item.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(false);
    expect(correctedResult.federal.scheduleCNetProfitCents).toBe(d(15_000));
    expect(correctedResult.invariants).toEqual([]);
    expect(filingReadiness(corrected, correctedResult).reasons.map((reason) => reason.code)).not.toContain(
      "SPOUSE_INCOME_ON_NON_JOINT_RETURN",
    );
    expect(correctSpouseOwnersToPrimary(corrected)).toBe(corrected);
  });

  it("property: correction folds spouse Schedule C scalar into primary profit without losing or duplicating amounts", () => {
    runProperty({
      name: "spouse schedule c scalar folded to primary",
      runs: 72,
      baseSeed: 0x500a_2025,
      generate: (rng) => ({
        mode: rng.pick(NON_JOINT_MODES),
        scheduleCOwner: rng.pick(["primary", "spouse", "omitted"] as const),
        includePrimaryProfit: rng.bool(0.8),
        primaryProfitCents: rng.bool(0.25) ? 0 : rng.int(-20_000, 40_000) * 100,
        spouseProfitCents: rng.int(500, 15_000) * 100 * (rng.bool(0.3) ? -1 : 1),
        expensesCents: rng.bool(0.4) ? rng.int(0, 5_000) * 100 : 0,
      }),
      check: ({ mode, scheduleCOwner, includePrimaryProfit, primaryProfitCents, spouseProfitCents, expensesCents }) => {
        const effectivePrimaryProfitCents = includePrimaryProfit ? primaryProfitCents : 0;
        const input = baseReturn({
          filingStatus: mode.filingStatus,
          ...(mode.qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse: true } : {}),
          ...(scheduleCOwner === "omitted" ? {} : { scheduleCOwner }),
          ...(includePrimaryProfit ? { scheduleCNetProfitCents: primaryProfitCents } : {}),
          spouseScheduleCNetProfitCents: spouseProfitCents,
          scheduleCExpensesCents: expensesCents,
        });
        expect(calculateReturn(input).warnings.some((item) => item.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(true);
        const corrected = correctSpouseOwnersToPrimary(input);
        expect(corrected).not.toBe(input);
        expect(corrected.spouseScheduleCNetProfitCents).toBe(0);
        expect(corrected.scheduleCNetProfitCents).toBe(effectivePrimaryProfitCents + spouseProfitCents);
        expect(corrected.scheduleCOwner ?? "primary").toBe("primary");
        expect(corrected.scheduleCExpensesCents ?? 0).toBe(expensesCents);
        const correctedResult = calculateReturn(corrected);
        expect(correctedResult.warnings.some((item) => item.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(false);
        expect(correctedResult.federal.scheduleCNetProfitCents).toBe(effectivePrimaryProfitCents + spouseProfitCents - expensesCents);
        expect(correctedResult.invariants).toEqual([]);
        expect(correctSpouseOwnersToPrimary(corrected)).toBe(corrected);
      },
    });
  });

  it("property: correction moves implicit spouse Schedule C ownership on a 1099-MISC to primary", () => {
    runProperty({
      name: "implicit misc spouse owner corrected",
      runs: 30,
      baseSeed: 0x5009_2025,
      generate: (rng) => ({ amountCents: rng.cents(1_000, 8_000), mode: rng.pick(NON_JOINT_MODES) }),
      check: ({ amountCents, mode }) => {
        const input = baseReturn({
          filingStatus: mode.filingStatus,
          ...(mode.qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse: true } : {}),
          scheduleCOwner: "spouse",
          form1099Miscs: [{ id: "misc-s", payer: "Client", box3OtherIncomeCents: amountCents, subjectToSeTax: true }],
        });
        expect(calculateReturn(input).warnings.some((item) => item.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(true);
        const corrected = correctSpouseOwnersToPrimary(input);
        expect(corrected.scheduleCOwner).toBe("primary");
        expect(calculateReturn(corrected).warnings.some((item) => item.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(false);
      },
    });
  });
});
