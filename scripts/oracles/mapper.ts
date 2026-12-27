import { sumSafeCents } from "../../src/tax/core/money.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { mapToTaxsim, TAXSIM_STATE_BY_CODE, TAXSIM_STATE_CODES } from "../taxsim/mapper.js";

export interface OracleIdentity {
  taxsimid: number;
  year: number;
  state: number;
}

export type PeriodValue = Record<string, number | string | boolean>;

export interface PolicyEngineInput extends OracleIdentity {
  situation: {
    people: Record<string, Record<string, PeriodValue>>;
    tax_units: {
      filer: {
        members: string[];
        filing_status: PeriodValue;
        additional_medicare_tax_wages: PeriodValue;
        cohabitating_spouses?: PeriodValue;
        or_tax_before_credits_in_prior_year?: PeriodValue;
        tax_unit_childcare_expenses?: PeriodValue;
        takes_up_aca_if_eligible?: PeriodValue;
        state_and_local_sales_or_income_tax?: PeriodValue;
        state_withheld_income_tax?: PeriodValue;
      };
    };
    households: { household: { members: string[]; state_code: PeriodValue } };
  };
}

export type PolicyEngineMapping = { input: PolicyEngineInput } | { scopeGap: string };

const statuses = { single: "SINGLE", mfj: "JOINT", mfs: "SEPARATE", hoh: "HEAD_OF_HOUSEHOLD" } as const;

const passThroughGap = "Schedule K-1 and QBI detail are mapped only by the pass-through bridge";

function carriesPassThrough(draft: TaxReturnInputDraft): boolean {
  return Boolean(
    draft.scheduleK1s?.length ||
      draft.k1s?.length ||
      draft.priorQbiLossCarryforwardCents ||
      draft.priorQbiSstbLossCarryforwardCents ||
      draft.qbiMaterialParticipation === false ||
      draft.qbiAggregations?.length ||
      draft.qbiIsSstb ||
      draft.qbiW2WagesCents ||
      draft.qbiUbiaCents ||
      draft.qbiTrades?.length,
  );
}

function unsupportedFeature(draft: TaxReturnInputDraft): string | undefined {
  if ((draft.form4797Section1231GainCents ?? 0) < 0) return "PolicyEngine bridge lacks a Form 4797 ordinary loss input";
  if (draft.form1099Rs?.length || draft.ssa1099s?.length || draft.form8606 || draft.spouseForm8606) {
    return "Retirement and Social Security income are outside the shared input scope";
  }
  if (
    draft.form1099Necs?.length ||
    draft.form1099Miscs?.length ||
    draft.qbiTrades?.length ||
    draft.passiveActivities?.length ||
    draft.priorYearSuspendedPassiveLossCents ||
    draft.priorYearNonActivePassiveLossCents ||
    draft.realEstateProfessional
  ) {
    return "Business detail and passive loss carryovers are outside the shared input scope";
  }
  if (
    draft.isoBargainElementCents ||
    draft.privateActivityBondInterestCents ||
    draft.priorYearAmtCreditCents ||
    draft.form1099Divs?.some((div) => div.box13SpecifiedPrivateActivityBondInterestCents)
  ) {
    return "AMT preferences and carryovers are outside the shared input scope";
  }
  if (
    draft.priorForeignTaxCreditCarryforwardCents ||
    draft.foreignPassiveIncomeCents ||
    draft.foreignQualifiedDividendsAndLtcgCents ||
    draft.obbbDeductions ||
    draft.form1099SAs?.length ||
    draft.educatorExpenses ||
    draft.studentLoanInterest ||
    draft.spouseItemizes
  ) {
    return "Additional adjustments, deductions and foreign income are outside the shared input scope";
  }
  if (
    draft.form8863 ||
    draft.form8962 ||
    draft.dependentCareExpensesCents ||
    draft.employerDependentCareBenefitsCents ||
    draft.saversCredit ||
    draft.adoptionCredit ||
    draft.earnedIncomeCredit ||
    draft.mfsLivedApartAllYear ||
    draft.ncQualifyingChildCount
  ) {
    return "Explicit credit elections and eligibility inputs are outside the shared input scope";
  }
  if ([draft.primaryAge, draft.spouseAge].some((age) => age !== undefined && age !== 40)) {
    return "The TAXSIM vector mapper uses age 40 for filers";
  }
  return undefined;
}

const sum = (amounts: readonly (number | undefined)[]) => sumSafeCents(amounts.map((amount) => amount ?? 0));

