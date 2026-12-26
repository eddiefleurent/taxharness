import { calculateForm2441 } from "../../src/tax/core/form-2441.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";

const NOTICE_CODES = {
  ageUnconfirmed: "FORM_2441_QUALIFYING_PERSON_AGE_UNCONFIRMED",
  noQualifyingPersons: "FORM_2441_NO_QUALIFYING_PERSONS",
  separateFilerIneligible: "FORM_2441_MFS_INELIGIBLE",
  overlappingMonths: "FORM_2441_OVERLAPPING_DEEMED_MONTHS",
  taxableBenefits: "FORM_2441_TAXABLE_EMPLOYER_BENEFITS",
};

const wageForm = (owner, box1WagesCents, index = 0, box10 = undefined) => ({
  id: `${owner}-${index}`,
  employer: "Synthetic",
  owner,
  box1WagesCents,
  box2FedWithheldCents: 0,
  ...(box10 && { box10DependentCareBenefitsCents: box10[0] }),
  ...(box10 && box10[1] !== null && { dependentCareBenefitsIncludedInBox1Cents: box10[1] }),
});

const dependent = ({ eicDisabled, birthYear, ...facts }) => ({
  qualifyingChildUnder17: true,
  meetsCitizenshipRequirement: true,
  tin: "work_ssn",
  ...facts,
  ...((eicDisabled !== undefined || birthYear !== undefined) && {
    eicDetails: { ...(eicDisabled !== undefined && { disabled: eicDisabled }), ...(birthYear !== undefined && { birthYear }) },
  }),
});

export function run(c) {
  const input = TaxReturnInputSchema.parse({
    taxYear: c.year,
    filingStatus: c.status,
    qualifyingSurvivingSpouse: c.survivingSpouse,
    roundingMode: c.mode,
    w2s: [
      wageForm("primary", c.primary.box1),
      wageForm("spouse", c.spouse.box1),
      ...c.box10.map((box10, index) => wageForm("primary", 0, index + 1, box10)),
    ],
    dependentCareExpensesCents: c.expenses,
    employerDependentCareBenefitsCents: c.benefits,
    ...(c.entered !== null && { dependentCareQualifyingPersons: c.entered }),
    dependentCareMfsException: c.mfsException,
    dependentCarePrimaryStudentOrDisabledMonths: c.primary.months,
    dependentCareSpouseStudentOrDisabledMonths: c.spouse.months,
    spouseIncapableOfSelfCare: c.spouseIncapable,
    ...(c.dependents.length > 0 && {
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: c.dependents.map(dependent) },
    }),
  });
  const { result, warnings } = calculateForm2441(
    input,
    taxParamsFor(c.year, c.status, c.survivingSpouse),
    {
      agiCents: c.agi,
      taxAfterForeignCreditCents: c.taxLimit,
      seEarnings: {
        primary: { profitCents: c.primary.se, deductibleHalfSeTaxCents: c.primary.halfSe },
        spouse: { profitCents: c.spouse.se, deductibleHalfSeTaxCents: c.spouse.halfSe },
      },
      ...(c.primary.pension && { primaryDisabilityPensionCents: c.primary.pension }),
      ...(c.spouse.pension && { spouseDisabilityPensionCents: c.spouse.pension }),
      ...(c.primary.excluded && { primaryExcludedForeignEarnedIncomeCents: c.primary.excluded }),
      ...(c.spouse.excluded && { spouseExcludedForeignEarnedIncomeCents: c.spouse.excluded }),
    },
    makeLineMath(c.mode),
  );
  const raised = new Set(warnings.map((warning) => warning.code));
  return { result: result ?? null, notices: Object.fromEntries(Object.entries(NOTICE_CODES).map(([key, code]) => [key, raised.has(code)])) };
}
