import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { DeductionsEditor } from "../../src/ui/review/DeductionsEditor.js";
import {
  deductionComparison,
  setDeductionChoice,
  setDependentCareMoney,
  setDependentCarePersons,
  setMortgageGrandfathered,
  setObbbFlag,
  setObbbMoney,
  setScheduleAMoney,
  validateDeductions,
} from "../../src/ui/review/deduction-edits.js";
import { QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import { JSON_BACKED_REVIEW_ANCHORS, MFS_SPOUSE_ITEMIZING_ANCHOR, SCHEDULE_A_ANCHOR } from "../../src/ui/shared/review-anchor-registry.js";
import { warningAnchor } from "../../src/ui/shared/review-targets.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (value: number): number => value * 100;
const SINGLE_2025_STANDARD_CENTS = dollars(15_750);

const BASE: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: dollars(90_000), box2FedWithheldCents: dollars(10_000) }],
};

function compare(input: TaxReturnInputDraft) {
  const comparison = deductionComparison(input, calculateReturn(input));
  if (!comparison) throw new Error("expected a deduction comparison");
  return comparison;
}

describe("Schedule A and Schedule 1-A edits", () => {
  it("adds and clears Schedule A and Schedule 1-A fields without leaving empty objects behind", () => {
    const edited = setMortgageGrandfathered(setScheduleAMoney(BASE, "mortgageInterestCents", dollars(12_000)), true);
    expect(edited.scheduleA).toEqual({ mortgageInterestCents: dollars(12_000), mortgagePreDec2017Grandfathered: true });
    const cleared = setMortgageGrandfathered(setScheduleAMoney(edited, "mortgageInterestCents", undefined), false);
    expect("scheduleA" in cleared).toBe(false);
    const obbb = setObbbFlag(setObbbMoney(BASE, "qualifiedTipsCents", dollars(4_000)), "primaryAge65OrOlder", true);
    expect(obbb.obbbDeductions).toEqual({ qualifiedTipsCents: dollars(4_000), primaryAge65OrOlder: true });
    expect("obbbDeductions" in setObbbFlag(setObbbMoney(obbb, "qualifiedTipsCents", undefined), "primaryAge65OrOlder", false)).toBe(false);
    const care = setDependentCarePersons(setDependentCareMoney(BASE, "dependentCareExpensesCents", dollars(3_000)), 1);
    expect(care.dependentCareExpensesCents).toBe(dollars(3_000));
    expect(care.dependentCareQualifyingPersons).toBe(1);
    expect(TaxReturnInputSchema.safeParse(edited).success).toBe(true);
    expect(TaxReturnInputSchema.safeParse(obbb).success).toBe(true);
  });

  it("flags negative amounts, an impossible mortgage balance split and an unanswered MFS spouse question", () => {
    const draft: TaxReturnInputDraft = {
      ...BASE,
      filingStatus: "mfs",
      scheduleA: {
        medicalExpensesCents: -1,
        mortgageAverageBalanceCents: dollars(400_000),
        mortgagePreDec2017AverageBalanceCents: dollars(300_000),
        mortgagePostDec2017AverageBalanceCents: dollars(200_000),
      },
      obbbDeductions: { qualifiedOvertimeCents: -5 },
    };
    expect(validateDeductions(draft).map((issue) => issue.field)).toEqual([
      "medicalExpensesCents",
      "qualifiedOvertimeCents",
      "mortgagePostDec2017AverageBalanceCents",
      "spouseItemizes",
    ]);
    expect(validateDeductions(setDeductionChoice(BASE, "spouseItemizes", false))).toEqual([]);
  });
});