export function buildPolicyEngineInput(draft: TaxReturnInputDraft, taxsimid: number, state: number, rich: boolean): PolicyEngineInput {
  const year = draft.taxYear;
  const status = draft.filingStatus ?? "mfj";
  const isQss = status === "mfj" && draft.qualifyingSurvivingSpouse === true;
  const w2s = draft.w2s ?? [];
  const dividends = draft.form1099Divs ?? [];
  const interest = draft.form1099Ints ?? [];
  const period = (value: number | string | boolean): PeriodValue => ({ [year]: value });
  const dollars = (cents: number): PeriodValue => period(cents / 100);
  const wages = (owner: "primary" | "spouse") => sum(w2s.filter((w2) => w2.owner === owner).map((w2) => w2.box1WagesCents));

  const qualified = sum(dividends.map((div) => Math.min(div.box1aOrdinaryDividendsCents, div.box1bQualifiedDividendsCents ?? 0)));
  const gains = (term: "short" | "long") =>
    sum(
      (draft.capitalLots ?? [])
        .filter((lot) => lot.term === term)
        .map((lot) => {
          const loss = Math.max(0, lot.costBasisCents - lot.proceedsCents);
          const adjustment = lot.adjustmentCents ?? Math.min(loss, lot.washSaleDisallowedCents ?? 0);
          return sum([lot.proceedsCents, -lot.costBasisCents, adjustment]);
        }),
    );

  const primary: Record<string, PeriodValue> = {
    age: period(rich ? (draft.primaryAge ?? 40) : 40),
    tax_unit_role_input: period("HEAD"),
    is_separated: period(status === "mfs" && Boolean(draft.earnedIncomeCredit?.mfsSeparatedSpouseException)),
    rent: dollars(0),
    employment_income: dollars(wages("primary")),
    taxable_interest_income: dollars(sum(interest.flatMap((form) => [form.box1InterestCents, form.box3UsTreasuryInterestCents]))),
    tax_exempt_interest_income: dollars(
      sum([...interest.map((form) => form.box8TaxExemptInterestCents), ...dividends.map((form) => form.exemptInterestDividendsCents)]),
    ),
    qualified_dividend_income: dollars(qualified),
    non_qualified_dividend_income: dollars(sum([...dividends.map((form) => form.box1aOrdinaryDividendsCents), -qualified])),
    rental_income: dollars(draft.scheduleEOrdinaryIncomeCents ?? 0),
    short_term_capital_gains: dollars(
      sum([gains("short"), draft.k1ShortTermCapitalGainCents, -(draft.priorShortTermLossCarryforwardCents ?? 0)]),
    ),
    long_term_capital_gains: dollars(
      sum([
        gains("long"),
        draft.k1LongTermCapitalGainCents,
        draft.form4797Section1231GainCents,
        ...dividends.map((form) => form.box2aCapitalGainDistCents),
        -(draft.priorLongTermLossCarryforwardCents ?? 0),
      ]),
    ),
  };

  const people: PolicyEngineInput["situation"]["people"] = { primary };
  if (status === "mfj" && !isQss) {
    people.spouse = {
      age: period(rich ? (draft.spouseAge ?? 40) : 40),
      tax_unit_role_input: period("SPOUSE"),
      employment_income: dollars(wages("spouse")),
    };
  }

  if (rich) {
    primary.medicare_part_b_enrolled = period(false);
    const ssFor = (owner: "primary" | "spouse") =>
      sum((draft.ssa1099s ?? []).filter((form) => (form.recipient ?? "primary") === owner).map((form) => form.box5NetBenefitsCents));
    const retirementFor = (owner: "primary" | "spouse", ira: boolean) =>
      sum(
        (draft.form1099Rs ?? [])
          .filter((form) => (form.owner ?? "primary") === owner && Boolean(form.iraSepSimple) === ira)
          .map((form) => form.box2aTaxableAmountCents ?? form.box1GrossDistributionCents),
      );
    const primarySe = (draft.scheduleCOwner ?? "primary") === "primary" ? (draft.scheduleCNetProfitCents ?? 0) : 0;
    const spouseSe = sum([
      (draft.scheduleCOwner ?? "primary") === "spouse" ? (draft.scheduleCNetProfitCents ?? 0) : 0,
      draft.spouseScheduleCNetProfitCents,
    ]);
    if (primarySe !== 0) primary.self_employment_income = dollars(primarySe);
    const primarySs = ssFor("primary");
    if (primarySs > 0) primary.social_security_retirement = dollars(primarySs);
    const primaryPension = retirementFor("primary", false);
    if (primaryPension > 0) primary.taxable_private_pension_income = dollars(primaryPension);
    const primaryIra = retirementFor("primary", true);
    if (primaryIra > 0) primary.taxable_ira_distributions = dollars(primaryIra);

    const scheduleA = draft.scheduleA;
    if (scheduleA) {
      if ((scheduleA.mortgageInterestCents ?? 0) > 0) primary.deductible_mortgage_interest = dollars(scheduleA.mortgageInterestCents ?? 0);
      if ((scheduleA.realEstateTaxesCents ?? 0) > 0) primary.real_estate_taxes = dollars(scheduleA.realEstateTaxesCents ?? 0);
      if ((scheduleA.charitableCashCents ?? 0) > 0) primary.charitable_cash_donations = dollars(scheduleA.charitableCashCents ?? 0);
    }

    if (people.spouse) {
      people.spouse.medicare_part_b_enrolled = period(false);
      if (spouseSe !== 0) people.spouse.self_employment_income = dollars(spouseSe);
      const spouseSs = ssFor("spouse");
      if (spouseSs > 0) people.spouse.social_security_retirement = dollars(spouseSs);
      const spousePension = retirementFor("spouse", false);
      if (spousePension > 0) people.spouse.taxable_private_pension_income = dollars(spousePension);
      const spouseIra = retirementFor("spouse", true);
      if (spouseIra > 0) people.spouse.taxable_ira_distributions = dollars(spouseIra);
    }
  }

  (draft.federalDependentCredits?.dependents ?? []).forEach((dependent, index) => {
    const depAge = rich && dependent.age !== undefined ? dependent.age : dependent.qualifyingChildUnder17 ? 10 : 19;
    people[`dependent${index + 1}`] = { age: period(depAge), tax_unit_role_input: period("DEPENDENT") };
  });

  const members = Object.keys(people);
  const filer: PolicyEngineInput["situation"]["tax_units"]["filer"] = {
    members,
    filing_status: period(isQss ? "SURVIVING_SPOUSE" : statuses[status]),
    additional_medicare_tax_wages: dollars(sum(w2s.map((w2) => w2.box5MedicareWagesCents ?? w2.box1WagesCents))),
    ...(status === "mfs" ? { cohabitating_spouses: period(!draft.mfsLivedApartAllYear) } : {}),
  };
  if (rich && state === TAXSIM_STATE_CODES.OR && year === 2025) {
    filer.or_tax_before_credits_in_prior_year = dollars(draft.or2024TaxLiabilityCents ?? 0);
  }
  if (rich) {
    filer.takes_up_aca_if_eligible = period(false);
    if ((draft.dependentCareExpensesCents ?? 0) > 0) {
      filer.tax_unit_childcare_expenses = dollars(draft.dependentCareExpensesCents ?? 0);
    }
    const incomeTax = draft.scheduleA?.stateAndLocalTaxesCents ?? 0;
    const salesTax = draft.scheduleA?.stateAndLocalGeneralSalesTaxCents ?? 0;
    filer.state_and_local_sales_or_income_tax = dollars(Math.max(incomeTax, salesTax));
    filer.state_withheld_income_tax = dollars(incomeTax);
  }

  return {
    taxsimid,
    year,
    state,
    situation: {
      people,
      tax_units: { filer },
      households: { household: { members, state_code: period(TAXSIM_STATE_BY_CODE[state] ?? "WY") } },
    },
  };
}

