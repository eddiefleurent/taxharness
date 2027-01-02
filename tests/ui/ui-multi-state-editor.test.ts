import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { MultiStateEditor } from "../../src/ui/review/MultiStateEditor.js";
import {
  addResidencyEntry,
  changeResidencyKind,
  changeResidencyState,
  homeStateMissing,
  multiStateSummaryRows,
  otherStateCreditValue,
  removeResidencyEntry,
  residencyEntries,
  setOtherStateCredit,
  setResidencyDate,
  setResidencyMoney,
  setResidencyRatio,
  unusedStateCodes,
  validateResidencies,
} from "../../src/ui/review/multi-state-edits.js";
import { QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import {
  JSON_BACKED_REVIEW_ANCHORS,
  WA_CAPITAL_GAINS_CONFIRMED_ANCHOR,
  WA_MFS_STANDARD_DEDUCTION_ANCHOR,
} from "../../src/ui/shared/review-anchor-registry.js";
import { warningAnchor } from "../../src/ui/shared/review-targets.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (value: number): number => value * 100;

const BASE: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  roundingMode: "wholeDollar",
  federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [
    {
      id: "w1",
      owner: "primary",
      employer: "Acme",
      state: "NC",
      box1WagesCents: dollars(90_000),
      box2FedWithheldCents: dollars(10_000),
      box16StateWagesCents: dollars(90_000),
      box17StateWithheldCents: dollars(3_000),
    },
  ],
};

function withVirginia(): TaxReturnInputDraft {
  const added = addResidencyEntry(BASE, "VA", "nonresident");
  return setResidencyMoney(added, 1, "stateSourceIncomeCents", dollars(20_000));
}

function ostcCents(input: TaxReturnInputDraft, code: string): number {
  const row = multiStateSummaryRows(calculateReturn(input)).find((candidate) => candidate.code === code);
  if (!row) throw new Error(`no ${code} state return`);
  return row.otherStateCreditCents;
}

