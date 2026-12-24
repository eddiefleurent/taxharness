import * as fc from "fast-check";
import { expect, it } from "vitest";
import { FORM_1040X_FIELDS, FORM_1040X_LINE30_CHECKBOXES, mapForm1040XFields, reconcileForm1040XFields } from "../../src/export/index.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, calculateAmendment } from "../../src/tax/index.js";

type GeneratedDependent = {
  tin: "work_ssn" | "other_timely_tin" | "none";
  meetsCitizenshipRequirement: boolean;
  qualifyingChildUnder17: boolean;
  isDisabled: boolean | undefined;
  monthsInUs: number | undefined;
  qualifyingForEic: boolean | undefined;
  studentUnder24: boolean | undefined;
  disabled: boolean | undefined;
};

function parsedDependent(d: GeneratedDependent) {
  const eicDetails = {
    ...(d.monthsInUs !== undefined ? { monthsInUs: d.monthsInUs } : {}),
    ...(d.qualifyingForEic !== undefined ? { qualifyingForEic: d.qualifyingForEic } : {}),
    ...(d.studentUnder24 !== undefined ? { studentUnder24: d.studentUnder24 } : {}),
    ...(d.disabled !== undefined ? { disabled: d.disabled } : {}),
  };
  return {
    tin: d.tin,
    meetsCitizenshipRequirement: d.meetsCitizenshipRequirement,
    qualifyingChildUnder17: d.qualifyingChildUnder17,
    ...(d.isDisabled !== undefined ? { isDisabled: d.isDisabled } : {}),
    ...(Object.keys(eicDetails).length > 0 ? { eicDetails } : {}),
  };
}

function dependentOracle(d: GeneratedDependent) {
  const livedIn = d.monthsInUs !== undefined && d.monthsInUs > 6;
  const creditClass =
    d.tin === "none" || !d.meetsCitizenshipRequirement ? "none" : d.tin !== "work_ssn" ? "odc" : d.qualifyingChildUnder17 ? "ctc" : "odc";
  return {
    livedWithYouMoreThanHalfYear: d.qualifyingChildUnder17 || d.qualifyingForEic === true || livedIn,
    livedInUsMoreThanHalfYear: livedIn,
    fullTimeStudent: d.studentUnder24 === true,
    permanentlyDisabled: d.isDisabled === true || d.disabled === true,
    childTaxCredit: creditClass === "ctc",
    creditForOtherDependents: creditClass === "odc",
  };
}

const dependentArb = fc.record({
  tin: fc.constantFrom("work_ssn" as const, "other_timely_tin" as const, "none" as const),
  meetsCitizenshipRequirement: fc.boolean(),
  qualifyingChildUnder17: fc.boolean(),
  isDisabled: fc.option(fc.boolean(), { nil: undefined }),
  monthsInUs: fc.option(fc.integer({ min: 0, max: 12 }), { nil: undefined }),
  qualifyingForEic: fc.option(fc.boolean(), { nil: undefined }),
  studentUnder24: fc.option(fc.boolean(), { nil: undefined }),
  disabled: fc.option(fc.boolean(), { nil: undefined }),
});

it("maps and reconciles generated Schedule J Line 6 tax methods", () => {
  const wageArb = fc.oneof(fc.integer({ min: 0, max: 1_575_000 }), fc.integer({ min: 2_575_000, max: 30_000_000 }));
  const electedArb = fc.oneof(fc.constant(0), fc.integer({ min: 100, max: 30_000_000 }));
  const zeroBaseYears = {
    baseYear1TaxableIncomeCents: -100_000_000,
    baseYear1TaxCents: 0,
    baseYear2TaxableIncomeCents: -100_000_000,
    baseYear2TaxCents: 0,
    baseYear3TaxableIncomeCents: -100_000_000,
    baseYear3TaxCents: 0,
  };
  const expensiveBaseYears = {
    baseYear1TaxableIncomeCents: 1_000_000_000,
    baseYear1TaxCents: 0,
    baseYear2TaxableIncomeCents: 1_000_000_000,
    baseYear2TaxCents: 0,
    baseYear3TaxableIncomeCents: 1_000_000_000,
    baseYear3TaxCents: 0,
  };
  fc.assert(
    fc.property(wageArb, electedArb, (wages, elected) => {
      const original = AuditInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "none",
        w2s: [{ id: "w", owner: "primary", employer: "Co", box1WagesCents: wages, box2FedWithheldCents: 0 }],
      });
      const args = { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "other", confirmed: true };
      const taxableCents = Math.max(0, wages - 1_575_000);
      const applies = taxableCents > 0 && elected > 0;
      for (const baseYears of [zeroBaseYears, expensiveBaseYears]) {
        const corrected = AuditInputSchema.parse({ ...original, scheduleJ: { electedFarmIncomeCents: elected, ...baseYears } });
        const report = calculateAmendment(corrected, args, calculateReturn);
        const mapped = mapForm1040XFields(report);
        if (applies && baseYears === zeroBaseYears) {
          expect(report.taxMethod).toContain("Schedule J");
          expect(mapped.text[FORM_1040X_FIELDS.line6TaxMethod]).toContain("Schedule J");
        } else {
          expect(report.taxMethod).not.toContain("Schedule J");
          expect(mapped.text[FORM_1040X_FIELDS.line6TaxMethod] ?? "").not.toContain("Schedule J");
        }
        expect(() => reconcileForm1040XFields(report, mapped)).not.toThrow();
      }
    }),
    { numRuns: 20 },
  );
});

