import { calculateForm8962 } from "../../src/tax/core/form-8962.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { disabilityPensionEarnedIncomeCents, disabilityPensionReview } from "../../src/tax/disability-retirement.ts";
import { calculateForm461 } from "../../src/tax/form-461.ts";
import { nonJointSpouseWarnings } from "../../src/tax/non-joint-spouse-guards.ts";
import { coordinateSchedule8812WorksheetB } from "../../src/tax/schedule-8812-worksheet-b.ts";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function simpleModuleChecks() {
  const params = taxParamsFor(2025, "single");
  const math = makeLineMath("cents");
  const form461 = calculateForm461(
    { k1s: [] },
    params,
    {
      scheduleCNetProfitCents: 0,
      scheduleFNetProfitCents: 0,
      scheduleEBusinessNetCents: 0,
      section475fTraderMtmOrdinaryCents: 0,
      form4797OrdinaryCents: 0,
    },
    math,
  );
  assertEq(form461.result.worksheet.line5Cents, 0, "form461 line5 scheduleE fallback");

  const disabilityInput = {
    form1099Rs: [
      {
        id: "d",
        payer: "P",
        owner: undefined,
        disabilityBeforeMinimumRetirementAge: true,
        box1GrossDistributionCents: 1000,
        box2aTaxableAmountCents: 1000,
        box7DistributionCode: "3",
        iraSepSimple: false,
        isRothConversion: false,
      },
    ],
  };
  const earned = disabilityPensionEarnedIncomeCents(disabilityInput, { includesSpouseWages: false }, math, "primary");
  assertEq(earned, 1000, "disability earned default owner primary");
  const disabilityReviewRow = {
    id: "r",
    payer: "P",
    owner: "spouse",
    disabilityBeforeMinimumRetirementAge: undefined,
    box1GrossDistributionCents: 1000,
    box2aTaxableAmountCents: 1000,
    box7DistributionCode: "3",
    iraSepSimple: false,
    isRothConversion: false,
  };
  assertEq(disabilityPensionReview({ form1099Rs: [disabilityReviewRow] }).code, "DISABILITY_PENSION_REVIEW", "disability review implicit mfj");
  assertEq(disabilityPensionReview({ taxYear: 2025, form1099Rs: [disabilityReviewRow] }).code, "DISABILITY_PENSION_REVIEW", "disability review implicit mfj with year");
  assertEq(disabilityPensionReview({ taxYear: 2025, filingStatus: "single", form1099Rs: [disabilityReviewRow] }), undefined, "disability review single excludes spouse");

  const f8962Input = {
    familySize: 1,
    region: "contiguous",
    dependentModifiedAgiCents: 0,
    mfsDomesticAbuseOrAbandonmentException: false,
    sharedPolicyAllocation: false,
    alternativeMarriageCalculation: false,
  };
  const f8962 = calculateForm8962(f8962Input, params, 0, 0, math);
  assertEq(f8962.result.totalAptcCents, 0, "form8962 missing annual aptc");
  const f8962Wd = calculateForm8962(f8962Input, params, 0, 0, makeLineMath("wholeDollar"));
  assertEq(f8962Wd.result.totalAptcCents, 0, "form8962 missing annual aptc wholeDollar");

  const nonJointBase = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single" });
  const warningInput1 = {
    ...nonJointBase,
    form1099Ints: [{ id: "i0", payer: "A", owner: "primary", box1InterestCents: 1 }, { id: "i1", payer: "B", owner: "spouse", box1InterestCents: 1 }],
    scheduleCBusinesses: undefined,
  };
  const warning1 = nonJointSpouseWarnings(warningInput1, 0);
  assertEq(warning1[0].target.index, 1, "nonJoint warnings first spouse index");
  assertEq(warning1[0].target.group, "form1099Ints", "nonJoint warnings first spouse group");
  const warningInput2 = {
    ...nonJointBase,
    form1099Ints: [{ id: "i0", payer: "A", owner: "spouse", box1InterestCents: 1 }, { id: "i1", payer: "B", owner: "spouse", box1InterestCents: 1 }],
  };
  const warning2 = nonJointSpouseWarnings(warningInput2, 0);
  assertEq(warning2[0].target.index, 0, "nonJoint warnings repeated spouse keeps first");
  const warningInput3 = {
    ...nonJointBase,
    spouseScheduleCNetProfitCents: 1,
    scheduleCBusinesses: undefined,
  };
  const warning3 = nonJointSpouseWarnings(warningInput3, 0);
  assertEq(warning3[0].message.includes("Schedule C (1)"), true, "nonJoint warnings missing schedule C businesses");

  const wsInput = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    federalDependentCredits: { dependents: [] },
  });
  const wsResult = coordinateSchedule8812WorksheetB(wsInput, params, math, {
    agiCents: 0,
    taxAfterForeignCreditCents: 0,
    foreignTaxCreditRequiresForm1116: false,
    wagesCents: 0,
    scheduleCNetProfitCents: 0,
    deductibleHalfSeTaxCents: 0,
  }, { form8396CurrentYear: undefined, section911MagiCents: 0, taxAfterForm5695PartIICents: 0 });
  assertEq("creditLimitWorksheetBCents" in wsResult.coordinatedDependentCreditInputs, false, "schedule8812 absent form5695 keeps inputs");
}

export function runAstMutationChecks5() {
  simpleModuleChecks();
}
