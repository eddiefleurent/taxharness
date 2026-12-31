import { isPrimaryAtLeastAge, isSpouseAtLeastAge, mulRateHalfUp, sumSafeCents } from "../../tax/core/index.js";
import type { FilingStatus, StateCode, StateResidency, TaxReturnInput, TaxYear } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import {
  isMnDependentFiler,
  mnRentersAdditionsCents,
  mnRentersCreditBracket,
  mnRentersHouseholdIncomeCents,
} from "../../tax/states/mn-tables.js";

export interface EligibleTaxBreak {
  id: string;
  title: string;
  scope: "federal" | StateCode;
  question: string;
  inputField: string;
  maxPotentialBenefitCents: number | null;
}

interface StateDiscoveryInput {
  input: TaxReturnInput;
  result: TaxCalculationResult;
  agiCents: number;
  joint: boolean;
  nonJointStatus: FilingStatus;
}

const d = (dollars: number): number => dollars * 100;

const MA_RENTAL_CAP_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(3_000), hoh: d(3_000), mfj: d(3_000), mfs: d(1_500) },
  2023: { single: d(4_000), hoh: d(4_000), mfj: d(4_000), mfs: d(2_000) },
  2024: { single: d(4_000), hoh: d(4_000), mfj: d(4_000), mfs: d(2_000) },
  2025: { single: d(4_000), hoh: d(4_000), mfj: d(4_000), mfs: d(2_000) },
  2026: { single: d(4_000), hoh: d(4_000), mfj: d(4_000), mfs: d(2_000) },
};
const CA_RENTER_SINGLE_AGI_LIMIT: Record<TaxYear, number> = {
  2022: d(49_220),
  2023: d(50_746),
  2024: d(52_421),
  2025: d(53_994),
  2026: d(55_830),
};
const CA_RENTER_CREDIT: Record<FilingStatus, number> = { single: d(60), mfs: d(60), mfj: d(120), hoh: d(120) };
const CA_RENTER_MULTIPLIER: Record<FilingStatus, number> = { single: 1, mfs: 1, mfj: 2, hoh: 2 };
const WI_SCHOOL_CREDIT_CAP: Record<FilingStatus, number> = { single: d(300), mfj: d(300), hoh: d(300), mfs: d(150) };
const WI_MARRIED_HOH_CREDIT_CAP: Record<FilingStatus, number> = { single: d(300), mfj: d(300), hoh: d(150), mfs: d(150) };
const IN_RENTER_CAP: Record<FilingStatus, number> = { single: d(3_000), hoh: d(3_000), mfj: d(3_000), mfs: d(1_500) };
const IN_RATE_MILLIONTHS: Record<TaxYear, number> = { 2022: 32_300, 2023: 31_500, 2024: 30_500, 2025: 30_000, 2026: 29_500 };
const IL_PHASEOUT_CENTS: Record<FilingStatus, number> = { single: d(250_000), mfs: d(250_000), hoh: d(250_000), mfj: d(500_000) };

function activeStateResidencies(input: TaxReturnInput): Map<StateCode, StateResidency["residency"]> {
  const states = new Map<StateCode, StateResidency["residency"]>();
  if (input.partYearStates && input.partYearStates.length > 0) {
    for (const entry of input.partYearStates) states.set(entry.state, entry.residency);
  } else if (input.state !== "none") {
    states.set(input.state, "full_year");
  }
  return states;
}

function calculatedState(result: TaxCalculationResult, code: StateCode) {
  const list = result.stateReturns ?? (result.state.status === "calculated" ? [result.state] : []);
  return list.find((entry) => entry.code === code && entry.status === "calculated");
}

