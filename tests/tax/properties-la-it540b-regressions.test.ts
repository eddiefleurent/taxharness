import { describe, expect, it } from "vitest";
import { LA_IT540B_FIELDS } from "../../src/export/states/pynr-al-la-ok-field-maps.js";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { reconcileStateReadback } from "../../src/export/states/state-reconcile.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function makeLaW2(employer: string, wagesCents: number): NonNullable<TaxReturnInputDraft["w2s"]>[number] {
  return {
    id: "w-la",
    owner: "primary",
    employer,
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    state: "LA",
    box16StateWagesCents: wagesCents,
    box17StateWithheldCents: 0,
  };
}

function make1099R(
  id: string,
  taxableCents: number,
  extra?: Partial<NonNullable<TaxReturnInputDraft["form1099Rs"]>[number]>,
): NonNullable<TaxReturnInputDraft["form1099Rs"]>[number] {
  return {
    id,
    owner: "primary",
    payer: "Retirement Trust",
    box1GrossDistributionCents: taxableCents,
    box2aTaxableAmountCents: taxableCents,
    box4FedWithheldCents: 0,
    box7DistributionCode: "7",
    iraSepSimple: false,
    ...extra,
  };
}

function exportLa(draft: TaxReturnInputDraft) {
  const result = calculateReturn(draft);
  const plan = planStatePdfExports(draft, result).find((p) => p.code === "LA");
  if (!plan?.specs[0]) throw new Error("Missing LA IT-540B export plan");
  const mapped = plan.specs[0].mapFields(draft, plan.stateReturn, result, plan.residency);
  reconcileStateReadback(plan.specs[0], mapped, draft, plan.stateReturn, result, plan.residency);
  return { result, plan, mapped };
}

describe("LA Form IT-540B ratio override and partial 1099-R allocation regressions", () => {
  it("prints explicit 50% ratio with U.S. Treasury interest and no retirement exemption, and LA-base ratio when retirement applies", () => {
    const base = { taxYear: 2025 as const, filingStatus: "single" as const, state: "LA" as const, roundingMode: "cents" as const };
    const treasury = [{ id: "int-t", payer: "US Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: 2_000_000 }];
    const partYear = [{ state: "LA" as const, residency: "part_year" as const, apportionmentRatio: 0.5 }];

    const noRet = exportLa({ ...base, w2s: [makeLaW2("Gulf Co", 8_000_000)], form1099Ints: treasury, partYearStates: partYear });
    expect(noRet.mapped.text[LA_IT540B_FIELDS.federalAgi]).toBe("100000");
    expect(noRet.mapped.text[LA_IT540B_FIELDS.laAgi]).toBe("40000");
    expect(noRet.mapped.text[LA_IT540B_FIELDS.ratioWhole]).toBe("50");
    expect(noRet.mapped.text[LA_IT540B_FIELDS.ratioDecimal]).toBe("00");
    expect(noRet.mapped.text[LA_IT540B_FIELDS.standardDeduction]).toBe("6250");
    expect(noRet.mapped.text[LA_IT540B_FIELDS.taxableIncome]).toBe("33750");

    const withRet = exportLa({
      ...base,
      primaryAge: 68,
      w2s: [makeLaW2("Gulf Co", 6_000_000)],
      form1099Ints: treasury,
      form1099Rs: [make1099R("r-la", 2_000_000, { state: "LA" })],
      partYearStates: partYear,
    });
    expect(withRet.mapped.text[LA_IT540B_FIELDS.federalAgi]).toBe("100000");
    expect(withRet.mapped.text[LA_IT540B_FIELDS.laAgi]).toBe("28000");
    expect(withRet.mapped.text[LA_IT540B_FIELDS.ratioWhole]).toBe("35");
    expect(withRet.mapped.text[LA_IT540B_FIELDS.ratioDecimal]).toBe("00");
    expect(withRet.mapped.text[LA_IT540B_FIELDS.standardDeduction]).toBe("4375");
    expect(withRet.mapped.text[LA_IT540B_FIELDS.taxableIncome]).toBe("23625");
  });

  it("emits LA_PART_YEAR_RETIREMENT_EXEMPTION_REVIEW when a 1099-R has no primary state and leaves part of taxable income unassigned", () => {
    const check = (additionalStates: NonNullable<TaxReturnInputDraft["form1099Rs"]>[number]["additionalStates"]) => {
      const draft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state: "LA",
        roundingMode: "cents",
        primaryAge: 68,
        w2s: [makeLaW2("Pelican Corp", 5_000_000)],
        form1099Rs: [make1099R("r-partial", 2_000_000, { additionalStates })],
        partYearStates: [
          { state: "LA", residency: "part_year", stateSourceIncomeCents: 5_000_000 },
          { state: "TX", residency: "part_year", stateSourceIncomeCents: 2_000_000 },
        ],
      };
      const row = calculateReturn(draft).stateReturns?.find((r) => r.code === "LA");
      if (!row) throw new Error("Missing LA row");
      return {
        line1: row.lines.find((l) => l.line === "1")?.amountCents,
        warns: row.warnings.some((w) => w.code === "LA_PART_YEAR_RETIREMENT_EXEMPTION_REVIEW"),
      };
    };

    expect(check([{ state: "TX", withheldCents: 0, incomeCents: 1_000_000 }])).toEqual({ line1: 5_000_000, warns: true });
    expect(check([{ state: "TX", withheldCents: 0 }])).toEqual({ line1: 5_000_000, warns: true });
    expect(
      check([
        { state: "TX", withheldCents: 0, incomeCents: 1_000_000 },
        { state: "LA", withheldCents: 0, incomeCents: 500_000 },
      ]),
    ).toEqual({ line1: 4_500_000, warns: true });
    expect(check([{ state: "TX", withheldCents: 0, incomeCents: 2_000_000 }])).toEqual({ line1: 5_000_000, warns: false });
    expect(
      check([
        { state: "TX", withheldCents: 0, incomeCents: 1_000_000 },
        { state: "LA", withheldCents: 0, incomeCents: 1_000_000 },
      ]),
    ).toEqual({ line1: 4_000_000, warns: false });
  });
});
