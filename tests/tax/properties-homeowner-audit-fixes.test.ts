import { describe, expect, it } from "vitest";
import { printedScheduleD } from "../../src/export/federal/capital-form-amounts.js";
import { calculateScheduleDTaxWorksheet } from "../../src/tax/brackets.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function base(wagesCents: number, filingStatus: "single" | "hoh" | "mfj" = "single"): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus,
    roundingMode: "cents",
    state: "none",
    w2s: [
      {
        id: "w2-1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        box3SsWagesCents: Math.min(wagesCents, 17_610_000),
        socialSecurityTaxWithheldCents: 0,
        box5MedicareWagesCents: wagesCents,
        box6MedicareWithheldCents: 0,
        state: "",
        box16StateWagesCents: 0,
        box17StateWithheldCents: 0,
      },
    ],
  };
}

function lot(id: string, term: "short" | "long", proceedsCents: number, costBasisCents: number) {
  return {
    id,
    source: "1099-b" as const,
    broker: "Broker",
    description: id,
    term,
    covered: true,
    proceedsCents,
    costBasisCents,
    washSaleDisallowedCents: 0,
  };
}

describe("property: Schedule D Tax Worksheet stacks unrecaptured section 1250 gain before 0/15/20 gain", () => {
  it("taxes $120k ordinary, $50k section 1250 gain, and $50k regular gain at $41,147 for 2025 single", () => {
    const params = taxParamsFor(2025, "single");
    const tax = calculateScheduleDTaxWorksheet(22_000_000, 10_000_000, 5_000_000, params, "cents");
    expect(tax.incomeTaxCents).toBe(4_114_700);
  });

  it("reduces unrecaptured section 1250 gain by a net short-term capital loss", () => {
    const homeSale = { salePriceCents: 10_000_000, adjustedBasisCents: 0, unrecapturedSection1250GainCents: 5_000_000, isShortTerm: false };
    const withLoss = calculateReturn({ ...base(100_000_000), homeSale, capitalLots: [lot("st", "short", 7_000_000, 10_000_000)] });
    const asPlainGain = calculateReturn({ ...base(100_000_000), capitalLots: [lot("lt", "long", 7_000_000, 0)] });
    expect(withLoss.invariants).toEqual([]);
    expect(withLoss.federal.incomeTaxCents - asPlainGain.federal.incomeTaxCents).toBe(100_000);
  });
});

describe("property: section 121 partial exclusion honors every limiting period", () => {
  const sale = { salePriceCents: 100_000_000, adjustedBasisCents: 0, partialExclusionReason: "job_change" as const };

  it("limits qualifying days by the time since a prior exclusion", () => {
    const result = calculateReturn({
      ...base(5_000_000),
      homeSale: { ...sale, qualifyingDays: 365, priorExclusionWithinTwoYears: true, monthsSincePriorExclusion: 6 },
    });
    expect(result.federal.individualBreaks?.homeSale?.applicableCapCents).toBe(6_250_000);
  });

  it("lets one owning spouse's ownership period count on a joint return", () => {
    const result = calculateReturn({
      ...base(5_000_000, "mfj"),
      homeSale: { ...sale, ownershipMonths: 12, useMonths: 12, spouseOwnershipMonths: 0, spouseUseMonths: 12 },
    });
    expect(result.federal.individualBreaks?.homeSale?.applicableCapCents).toBe(25_000_000);
  });
});

describe("property: Form 8396 credit is limited after nonrefundable dependent credits", () => {
  it("reserves nonrefundable-only CTC excess via Schedule 8812 Worksheet B and limits Form 8396 to remaining tax", () => {
    const input: TaxReturnInputDraft = {
      ...base(4_000_000, "hoh"),
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true }],
      },
    };
    const without = calculateReturn(input);
    const withMcc = calculateReturn({ ...input, form8396: { mortgageInterestPaidCents: 1_250_000, certificateCreditRatePercent: 20 } });
    const taxBeforeCredits = without.federal.incomeTaxCents;
    const nonrefundableOnlyCtcCents = 50_000;
    const expectedForm8396Cents = Math.min(250_000, Math.max(0, taxBeforeCredits - nonrefundableOnlyCtcCents));
    expect(withMcc.federal.childTaxCreditAndOdcCents).toBe(nonrefundableOnlyCtcCents);
    expect(withMcc.federal.additionalChildTaxCreditCents).toBe(170_000);
    expect(withMcc.federal.individualBreaks?.form8396?.creditCents).toBe(expectedForm8396Cents);
    expect(withMcc.federal.individualBreaks?.form8396?.carryforwardOutCents).toBe(250_000 - expectedForm8396Cents);
  });

  it("allows only the tax left after the nonrefundable credit for other dependents", () => {
    const input: TaxReturnInputDraft = {
      ...base(4_000_000, "hoh"),
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ tin: "work_ssn", qualifyingChildUnder17: false, meetsCitizenshipRequirement: true }],
      },
    };
    const without = calculateReturn(input);
    const withMcc = calculateReturn({ ...input, form8396: { mortgageInterestPaidCents: 1_250_000, certificateCreditRatePercent: 20 } });
    const odcCents = without.federal.childTaxCreditAndOdcCents;
    expect(withMcc.federal.childTaxCreditAndOdcCents).toBe(odcCents);
    const taxBeforeCredits = without.federal.incomeTaxCents;
    expect(withMcc.federal.individualBreaks?.form8396?.creditCents).toBe(Math.min(250_000, Math.max(0, taxBeforeCredits - odcCents)));
  });
});

describe("property: home sale gain prints on supporting Form 8949 rows", () => {
  it("makes the Schedule D rows sum to lines 7 and 15", () => {
    const input = TaxReturnInputSchema.parse({
      ...base(5_000_000),
      homeSale: { salePriceCents: 90_000_000, adjustedBasisCents: 10_000_000, ownershipMonths: 30, useMonths: 30 },
      capitalLots: [lot("st", "short", 100_000, 40_000)],
    });
    const result = calculateReturn(input);
    const printed = printedScheduleD(input, result.federal);
    expect(printed.line7Cents).toBe(
      printed.line1b.totals.gainLossCents + printed.line2.totals.gainLossCents + printed.line3.totals.gainLossCents,
    );
    expect(printed.line15Cents).toBe(
      printed.line8b.totals.gainLossCents + printed.line9.totals.gainLossCents + printed.line10.totals.gainLossCents,
    );
    expect(printed.line10.totals.gainLossCents).toBe(55_000_000);
    expect(printed.line10.count).toBe(1);
  });
});