export function discoverStateTaxBreaks({ input, result, agiCents, joint, nonJointStatus }: StateDiscoveryInput): EligibleTaxBreak[] {
  const breaks: EligibleTaxBreak[] = [];
  const residencies = activeStateResidencies(input);
  const resident = (code: StateCode) => {
    const r = residencies.get(code);
    return r === "full_year" || r === "part_year";
  };
  const realEstatePaid = (input.scheduleA?.realEstateTaxesCents ?? 0) > 0;
  const push = (
    id: string,
    title: string,
    scope: StateCode,
    question: string,
    inputField: string,
    maxPotentialBenefitCents: number | null,
  ) => breaks.push({ id, title, scope, question, inputField, maxPotentialBenefitCents });

  if (resident("MA") && (input.maRentPaidCents ?? 0) <= 0) {
    push(
      "ma_rental_deduction",
      "Massachusetts Rental Deduction",
      "MA",
      "Did you pay rent for your principal residence in Massachusetts during the tax year?",
      "maRentPaidCents",
      mulRateHalfUp(MA_RENTAL_CAP_CENTS[input.taxYear][nonJointStatus], 5, 100),
    );
  }

  if (resident("CA") && input.caRentersCredit === undefined) {
    const caReturn = calculatedState(result, "CA");
    const caAgiCents = caReturn?.lines.find((line) => line.line === "17")?.amountCents ?? agiCents;
    if (caAgiCents <= CA_RENTER_SINGLE_AGI_LIMIT[input.taxYear] * CA_RENTER_MULTIPLIER[input.filingStatus]) {
      push(
        "ca_renters_credit",
        "California Renter's Credit (Form 540)",
        "CA",
        "Did you rent your principal residence in California for at least 6 months without a homeowner's exemption?",
        "caRentersCredit",
        CA_RENTER_CREDIT[input.filingStatus],
      );
    }
  }

  if (resident("NJ") && !realEstatePaid) {
    const isSenior = isPrimaryAtLeastAge(input, 65) || (joint && isSpouseAtLeastAge(input, 65));
    const isBlind = input.primaryBlind === true || (joint && input.spouseBlind === true);
    const njReturn = calculatedState(result, "NJ");
    const njGrossCents =
      njReturn?.lines.find((line) => line.line === "29")?.amountCents ??
      njReturn?.lines.find((line) => line.line === "29 A")?.amountCents ??
      agiCents;
    const njThresholdCents = input.filingStatus === "mfj" || input.filingStatus === "hoh" ? d(20_000) : d(10_000);
    if (njGrossCents > njThresholdCents || isSenior || isBlind) {
      push(
        "nj_property_tax_benefit",
        "New Jersey Property Tax Deduction/Credit",
        "NJ",
        "Did you pay property taxes on a New Jersey principal residence during the tax year?",
        "scheduleA.realEstateTaxesCents",
        null,
      );
    }
  }

  const mnReturn = resident("MN") ? calculatedState(result, "MN") : undefined;
  const mnItemizing =
    (input.filingStatus === "mfs" && input.spouseItemizes === true) ||
    (mnReturn?.lines.some((line) => line.line === "4" && line.label.toLowerCase().includes("itemized")) ?? false);
  if (
    resident("MN") &&
    !mnItemizing &&
    !(mnReturn?.lines.some((line) => line.line === "3b") ?? false) &&
    (input.scheduleA?.charitableCashCents ?? 0) <= 0 &&
    (input.scheduleA?.charitableNonCashCents ?? 0) <= 0 &&
    (input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0) <= 0
  ) {
    push(
      "mn_charitable_subtraction",
      "Minnesota Non-Itemizer Charitable Subtraction",
      "MN",
      "Did you make over $500 in charitable contributions this year (50% over $500 is deductible in MN)?",
      "obbbDeductions.nonItemizerCharitableCashCents",
      null,
    );
  }

  if (resident("MN") && input.taxYear >= 2024 && (input.mnRentPaidCents ?? 0) <= 0 && !isMnDependentFiler(input)) {
    const mnEntry = input.partYearStates?.find((entry) => entry.state === "MN");
    const mnRentAgiCents =
      mnEntry?.residency === "part_year"
        ? (mnEntry.stateSourceFederalAgiCents ??
          (mnEntry.apportionmentRatio === undefined && mnEntry.stateSourceIncomeCents !== undefined
            ? mnEntry.stateSourceIncomeCents
            : mnEntry.apportionmentRatio !== undefined
              ? Math.round(agiCents * mnEntry.apportionmentRatio)
              : agiCents))
        : agiCents;
    const ira = result.federal.individualBreaks?.iraDeduction;
    const seRet = result.federal.individualBreaks?.seRetirement;
    const mnFullYearAdditionsCents = mnRentersAdditionsCents(input, {
      socialSecurityGrossCents: result.federal.socialSecurityGrossCents,
      socialSecurityTaxableCents: result.federal.socialSecurityTaxableCents,
      primaryIraDeductionCents: ira?.primary.deductionCents,
      spouseIraDeductionCents: ira?.spouse?.deductionCents,
      primarySeRetirementDeductionCents: seRet?.deductionCents,
    });
    const mnApportionedRatio =
      result.stateReturns?.find((entry) => entry.code === "MN" && entry.status === "calculated")?.apportionmentRatio ??
      mnEntry?.apportionmentRatio;
    const mnRentAdditionsCents =
      mnEntry?.residency === "part_year" && mnApportionedRatio !== undefined
        ? Math.round(mnFullYearAdditionsCents * mnApportionedRatio)
        : mnFullYearAdditionsCents;
    const mnHouseholdIncomeCents = mnRentersHouseholdIncomeCents(input, mnRentAgiCents, undefined, mnRentAdditionsCents);
    const mnRentBracket = mnRentersCreditBracket(input.taxYear, mnHouseholdIncomeCents);
    if (mnRentBracket) {
      push(
        "mn_renters_credit",
        "Minnesota Renter's Credit (Schedule M1RENT)",
        "MN",
        "Did you pay rent on your principal residence in Minnesota during the tax year and receive a Certificate of Rent Paid (CRP)?",
        "mnRentPaidCents",
        mnRentBracket.maxCreditCents,
      );
    }
  }

  if (resident("WI")) {
    const wiMaxCredit =
      input.wiMarriedHeadOfHousehold === true ? WI_MARRIED_HOH_CREDIT_CAP[input.filingStatus] : WI_SCHOOL_CREDIT_CAP[input.filingStatus];
    const wiReturn = calculatedState(result, "WI");
    const wiSchoolClaimed = sumSafeCents([
      wiReturn?.lines.find((line) => line.line === "16a")?.amountCents ?? 0,
      wiReturn?.lines.find((line) => line.line === "16b")?.amountCents ?? 0,
    ]);
    const wiSchoolRemaining = Math.max(0, sumSafeCents([wiMaxCredit, -wiSchoolClaimed]));
    if (wiSchoolRemaining > 0) {
      if (!realEstatePaid) {
        push(
          "wi_school_property_tax_credit",
          "Wisconsin School Property Tax Credit",
          "WI",
          "Did you pay property taxes on your principal residence in Wisconsin during the tax year?",
          "scheduleA.realEstateTaxesCents",
          wiSchoolRemaining,
        );
      }
      if ((input.wiRentPaidCents ?? 0) <= 0) {
        push(
          "wi_renters_school_property_tax_credit",
          "Wisconsin Renter's School Property Tax Credit",
          "WI",
          "Did you pay rent on your principal residence in Wisconsin during the tax year (and was heat included in rent)?",
          "wiRentPaidCents",
          wiSchoolRemaining,
        );
      }
    }
  }

  if (resident("IN") && (input.inRentPaidCents ?? 0) <= 0) {
    push(
      "in_renters_deduction",
      "Indiana Renter's Deduction",
      "IN",
      "Did you pay rent on your principal residence in Indiana during the tax year?",
      "inRentPaidCents",
      mulRateHalfUp(IN_RENTER_CAP[input.filingStatus], IN_RATE_MILLIONTHS[input.taxYear], 1_000_000),
    );
  }

  if (residencies.has("IL")) {
    const ilEdCap = input.taxYear === 2022 ? d(250) : d(500);
    const ilEdCapLabel = input.taxYear === 2022 ? "$250" : "$500";
    const primaryIlEd = input.ilCredits?.primaryEducatorCents ?? 0;
    const spouseIlEd = joint ? (input.ilCredits?.spouseEducatorCents ?? 0) : 0;
    const primaryFedEd = input.educatorExpenses?.primaryExpensesCents ?? 0;
    const spouseFedEd = joint ? (input.educatorExpenses?.spouseExpensesCents ?? 0) : 0;
    const hasFedEd = primaryFedEd > 0 || spouseFedEd > 0;
    const primaryNeeded = primaryIlEd <= 0 && (hasFedEd ? primaryFedEd > 0 : result.federal.wagesCents > 0);
    const spouseNeeded = joint && spouseIlEd <= 0 && (hasFedEd ? spouseFedEd > 0 : result.federal.wagesCents > 0);
    if (primaryNeeded || spouseNeeded) {
      const onlySpouse = !primaryNeeded && spouseNeeded;
      const slots = (primaryNeeded ? 1 : 0) + (spouseNeeded ? 1 : 0);
      push(
        "il_educator_expense_credit",
        "Illinois Schedule 1299-C Educator Expense Credit",
        "IL",
        hasFedEd
          ? `You reported federal educator expenses; did you pay qualified Illinois K-12 instructional materials and supplies expenses (up to ${ilEdCapLabel} credit per eligible educator)?`
          : `Are you (or your spouse, if joint) an eligible Illinois K-12 educator with qualified classroom instructional materials and supplies expenses (up to ${ilEdCapLabel} credit per eligible educator)?`,
        onlySpouse ? "ilCredits.spouseEducatorCents" : "ilCredits.primaryEducatorCents",
        ilEdCap * slots,
      );
    }
  }

  if (resident("IL") && agiCents <= IL_PHASEOUT_CENTS[nonJointStatus]) {
    if ((input.ilCredits?.propertyTaxCents ?? 0) <= 0 && (input.scheduleA?.realEstateTaxesCents ?? 0) <= 0) {
      push(
        "il_property_tax_credit",
        "Illinois Property Tax Credit",
        "IL",
        "Did you pay property taxes on your Illinois principal residence (5% credit eligible)?",
        "ilCredits.propertyTaxCents",
        null,
      );
    }
    if ((input.ilEducationExpensesCents ?? 0) <= 0 && (input.federalDependentCredits?.dependents?.length ?? 0) > 0) {
      push(
        "il_education_expense_credit",
        "Illinois Education Expense Credit",
        "IL",
        "Did you pay qualified K-12 tuition, book, or lab fees over $250 for a dependent in Illinois?",
        "ilEducationExpensesCents",
        d(750),
      );
    }
  }

  if (
    residencies.get("NY") === "full_year" &&
    input.taxYear >= 2025 &&
    input.nyRealPropertyTaxCredit === undefined &&
    !input.primaryClaimable &&
    agiCents <= d(18_000)
  ) {
    const hasSenior =
      isPrimaryAtLeastAge(input, 65) ||
      (joint && isSpouseAtLeastAge(input, 65)) ||
      (input.federalDependentCredits?.dependents ?? []).some((dep) => dep.age !== undefined && dep.age >= 65);
    push(
      "ny_real_property_tax_credit",
      "New York Real Property Tax Credit (Form IT-214)",
      "NY",
      "Did you pay rent or property taxes on a New York residence for at least 6 months this year?",
      "nyRealPropertyTaxCredit",
      hasSenior ? d(375) : d(75),
    );
  }

  if (resident("NY") && input.taxYear < 2026 && input.nyStarCreditCents <= 0 && input.nyRealPropertyTaxCredit?.tenure !== "renter") {
    push(
      "ny_star_credit",
      "New York STAR Credit Adjustment (IT-201-ATT)",
      "NY",
      "Do you own your New York primary residence and have a STAR credit adjustment to claim for this year?",
      "nyStarCreditCents",
      null,
    );
  }

  if (
    resident("GA") &&
    (input.ga529ContributionCents ?? 0) <= 0 &&
    !(input.ga529Contributions?.some((entry) => entry.amountCents > 0) ?? false)
  ) {
    push(
      "ga_path2college_529",
      "Georgia Path2College 529 Plan Deduction",
      "GA",
      "Did you contribute to a Georgia Path2College 529 college savings account this year (up to $8,000 MFJ or $4,000 other statuses per beneficiary)?",
      "ga529ContributionCents",
      null,
    );
  }

  if (resident("SC") && (input.scOtherSubtractionsCents ?? 0) <= 0) {
    push(
      "sc_529_deduction",
      "South Carolina 529 Contribution Deduction",
      "SC",
      "Did you contribute to a South Carolina Future Scholar 529 college savings account this year?",
      "scOtherSubtractionsCents",
      null,
    );
  }

  if (residencies.has("OR") && input.taxYear === 2025 && input.or2024TaxLiabilityCents === undefined) {
    push(
      "or_kicker_credit",
      "Oregon 2025 Surplus Kicker Credit",
      "OR",
      "Did you file a 2024 Oregon income tax return with tax liability (eligible for the 2025 9.863% refundable kicker credit)?",
      "or2024TaxLiabilityCents",
      null,
    );
  }

  return breaks;
}