describe("multi-state residency edits", () => {
  it("seeds the home state as a full-year entry when the first other state is added", () => {
    const next = addResidencyEntry(BASE, "VA", "nonresident");
    expect(residencyEntries(next)).toEqual([
      { state: "NC", residency: "full_year" },
      { state: "VA", residency: "nonresident" },
    ]);
    expect(TaxReturnInputSchema.safeParse(next).success).toBe(true);
    expect(addResidencyEntry(next, "VA", "part_year")).toBe(next);
    expect(unusedStateCodes(next)).not.toContain("VA");
    expect(homeStateMissing(next)).toBeNull();
    expect(homeStateMissing(removeResidencyEntry(next, 0))).toBe("NC");
  });

  it("drops the residency list and other-state credit rows that point at a removed state", () => {
    const credited = setOtherStateCredit(withVirginia(), 0, "VA", "doubleTaxedIncomeCents", dollars(20_000));
    expect(residencyEntries(credited)[0]?.otherStateCredits).toEqual([{ otherState: "VA", doubleTaxedIncomeCents: dollars(20_000) }]);
    const withoutVa = removeResidencyEntry(credited, 1);
    expect(residencyEntries(withoutVa)).toEqual([{ state: "NC", residency: "full_year" }]);
    const empty = removeResidencyEntry(withoutVa, 0);
    expect("partYearStates" in empty).toBe(false);
  });

  it("renames credit references and clears part-year fields when residency changes", () => {
    const partYear = changeResidencyKind(withVirginia(), 1, "part_year");
    const dated = setResidencyDate(setResidencyDate(partYear, 1, "startDate", "2025-07-01"), 1, "endDate", "2025-12-31");
    const shared = setResidencyRatio(dated, 1, 0.5);
    const credited = setOtherStateCredit(shared, 0, "VA", "actualOtherStateTaxPaidCents", dollars(500));
    const renamed = changeResidencyState(credited, 1, "SC");
    expect(residencyEntries(renamed)[0]?.otherStateCredits?.[0]?.otherState).toBe("SC");
    expect(changeResidencyState(renamed, 1, "NC")).toBe(renamed);
    const fullYear = changeResidencyKind(renamed, 1, "full_year");
    expect(residencyEntries(fullYear)[1]).toEqual({ state: "SC", residency: "full_year", stateSourceIncomeCents: dollars(20_000) });
    expect(TaxReturnInputSchema.safeParse(fullYear).success).toBe(true);
  });

  it("migrates and clears single-other-state legacy credit fields on edit and clear", () => {
    const legacy = withVirginia();
    const estimatedNcCredit = ostcCents(legacy, "NC");
    const entries = residencyEntries(legacy);
    const nc = entries[0];
    const va = entries[1];
    if (!nc || !va) throw new Error("expected two entries");

    const withSingleLegacy = { ...legacy, partYearStates: [{ ...nc, doubleTaxedIncomeCents: dollars(1_000) }, va] };
    expect(otherStateCreditValue(withSingleLegacy, 0, "VA", "doubleTaxedIncomeCents")).toBe(dollars(1_000));
    expect(ostcCents(withSingleLegacy, "NC")).not.toBe(estimatedNcCredit);

    const directCleared = setOtherStateCredit(withSingleLegacy, 0, "VA", "doubleTaxedIncomeCents", undefined);
    expect(residencyEntries(directCleared)[0]?.doubleTaxedIncomeCents).toBeUndefined();
    expect(residencyEntries(directCleared)[0]?.actualOtherStateTaxPaidCents).toBeUndefined();
    expect(residencyEntries(directCleared)[0]?.otherStateCredits).toBeUndefined();
    expect(otherStateCreditValue(directCleared, 0, "VA", "doubleTaxedIncomeCents")).toBeUndefined();
    expect(ostcCents(directCleared, "NC")).toBe(estimatedNcCredit);

    const listed = setOtherStateCredit(withSingleLegacy, 0, "VA", "doubleTaxedIncomeCents", dollars(2_000));
    expect(residencyEntries(listed)[0]?.doubleTaxedIncomeCents).toBeUndefined();
    expect(otherStateCreditValue(listed, 0, "VA", "doubleTaxedIncomeCents")).toBe(dollars(2_000));
    const cleared = setOtherStateCredit(listed, 0, "VA", "doubleTaxedIncomeCents", undefined);
    expect(residencyEntries(cleared)[0]?.doubleTaxedIncomeCents).toBeUndefined();
    expect(residencyEntries(cleared)[0]?.actualOtherStateTaxPaidCents).toBeUndefined();
    expect(residencyEntries(cleared)[0]?.otherStateCredits).toBeUndefined();
    expect(otherStateCreditValue(cleared, 0, "VA", "doubleTaxedIncomeCents")).toBeUndefined();
    expect(ostcCents(cleared, "NC")).toBe(estimatedNcCredit);

    const withBothLegacy = {
      ...legacy,
      partYearStates: [{ ...nc, doubleTaxedIncomeCents: dollars(1_000), actualOtherStateTaxPaidCents: dollars(50) }, va],
    };
    const clearedIncomeOnly = setOtherStateCredit(withBothLegacy, 0, "VA", "doubleTaxedIncomeCents", undefined);
    expect(residencyEntries(clearedIncomeOnly)[0]?.doubleTaxedIncomeCents).toBeUndefined();
    expect(residencyEntries(clearedIncomeOnly)[0]?.actualOtherStateTaxPaidCents).toBeUndefined();
    expect(residencyEntries(clearedIncomeOnly)[0]?.otherStateCredits).toEqual([
      { otherState: "VA", actualOtherStateTaxPaidCents: dollars(50) },
    ]);
    expect(otherStateCreditValue(clearedIncomeOnly, 0, "VA", "doubleTaxedIncomeCents")).toBeUndefined();
    expect(otherStateCreditValue(clearedIncomeOnly, 0, "VA", "actualOtherStateTaxPaidCents")).toBe(dollars(50));

    const clearedBoth = setOtherStateCredit(clearedIncomeOnly, 0, "VA", "actualOtherStateTaxPaidCents", undefined);
    expect(residencyEntries(clearedBoth)[0]?.otherStateCredits).toBeUndefined();
    expect(otherStateCreditValue(clearedBoth, 0, "VA", "actualOtherStateTaxPaidCents")).toBeUndefined();
    expect(ostcCents(clearedBoth, "NC")).toBe(estimatedNcCredit);

    const withPtetAndLegacy = {
      ...legacy,
      partYearStates: [
        {
          ...nc,
          doubleTaxedIncomeCents: dollars(1_000),
          otherStateCredits: [{ otherState: "VA" as const, entityLevelPtetPaidCents: dollars(300) }],
        },
        va,
      ],
    };
    const clearedWithPtet = setOtherStateCredit(withPtetAndLegacy, 0, "VA", "doubleTaxedIncomeCents", undefined);
    expect(residencyEntries(clearedWithPtet)[0]?.doubleTaxedIncomeCents).toBeUndefined();
    expect(residencyEntries(clearedWithPtet)[0]?.otherStateCredits).toEqual([{ otherState: "VA", entityLevelPtetPaidCents: dollars(300) }]);

    const threeStates = addResidencyEntry(withBothLegacy, "SC", "nonresident");
    const editedThreeStates = setOtherStateCredit(threeStates, 0, "VA", "doubleTaxedIncomeCents", undefined);
    expect(residencyEntries(editedThreeStates)[0]?.doubleTaxedIncomeCents).toBe(dollars(1_000));
    expect(residencyEntries(editedThreeStates)[0]?.actualOtherStateTaxPaidCents).toBe(dollars(50));
  });
});

