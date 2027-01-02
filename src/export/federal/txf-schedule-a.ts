import { healthGivingParamsFor, individualBreaksParamsFor } from "../../tax/core/individual-breaks-params.js";
import { makeLineMath } from "../../tax/core/line-math.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { SecondHomeBoatOrRvInput } from "../../tax/core/schemas-individual-breaks.js";
import type { TaxCalculationResult } from "../../tax/results.js";

type TxfScheduleAUncoveredKey =
  | "general-sales-tax"
  | "other-taxes"
  | "investment-interest"
  | "mortgage-insurance-premiums"
  | "mortgage-debt-limit"
  | "gambling-losses"
  | "other-itemized"
  | "impairment-related-work-expenses"
  | "irc-1341-deduction"
  | "excess-educator-expenses"
  | "form-4684-casualty-disaster"
  | "long-term-care-premiums"
  | "medical-home-improvements"
  | "charitable-volunteer-miles"
  | "conservation-easement"
  | "charitable-gift-annuity"
  | "residence-remainder"
  | "museum-art-gift"
  | "life-insurance-gift"
  | "second-home-boat-rv";

export interface TxfScheduleAUncoveredItem {
  key: TxfScheduleAUncoveredKey;
  label: string;
  enteredCents: number;
  deductionCents: number;
  accountedCents: number;
  notice: string;
  coveredByForm1098Notice: boolean;
}

interface TxfScheduleACoverage {
  uncoveredItems: TxfScheduleAUncoveredItem[];
  manualEntryNotices: string[];
  totalAccountedCents: number;
}

function isQualifiedBoatOrRv(boatOrRv: SecondHomeBoatOrRvInput | undefined): boolean {
  if (!boatOrRv?.hasSleepingSpace || !boatOrRv.hasCookingFacilities || !boatOrRv.hasToiletFacilities) return false;
  const rented = boatOrRv.rentedDuringYear || boatOrRv.rentalDays > 0;
  return !rented || (boatOrRv.personalUseDays > 14 && boatOrRv.personalUseDays * 10 > boatOrRv.rentalDays);
}

function amountDetail(enteredCents: number, deductionCents: number, hasResult: boolean): string {
  if (hasResult) {
    return deductionCents !== enteredCents && enteredCents > 0
      ? `${formatUsd(deductionCents)} allowed (${formatUsd(enteredCents)} entered)`
      : formatUsd(deductionCents);
  }
  return formatUsd(enteredCents);
}

function form2106ImpairmentEnteredCents(input: TaxReturnInput): number {
  const f = input.form2106;
  if (f?.category !== "impairment_related") return 0;
  const direct = sumSafeCents([
    f.vehicleExpensesCents,
    f.parkingAndTollsCents,
    f.travelExpensesCents,
    f.otherBusinessExpensesCents,
    f.mealsExpensesCents,
  ]);
  return direct > 0 ? direct : (f.vehicleExpenses?.vehicles.length ?? 0) > 0 ? 1 : 0;
}

function educatorExcessEnteredCents(input: TaxReturnInput, includesSpouse: boolean, line: (cents: number) => number): number {
  const ed = input.educatorExpenses;
  if (!ed || input.taxYear < 2026) return 0;
  const capCents = individualBreaksParamsFor(input.taxYear).educatorExpenseCapCents;
  const primaryExcess = ed.primaryEligibleEducator ? Math.max(0, sumSafeCents([line(ed.primaryExpensesCents), -capCents])) : 0;
  const spouseExcess =
    includesSpouse && ed.spouseEligibleEducator ? Math.max(0, sumSafeCents([line(ed.spouseExpensesCents), -capCents])) : 0;
  return sumSafeCents([primaryExcess, spouseExcess]);
}