it("maps and reconciles generated IRC 1341 and adoption credit disclosures on Line 15 Other", () => {
  const wageArb = fc.integer({ min: 0, max: 1_500_000 });
  const ircArb = fc.record({
    repaid: fc.oneof(fc.constantFrom(0, 300_000, 300_001), fc.integer({ min: 0, max: 2_000_000 })),
    prior: fc.oneof(fc.constantFrom(0, 1), fc.integer({ min: 0, max: 2_000_000 })),
  });
  const adoptionArb = fc.oneof(fc.constantFrom(0, 1, 250_000), fc.integer({ min: 0, max: 1_000_000 }));
  const makeReturn = (wages: number, irc: { repaid: number; prior: number } | undefined, adoption: number | undefined) =>
    AuditInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w", owner: "primary", employer: "Co", box1WagesCents: wages, box2FedWithheldCents: 0 }],
      ...(irc ? { irc1341Repayment: { repaidAmountCents: irc.repaid, priorYearTaxReductionCents: irc.prior } } : {}),
      ...(adoption !== undefined
        ? {
            adoptionCredit: {
              children: [{ id: "adopt", qualifiedExpensesCents: adoption, priorYearExpensesCents: 0, specialNeedsFinalized: false }],
            },
          }
        : {}),
    });
  const ircCredit = (irc: { repaid: number; prior: number } | undefined) => irc !== undefined && irc.repaid > 300_000 && irc.prior > 0;
  const adoptionCredit = (cents: number | undefined) => cents !== undefined && cents > 0;
  fc.assert(
    fc.property(
      wageArb,
      fc.option(ircArb, { nil: undefined }),
      fc.option(adoptionArb, { nil: undefined }),
      fc.option(ircArb, { nil: undefined }),
      fc.option(adoptionArb, { nil: undefined }),
      (wages, originalIrc, originalAdoption, correctedIrc, correctedAdoption) => {
        const original = makeReturn(wages, originalIrc, originalAdoption);
        const corrected = makeReturn(wages, correctedIrc, correctedAdoption);
        const report = calculateAmendment(
          corrected,
          { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "credits", confirmed: true },
          calculateReturn,
        );
        const sources = [
          adoptionCredit(originalAdoption) || adoptionCredit(correctedAdoption) ? "Form 8839" : "",
          ircCredit(originalIrc) || ircCredit(correctedIrc) ? "IRC 1341" : "",
        ].filter(Boolean);
        const expected = sources.length > 0 ? sources.join(", ") : undefined;
        const mapped = mapForm1040XFields(report);
        expect(report.refundableCredits.other).toBe(expected);
        expect(mapped.checkboxes[FORM_1040X_FIELDS.line15OtherCheckbox] === true).toBe(Boolean(expected));
        expect(mapped.text[FORM_1040X_FIELDS.line15OtherSpecify]).toBe(expected);
        expect(() => reconcileForm1040XFields(report, mapped)).not.toThrow();
      },
    ),
    { numRuns: 25 },
  );
});

it("maps and reconciles generated Line 30 residency checkboxes for dependent rosters", () => {
  fc.assert(
    fc.property(fc.array(dependentArb, { minLength: 0, maxLength: 5 }), (rawDeps) => {
      const original = AuditInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "none",
        w2s: [{ id: "w", owner: "primary", employer: "Co", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      });
      const corrected = AuditInputSchema.parse({
        ...original,
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: rawDeps.map(parsedDependent) },
      });
      const report = calculateAmendment(
        corrected,
        { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "credits", confirmed: true },
        calculateReturn,
      );
      const mapped = mapForm1040XFields(report);
      const oracle = rawDeps.map(dependentOracle);
      const oracleChildren = oracle.filter((flags) => flags.livedWithYouMoreThanHalfYear).length;
      FORM_1040X_LINE30_CHECKBOXES.forEach((slot, index) => {
        const expected = oracle[index];
        for (const [flag, field] of Object.entries(slot)) {
          expect(mapped.checkboxes[field] === true).toBe(expected ? expected[flag as keyof typeof expected] === true : false);
        }
      });
      if (oracleChildren > 0) {
        expect(mapped.text[FORM_1040X_FIELDS.line25ChildrenCorrectedCount]).toBe(String(oracleChildren));
      }
      if (rawDeps.length - oracleChildren > 0) {
        expect(mapped.text[FORM_1040X_FIELDS.line27OtherCorrectedCount]).toBe(String(rawDeps.length - oracleChildren));
      }
      expect(() => reconcileForm1040XFields(report, mapped)).not.toThrow();
    }),
    { numRuns: 25 },
  );
});