export function mapToPolicyEngine(draft: TaxReturnInputDraft, taxsimid: number): PolicyEngineMapping {
  if (carriesPassThrough(draft)) return { scopeGap: passThroughGap };
  const taxsim = mapToTaxsim(draft, taxsimid);
  if (!taxsim.eligible) return { scopeGap: `TAXSIM input: ${taxsim.reason}` };
  const scopeGap = unsupportedFeature(draft);
  if (scopeGap) return { scopeGap };
  return { input: buildPolicyEngineInput(draft, taxsimid, taxsim.row.state, false) };
}

export function mapToPolicyEngineRich(draft: TaxReturnInputDraft, taxsimid: number): PolicyEngineMapping {
  if (carriesPassThrough(draft)) return { scopeGap: passThroughGap };
  if ((draft.partYearStates?.length ?? 0) > 0) return { scopeGap: "Part-year state returns are outside the PolicyEngine-US bridge scope" };
  if ((draft.form4797Section1231GainCents ?? 0) < 0) return { scopeGap: "PolicyEngine bridge lacks a Form 4797 ordinary loss input" };
  const stateCode = draft.state ?? "NC";
  const state = stateCode === "none" ? 0 : TAXSIM_STATE_CODES[stateCode];
  if (state === undefined) return { scopeGap: `Unmapped state code: ${stateCode}` };
  return { input: buildPolicyEngineInput(draft, taxsimid, state, true) };
}