describe("multi-state validation feedback", () => {
  it("flags duplicate states, impossible or out-of-year dates, negative amounts and bad income shares", () => {
    const draft: TaxReturnInputDraft = {
      ...BASE,
      partYearStates: [
        { state: "NC", residency: "full_year", apportionmentRatio: 0.5 },
        { state: "VA", residency: "part_year", startDate: "2025-02-30", endDate: "2024-12-31", apportionmentRatio: 1.5 },
        { state: "VA", residency: "nonresident", stateSourceIncomeCents: -100 },
        { state: "SC", residency: "part_year", startDate: "2025-09-01", endDate: "2025-03-01" },
      ],
    };
    const messages = validateResidencies(draft).map((issue) => `${issue.index}:${issue.field}`);
    expect(messages).toEqual([
      "0:apportionmentRatio",
      "1:startDate",
      "1:endDate",
      "1:apportionmentRatio",
      "2:state",
      "2:stateSourceIncomeCents",
      "3:endDate",
    ]);
    expect(validateResidencies(withVirginia())).toEqual([]);
    for (const state of ["CO", "NC", "NJ", "NY"] as const) {
      expect(validateResidencies({ ...BASE, partYearStates: [{ state, residency: "nonresident", apportionmentRatio: 1.2 }] })).toEqual([]);
    }
  });
});

describe("multi-state live recalculation", () => {
  it("recalculates the resident other-state credit within the tax both states charge", () => {
    const base = withVirginia();
    const credited = setOtherStateCredit(base, 0, "VA", "doubleTaxedIncomeCents", dollars(20_000));
    const result = calculateReturn(credited);
    const rows = multiStateSummaryRows(result);
    const nc = rows.find((row) => row.code === "NC");
    const va = rows.find((row) => row.code === "VA");
    if (!nc || !va) throw new Error("expected NC and VA state returns");
    expect(nc.otherStateCreditCents).toBeGreaterThan(0);
    expect(nc.otherStateCreditCents).toBeLessThanOrEqual(Math.min(nc.taxBeforeCreditsCents, va.taxBeforeCreditsCents));
    expect(nc.netTaxCents).toBe(nc.taxBeforeCreditsCents - nc.otherStateCreditCents);
    const smaller = setOtherStateCredit(base, 0, "VA", "doubleTaxedIncomeCents", dollars(5_000));
    expect(ostcCents(smaller, "NC")).toBeLessThan(nc.otherStateCreditCents);
  });

  it("Property: editor operations with in-range values always produce a schema-valid return with clean validation", () => {
    const codes = ["VA", "SC", "GA", "NY", "CA", "TX"] as const;
    runProperty({
      name: "multi-state editor operations",
      runs: 40,
      baseSeed: 0x5747_0001,
      generate: (rng) =>
        Array.from({ length: rng.int(1, 8) }, () => ({ op: rng.int(0, 5), code: rng.pick(codes), cents: rng.int(0, 5_000_000) })),
      check: (ops) => {
        let input = BASE;
        for (const { op, code, cents } of ops) {
          const entries = residencyEntries(input);
          const last = entries.length - 1;
          if (op === 0 || last < 0) input = addResidencyEntry(input, code, "nonresident");
          else if (op === 1) input = removeResidencyEntry(input, last);
          else if (op === 2) input = changeResidencyKind(input, last, cents % 2 === 0 ? "part_year" : "full_year");
          else if (op === 3) input = setResidencyMoney(input, last, "stateSourceIncomeCents", cents);
          else if (op === 4) input = setOtherStateCredit(input, 0, entries[last]?.state ?? code, "doubleTaxedIncomeCents", cents);
          else input = changeResidencyState(input, last, code);
        }
        expect(TaxReturnInputSchema.safeParse(input).success).toBe(true);
        expect(validateResidencies(input)).toEqual([]);
      },
    });
  });
});