describe("live standard-versus-itemized comparison", () => {
  it("flips from the standard deduction to Schedule A once itemized deductions exceed it", () => {
    const standard = compare(BASE);
    expect(standard.used).toBe("standard");
    expect(standard.standardCents).toBe(SINGLE_2025_STANDARD_CENTS);
    expect(standard.itemizedCents).toBe(0);
    const itemizing = setScheduleAMoney(
      setScheduleAMoney(BASE, "mortgageInterestCents", dollars(14_000)),
      "stateAndLocalTaxesCents",
      dollars(6_000),
    );
    const itemized = compare(itemizing);
    expect(itemized.used).toBe("itemized");
    expect(itemized.itemizedCents).toBe(dollars(20_000));
    expect(itemized.deductionCents).toBe(dollars(20_000));
    expect(itemized.standardCents).toBe(SINGLE_2025_STANDARD_CENTS);
    const elected = compare(setDeductionChoice(setScheduleAMoney(BASE, "charitableCashCents", dollars(2_000)), "electItemized", true));
    expect(elected.used).toBe("itemized");
    expect(elected.deductionCents).toBe(dollars(2_000));
  });

  it("forces itemizing when an MFS spouse itemizes", () => {
    const mfs: TaxReturnInputDraft = { ...BASE, filingStatus: "mfs" };
    expect(compare(setDeductionChoice(mfs, "spouseItemizes", false)).used).toBe("standard");
    const forced = compare(setDeductionChoice(setScheduleAMoney(mfs, "charitableCashCents", dollars(1_000)), "spouseItemizes", true));
    expect(forced.used).toBe("itemized");
    expect(forced.deductionCents).toBe(dollars(1_000));
  });

  it("recalculates Schedule 1-A tips, overtime and the phased senior deduction", () => {
    const withBreaks = setObbbFlag(
      setObbbMoney(setObbbMoney(BASE, "qualifiedTipsCents", dollars(5_000)), "qualifiedOvertimeCents", dollars(3_000)),
      "primaryAge65OrOlder",
      true,
    );
    const lines = compare(withBreaks);
    const cents = (key: string) => lines.schedule1a.find((line) => line.key === key)?.cents;
    expect(cents("tips")).toBe(dollars(5_000));
    expect(cents("overtime")).toBe(dollars(3_000));
    const agi = dollars(90_000);
    expect(cents("senior")).toBe(dollars(6_000) - ((agi - dollars(75_000)) * 6) / 100);
    expect(lines.schedule1aTotalCents).toBe(lines.schedule1a.reduce((sum, line) => sum + line.cents, 0));
    expect(compare({ ...withBreaks, primaryAge: 40 }).schedule1a.find((line) => line.key === "senior")?.cents).toBe(0);
    const itemizingSenior = compare(setScheduleAMoney(withBreaks, "mortgageInterestCents", dollars(30_000)));
    expect(itemizingSenior.used).toBe("itemized");
    expect(itemizingSenior.standardCents).toBe(compare(withBreaks).standardCents);
    expect(itemizingSenior.standardCents).toBeGreaterThan(SINGLE_2025_STANDARD_CENTS);
  });

  it("Property: the comparison always reports the larger deduction as the one in use", () => {
    runProperty({
      name: "standard versus itemized flip",
      runs: 30,
      baseSeed: 0x5c4e_da01,
      generate: (rng) => ({
        mortgage: rng.int(0, dollars(25_000)),
        salt: rng.int(0, dollars(12_000)),
        charity: rng.int(0, dollars(8_000)),
      }),
      check: ({ mortgage, salt, charity }) => {
        const input = setScheduleAMoney(
          setScheduleAMoney(setScheduleAMoney(BASE, "mortgageInterestCents", mortgage), "stateAndLocalTaxesCents", salt),
          "charitableCashCents",
          charity,
        );
        const comparison = compare(input);
        expect(comparison.standardCents).toBe(SINGLE_2025_STANDARD_CENTS);
        expect(comparison.used).toBe(comparison.itemizedCents > comparison.standardCents ? "itemized" : "standard");
        expect(comparison.deductionCents).toBe(Math.max(comparison.itemizedCents, comparison.standardCents));
      },
    });
  });
});

describe("deductions editor rendering and routing", () => {
  it("renders the Schedule A, MFS and Schedule 1-A controls and stops routing to the JSON fallback", () => {
    const input: TaxReturnInputDraft = setObbbMoney({ ...BASE, filingStatus: "mfs" }, "qualifiedTipsCents", dollars(1_000));
    const result = calculateReturn(input);
    const html = renderToStaticMarkup(createElement(DeductionsEditor, { input, result, onChange: () => undefined }));
    expect(html).toContain('id="review-section-obbb"');
    expect(html).toContain(`id="${SCHEDULE_A_ANCHOR}"`);
    expect(html).toContain(`id="${MFS_SPOUSE_ITEMIZING_ANCHOR}"`);
    expect(html).toContain("Qualified tips");
    expect(html).toContain('data-testid="deduction-comparison" data-used="standard"');
    expect(html).toContain("Itemized deductions would need $15,750.00 more to beat it.");
    const elected = setDeductionChoice(setScheduleAMoney(BASE, "charitableCashCents", dollars(2_000)), "electItemized", true);
    const electedHtml = renderToStaticMarkup(
      createElement(DeductionsEditor, { input: elected, result: calculateReturn(elected), onChange: () => undefined }),
    );
    expect(electedHtml).toContain("Itemizing by choice: Schedule A deducts $2,000.00, $13,750.00 less than the standard deduction.");
    expect(html).not.toContain("My spouse was 65 or older");
    const aged = renderToStaticMarkup(createElement(DeductionsEditor, { input: { ...BASE, primaryAge: 70 }, onChange: () => undefined }));
    expect(aged).toContain("The return lists age 70");
    for (const anchor of ["review-section-obbb", SCHEDULE_A_ANCHOR, MFS_SPOUSE_ITEMIZING_ANCHOR]) {
      expect(JSON_BACKED_REVIEW_ANCHORS).not.toContain(anchor);
    }
    expect(warningAnchor("MFS_SPOUSE_ITEMIZING_CHECK", input)).toBe(MFS_SPOUSE_ITEMIZING_ANCHOR);
    const singleHtml = renderToStaticMarkup(
      createElement(DeductionsEditor, { input: BASE, result: calculateReturn(BASE), onChange: () => undefined }),
    );
    expect(singleHtml).not.toContain(MFS_SPOUSE_ITEMIZING_ANCHOR);
    const earlier = renderToStaticMarkup(createElement(DeductionsEditor, { input: { ...BASE, taxYear: 2024 }, onChange: () => undefined }));
    expect(earlier).toContain("start in 2025");
    expect(earlier).not.toContain("Qualified tips");
    const inspector = renderToStaticMarkup(createElement(QuickEditInspector, { input, result, onChange: () => undefined }));
    expect(inspector.split('id="review-section-obbb"').length - 1).toBe(1);
    expect(inspector.split(`id="${SCHEDULE_A_ANCHOR}"`).length - 1).toBe(1);
  });
});