function form4684HasStructuredLoss(input: TaxReturnInput): boolean {
  const f = input.form4684;
  if (!f) return false;
  const hasA = f.sectionAEvents.some((ev) =>
    ev.properties.some((prop) => Math.min(prop.costOrAdjustedBasisCents, Math.max(0, prop.fmvBeforeCents - prop.fmvAfterCents)) > 0),
  );
  return hasA || f.sectionBEvents.some((ev) => ev.costOrAdjustedBasisCents > 0 || ev.fmvBeforeCents > ev.fmvAfterCents);
}

export function classifyTxfScheduleACoverage(input: TaxReturnInput, result?: TaxCalculationResult): TxfScheduleACoverage {
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const { line } = makeLineMath(result?.federal.roundingMode ?? input.roundingMode);
  const hasResult = result !== undefined;
  const sa = result?.federal.scheduleA;
  const sc = sa?.specializedCharity;
  const a = input.scheduleA;
  const items: TxfScheduleAUncoveredItem[] = [];

  const add = (
    key: TxfScheduleAUncoveredKey,
    label: string,
    enteredCents: number,
    deductionCents: number,
    notice: string,
    coveredByForm1098Notice = false,
    accountedCents = deductionCents,
  ): void => {
    items.push({ key, label, enteredCents, deductionCents, accountedCents, notice, coveredByForm1098Notice });
  };

  const addSimple = (key: TxfScheduleAUncoveredKey, title: string, entered: number, ded: number, suffix: string): void => {
    if (entered <= 0 || (hasResult && ded <= 0)) return;
    const detail = amountDetail(entered, ded, hasResult);
    add(key, `${title} (${detail})`, entered, ded, `Schedule A ${title.toLowerCase()} (${detail}) ${suffix}`);
  };

  const salesTaxEntered = a?.stateAndLocalGeneralSalesTaxCents ?? 0;
  if (salesTaxEntered > 0) {
    const salesTaxEngine = sa?.stateAndLocalGeneralSalesTaxCents ?? line(salesTaxEntered);
    const elected = sa ? sa.saltElection === "sales" : salesTaxEngine > line(a?.stateAndLocalTaxesCents ?? 0);
    if (elected && salesTaxEngine > 0) {
      add(
        "general-sales-tax",
        `State and local general sales tax (${formatUsd(salesTaxEngine)})`,
        salesTaxEntered,
        salesTaxEngine,
        `Schedule A general sales tax (${formatUsd(salesTaxEngine)}, elected over state income tax on Schedule A line 5a) is not carried by TXF V042 N275; enter the general sales tax election manually on Schedule A line 5a in desktop tax software.`,
        false,
        salesTaxEngine,
      );
    }
  }

  addSimple(
    "other-taxes",
    "Other taxes",
    a?.otherTaxesCents ?? 0,
    sa?.otherTaxesCents ?? line(a?.otherTaxesCents ?? 0),
    "on line 6 are not supported by TXF V042; enter them manually on Schedule A line 6 in desktop tax software.",
  );

  const invEntered = sumSafeCents([
    a?.investmentInterest?.expensesCents ?? 0,
    a?.investmentInterest?.carryforwardCents ?? 0,
    input.investmentInterestExpenseCents ?? 0,
    input.priorYearInvestmentInterestCarryforwardCents ?? 0,
  ]);
  if (invEntered > 0) {
    const invDed = sa?.investmentInterestCents ?? result?.federal.form4952?.deductibleCents ?? line(invEntered);
    if (!hasResult || invDed > 0) {
      const detail = amountDetail(invEntered, invDed, hasResult);
      add(
        "investment-interest",
        `Investment interest expense (${detail})`,
        invEntered,
        invDed,
        `Schedule A investment interest expense (${detail}, Form 4952 / Schedule A line 9) is not supported by TXF V042; enter Form 4952 and Schedule A line 9 manually in desktop tax software.`,
      );
    }
  }

  const form1098s = input.form1098s ?? [];
  const form1098Box5Pmi = sumSafeCents(form1098s.map((f) => f.box5MortgageInsurancePremiumsCents ?? 0));
  const pmiEntered = a?.mortgageInsurancePremiumsCents ?? 0;
  if (pmiEntered > 0 || form1098Box5Pmi > 0) {
    const effectiveEntered = pmiEntered > 0 ? pmiEntered : form1098Box5Pmi;
    const pmiDed = sa?.mortgageInsurancePremiumsCents ?? line(effectiveEntered);
    if (!hasResult || pmiDed > 0) {
      const detail = amountDetail(effectiveEntered, pmiDed, hasResult);
      const box5PmiLine = line(form1098Box5Pmi);
      const enteredPmiLine = line(effectiveEntered);
      const coveredByForm1098Notice =
        form1098s.length > 0 && form1098Box5Pmi > 0 && enteredPmiLine === box5PmiLine && (!hasResult || pmiDed === box5PmiLine);
      add(
        "mortgage-insurance-premiums",
        `Mortgage insurance premiums / PMI (${detail})`,
        effectiveEntered,
        pmiDed,
        `Schedule A qualified mortgage insurance premiums / PMI (${detail}, line 8d) are not carried by TXF V042 N283; enter PMI manually on Schedule A line 8d in desktop tax software.`,
        coveredByForm1098Notice,
      );
    }
  }

  const hasSplitBalance = a?.mortgagePreDec2017AverageBalanceCents !== undefined || a?.mortgagePostDec2017AverageBalanceCents !== undefined;
  const explicitBalanceCents = hasSplitBalance
    ? sumSafeCents([a?.mortgagePreDec2017AverageBalanceCents ?? 0, a?.mortgagePostDec2017AverageBalanceCents ?? 0])
    : (a?.mortgageAverageBalanceCents ?? 0);
  const sumBox2PrincipalCents = sumSafeCents(form1098s.map((f) => f.box2OutstandingPrincipalCents ?? 0));
  const effectiveBalanceCents = hasSplitBalance || explicitBalanceCents > 0 ? explicitBalanceCents : sumBox2PrincipalCents;
  const debtLimitCents = sa?.mortgageDebtLimitCents ?? params.federal.mortgageDebtLimitCents;
  const debtLimitProrated = sa !== undefined && sa.mortgageInterestDisallowedCents > sa.mortgageInterestCreditReductionCents;
  if (effectiveBalanceCents > debtLimitCents || debtLimitProrated) {
    const reason =
      effectiveBalanceCents > debtLimitCents
        ? `Schedule A average mortgage balance (${formatUsd(effectiveBalanceCents)}) exceeds the ${formatUsd(debtLimitCents)} debt limit`
        : `mortgage interest is limited by the ${formatUsd(debtLimitCents)} mortgage debt cap`;
    add(
      "mortgage-debt-limit",
      `Mortgage debt limit proration (${formatUsd(debtLimitCents)} cap)`,
      effectiveBalanceCents,
      0,
      `Schedule A ${reason}, which TXF V042 N283 does not carry (N283 carries only gross mortgage interest); enter mortgage balance and debt-limit details manually in desktop tax software.`,
      form1098s.length > 0,
    );
  }

  addSimple(
    "gambling-losses",
    "Gambling losses",
    a?.gamblingLossesCents ?? 0,
    sa?.gamblingLossesCents ?? line(a?.gamblingLossesCents ?? 0),
    "on line 16 are not supported by TXF V042; enter deductible gambling losses manually on Schedule A line 16 in desktop tax software.",
  );
  addSimple(
    "other-itemized",
    "Other itemized deductions",
    a?.otherItemizedCents ?? 0,
    sa?.otherItemizedCents ?? line(a?.otherItemizedCents ?? 0),
    "on line 16 are not supported by TXF V042; enter them manually on Schedule A line 16 in desktop tax software.",
  );

  const impairmentEntered = form2106ImpairmentEnteredCents(input);
  const impairmentDed = sa?.impairmentRelatedWorkExpensesCents ?? result?.federal.form2106?.scheduleALine16Cents ?? 0;
  if (impairmentEntered > 0 && (!hasResult || impairmentDed > 0)) {
    const amount = hasResult ? impairmentDed : line(impairmentEntered);
    add(
      "impairment-related-work-expenses",
      `Impairment-related work expenses (${formatUsd(amount)})`,
      impairmentEntered,
      amount,
      `Impairment-related work expenses (${formatUsd(amount)}, Form 2106 / Schedule A line 16) are not supported by TXF V042; enter Form 2106 and Schedule A line 16 manually in desktop tax software.`,
    );
  }

  const irc1341Entered = input.irc1341Repayment?.repaidAmountCents ?? 0;
  const irc1341Ded = sa?.irc1341DeductionCents ?? 0;
  if (irc1341Entered > 0 && (!hasResult || irc1341Ded > 0)) {
    const amount = hasResult ? irc1341Ded : line(irc1341Entered);
    add(
      "irc-1341-deduction",
      `IRC section 1341 claim-of-right deduction (${formatUsd(amount)})`,
      irc1341Entered,
      amount,
      `IRC section 1341 claim-of-right repayment deduction (${formatUsd(amount)}, Schedule A line 16) is not supported by TXF V042; enter it manually on Schedule A line 16 in desktop tax software.`,
    );
  }

  const edExcessEntered = educatorExcessEnteredCents(input, params.includesSpouseWages, line);
  const edExcessDed = sa?.excessEducatorExpensesCents ?? edExcessEntered;
  if (edExcessEntered > 0 && (!hasResult || edExcessDed > 0)) {
    const amount = hasResult ? edExcessDed : edExcessEntered;
    add(
      "excess-educator-expenses",
      `Excess educator expenses (${formatUsd(amount)})`,
      edExcessEntered,
      amount,
      `Schedule A excess educator expenses (${formatUsd(amount)}, line 16) are not supported by TXF V042; enter them manually on Schedule A line 16 in desktop tax software.`,
    );
  }

  const legacyDisaster = input.qualifiedDisasterLossCents ?? 0;
  const form4684Ded = hasResult
    ? sumSafeCents([
        result.federal.qualifiedDisasterLossCents ?? 0,
        result.federal.form4684?.scheduleALine15CasualtyLossCents ?? 0,
        result.federal.form4684?.sectionBScheduleALine16LossCents ?? 0,
      ])
    : line(legacyDisaster);
  if ((legacyDisaster > 0 || form4684HasStructuredLoss(input)) && (!hasResult || form4684Ded > 0)) {
    const amountText = form4684Ded > 0 ? formatUsd(form4684Ded) : "Form 4684 loss";
    add(
      "form-4684-casualty-disaster",
      `Casualty and disaster losses (${amountText})`,
      legacyDisaster > 0 ? legacyDisaster : form4684Ded,
      form4684Ded,
      `Form 4684 casualty and disaster losses (${amountText}, Schedule A line 15 / line 16) are not supported by TXF V042; enter Form 4684 manually in desktop tax software.`,
    );
  }

  const ltcEntered = sumSafeCents((a?.longTermCarePremiums ?? []).map((item) => item.premiumsPaidCents));
  addSimple(
    "long-term-care-premiums",
    "Long-term care premiums",
    ltcEntered,
    sa?.medicalAdditions.ltcAllowedCents ?? line(ltcEntered),
    "are not carried by TXF V042 N273; add them manually to Schedule A medical expenses in desktop tax software.",
  );

  const homeImpEntered = sumSafeCents((a?.medicalHomeImprovements ?? []).map((item) => item.costCents));
  addSimple(
    "medical-home-improvements",
    "Medical home improvements",
    homeImpEntered,
    sa?.medicalAdditions.homeImprovementsAllowedCents ?? line(homeImpEntered),
    "are not carried by TXF V042 N273; add the deductible cost manually to Schedule A medical expenses in desktop tax software.",
  );

  const miles = a?.charitableVolunteerMiles ?? 0;
  if (miles > 0) {
    const rate = healthGivingParamsFor(input.taxYear).volunteerMileageRateCentsPerMile;
    const mileageCents = sc?.volunteerMileageCents ?? line(miles * rate);
    if (!hasResult || mileageCents > 0) {
      add(
        "charitable-volunteer-miles",
        `Charitable volunteer mileage (${formatUsd(mileageCents)})`,
        line(miles * rate),
        mileageCents,
        `Schedule A charitable volunteer mileage (${miles} miles, ${formatUsd(mileageCents)}) is not carried by TXF V042 N280; add it manually to Schedule A charitable contributions in desktop tax software.`,
      );
    }
  }

  const ceEntered = sumSafeCents([
    a?.conservationEasement?.fairMarketValueCents ?? 0,
    a?.conservationEasement?.priorYearCarryforwardCents ?? 0,
  ]);
  addSimple(
    "conservation-easement",
    "Conservation easement contribution",
    ceEntered,
    sa?.charitableConservationDeductibleCents ?? line(ceEntered),
    "(Form 8283) is not supported by TXF V042; enter it manually on Schedule A and Form 8283 in desktop tax software.",
  );

  const cgaEntered = a?.charitableGiftAnnuity?.transferFmvCents ?? 0;
  addSimple(
    "charitable-gift-annuity",
    "Charitable gift annuity",
    cgaEntered,
    sc ? sumSafeCents([sc.giftAnnuityCashCents, sc.giftAnnuityNonCash30Cents, sc.giftAnnuityNonCash50Cents]) : line(cgaEntered),
    "is not supported by TXF V042; enter it manually on Schedule A in desktop tax software.",
  );

  const rrEntered = a?.residenceRemainder?.certifiedRemainderValueCents ?? 0;
  addSimple(
    "residence-remainder",
    "Charitable residence remainder interest",
    rrEntered,
    sc ? sumSafeCents([sc.residenceRemainder30Cents, sc.residenceRemainder50Cents]) : line(rrEntered),
    "(Form 8283) is not supported by TXF V042; enter it manually on Schedule A and Form 8283 in desktop tax software.",
  );

  const artEntered = a?.museumArtGift?.fairMarketValueCents ?? 0;
  addSimple(
    "museum-art-gift",
    "Museum or related-use art donation",
    artEntered,
    sc ? sumSafeCents([sc.museumArt30Cents, sc.museumArt50Cents]) : line(artEntered),
    "(Form 8283) is not supported by TXF V042; enter it manually on Schedule A and Form 8283 in desktop tax software.",
  );

  const lifeEntered = a?.lifeInsuranceGift?.fairMarketValueCents ?? 0;
  addSimple(
    "life-insurance-gift",
    "Charitable life insurance gift",
    lifeEntered,
    sc?.lifeInsurance50Cents ?? line(lifeEntered),
    "is not supported by TXF V042; enter it manually on Schedule A in desktop tax software.",
  );

  const boatInterestEntered = a?.secondHomeBoatOrRv?.interestCents ?? 0;
  const boatQualified = sa ? sa.secondHomeBoatOrRvQualified : isQualifiedBoatOrRv(a?.secondHomeBoatOrRv);
  if (boatInterestEntered > 0 && boatQualified) {
    const boatAmount = line(boatInterestEntered);
    if (!hasResult || boatAmount > 0) {
      add(
        "second-home-boat-rv",
        `Qualified second-home boat or RV mortgage interest (${formatUsd(boatAmount)})`,
        boatInterestEntered,
        boatAmount,
        `Schedule A qualified second-home boat or RV mortgage interest (${formatUsd(boatAmount)}, line 8) is not carried by TXF V042 N283; add it manually to Schedule A mortgage interest in desktop tax software.`,
      );
    }
  }

  return {
    uncoveredItems: items,
    manualEntryNotices: items.filter((item) => !item.coveredByForm1098Notice).map((item) => item.notice),
    totalAccountedCents: sumSafeCents(items.map((item) => item.accountedCents)),
  };
}