describe("multi-state editor rendering and routing", () => {
  it("renders an accessible editor with a live summary and stops routing to the JSON fallback", () => {
    const input = setOtherStateCredit(withVirginia(), 0, "VA", "doubleTaxedIncomeCents", dollars(20_000));
    const result = calculateReturn(input);
    const html = renderToStaticMarkup(createElement(MultiStateEditor, { input, result, onChange: () => undefined }));
    expect(html).toContain('id="review-section-multistate"');
    expect(html).toContain("Income taxed by both NC and VA");
    expect(html).toContain("Tax paid to VA");
    expect(html).toContain("Income sourced to VA");
    expect(html).toContain("<caption>Live state results</caption>");
    expect(html).toContain(`data-cents="${ostcCents(input, "NC")}"`);
    expect(JSON_BACKED_REVIEW_ANCHORS).not.toContain("review-section-multistate");
    expect(warningAnchor("STATE_APPORTIONMENT_ESTIMATE", input)).toBe("review-section-multistate");
    const inspector = renderToStaticMarkup(createElement(QuickEditInspector, { input, result, onChange: () => undefined }));
    expect(inspector.split('id="review-section-multistate"').length - 1).toBe(1);
    expect(inspector).not.toContain(`id="${WA_MFS_STANDARD_DEDUCTION_ANCHOR}"`);
    expect(inspector).not.toContain(`id="${WA_CAPITAL_GAINS_CONFIRMED_ANCHOR}"`);
  });

  it("renders dedicated WA MFS standard deduction and confirmation controls for WA returns and routes warnings to distinct anchors", () => {
    const waMfs: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfs",
      state: "WA",
      w2s: [],
      capitalLots: [
        {
          id: "l1",
          source: "1099-b",
          broker: "Broker",
          description: "Stock",
          term: "long",
          proceedsCents: dollars(400_000),
          costBasisCents: 0,
        },
      ],
    };
    const waMfsHtml = renderToStaticMarkup(
      createElement(MultiStateEditor, { input: waMfs, result: calculateReturn(waMfs), onChange: () => undefined }),
    );
    expect(waMfsHtml).toContain(`id="${WA_MFS_STANDARD_DEDUCTION_ANCHOR}"`);
    expect(waMfsHtml).toContain(`id="${WA_CAPITAL_GAINS_CONFIRMED_ANCHOR}"`);
    expect(warningAnchor("WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED", waMfs)).toBe(WA_MFS_STANDARD_DEDUCTION_ANCHOR);
    expect(warningAnchor("WA_CAPITAL_GAINS_EXCISE_TAX", waMfs)).toBe(WA_CAPITAL_GAINS_CONFIRMED_ANCHOR);

    const waPartYearMfs: TaxReturnInputDraft = {
      ...BASE,
      filingStatus: "mfs",
      partYearStates: [
        { state: "NC", residency: "part_year", stateSourceIncomeCents: dollars(45_000) },
        { state: "WA", residency: "part_year", stateSourceIncomeCents: dollars(45_000) },
      ],
    };
    const waPartYearHtml = renderToStaticMarkup(
      createElement(MultiStateEditor, { input: waPartYearMfs, result: calculateReturn(waPartYearMfs), onChange: () => undefined }),
    );
    expect(waPartYearHtml).toContain(`id="${WA_MFS_STANDARD_DEDUCTION_ANCHOR}"`);
    expect(waPartYearHtml).toContain(`id="${WA_CAPITAL_GAINS_CONFIRMED_ANCHOR}"`);

    const waSingleHtml = renderToStaticMarkup(
      createElement(MultiStateEditor, {
        input: { ...waMfs, filingStatus: "single" },
        result: calculateReturn({ ...waMfs, filingStatus: "single" }),
        onChange: () => undefined,
      }),
    );
    expect(waSingleHtml).not.toContain(`id="${WA_MFS_STANDARD_DEDUCTION_ANCHOR}"`);
    expect(waSingleHtml).toContain(`id="${WA_CAPITAL_GAINS_CONFIRMED_ANCHOR}"`);

    const waQssHtml = renderToStaticMarkup(
      createElement(MultiStateEditor, {
        input: { ...waMfs, filingStatus: "mfj", qualifyingSurvivingSpouse: true },
        result: calculateReturn({ ...waMfs, filingStatus: "mfj", qualifyingSurvivingSpouse: true }),
        onChange: () => undefined,
      }),
    );
    expect(waQssHtml).not.toContain(`id="${WA_MFS_STANDARD_DEDUCTION_ANCHOR}"`);
    expect(waQssHtml).toContain(`id="${WA_CAPITAL_GAINS_CONFIRMED_ANCHOR}"`);
  });
});
