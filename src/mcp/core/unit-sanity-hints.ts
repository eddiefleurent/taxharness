import { formatUsd } from "../../tax/core/money.js";
import type { Form8606Input, TaxReturnInput } from "../../tax/core/schemas.js";

const MAX_UNIT_HINTS = 25;
const WHOLE_DOLLAR_SUSPECT_CENTS = 1_000_000;
const MIXED_RETURN_WAGE_SUSPECT_CENTS = 100_000;
const NON_WAGE_CENT_SCALE_CENTS = 100_000;
const NON_WAGE_WHOLE_DOLLAR_SUSPECT_CENTS = 10_000;

interface NonWageField {
  label: string;
  cents: number | undefined;
}

interface NonWageGroup {
  highMagnitude?: boolean;
  internalContradiction?: boolean;
  capitalLot?: boolean;
  alwaysSuspect?: boolean;
  raisesLotThreshold?: boolean;
  records: ReadonlyArray<ReadonlyArray<NonWageField>>;
}

function form8606Fields(prefix: string, form: Form8606Input | undefined): NonWageField[] {
  if (!form) return [];
  return [
    { label: `${prefix}.nondeductibleBasisCents`, cents: form.nondeductibleBasisCents },
    { label: `${prefix}.priorBasisCents`, cents: form.priorBasisCents },
    { label: `${prefix}.yearEndTraditionalIraValueCents`, cents: form.yearEndTraditionalIraValueCents },
    { label: `${prefix}.traditionalIraDistributionsCents`, cents: form.traditionalIraDistributionsCents },
    { label: `${prefix}.rothConversionCents`, cents: form.rothConversionCents },
  ];
}

function buildNonWageGroups(input: TaxReturnInput): NonWageGroup[] {
  const groups: NonWageGroup[] = [
    {
      highMagnitude: true,
      internalContradiction: true,
      records: input.form1099Rs.map((form, index) => [
        { label: `1099-R #${index + 1} box1GrossDistributionCents`, cents: form.box1GrossDistributionCents },
        { label: `1099-R #${index + 1} box2aTaxableAmountCents`, cents: form.box2aTaxableAmountCents },
      ]),
    },
    {
      highMagnitude: true,
      records: input.ssa1099s.map((form, index) => [
        { label: `SSA-1099 #${index + 1} box5NetBenefitsCents`, cents: form.box5NetBenefitsCents },
      ]),
    },
    {
      highMagnitude: true,
      records: (input.scheduleCBusinesses ?? []).map((business, index) => [
        { label: `scheduleCBusinesses #${index + 1} grossReceiptsCents`, cents: business.grossReceiptsCents },
      ]),
    },
    {
      highMagnitude: true,
      internalContradiction: true,
      records: (input.form1098s ?? []).map((form, index) => [
        { label: `1098 #${index + 1} box1MortgageInterestCents`, cents: form.box1MortgageInterestCents },
        { label: `1098 #${index + 1} box10PropertyTaxesCents`, cents: form.box10PropertyTaxesCents },
      ]),
    },
    {
      highMagnitude: true,
      records: input.scheduleA
        ? [
            [
              { label: "scheduleA.mortgageInterestCents", cents: input.scheduleA.mortgageInterestCents },
              { label: "scheduleA.stateAndLocalTaxesCents", cents: input.scheduleA.stateAndLocalTaxesCents },
              { label: "scheduleA.realEstateTaxesCents", cents: input.scheduleA.realEstateTaxesCents },
              { label: "scheduleA.charitableCashCents", cents: input.scheduleA.charitableCashCents },
            ],
          ]
        : [],
    },
    { highMagnitude: true, records: [[{ label: "itemizedDeductionsCents", cents: input.itemizedDeductionsCents }]] },
    {
      raisesLotThreshold: true,
      records: input.form1099Ints.map((form, index) => [
        { label: `1099-INT #${index + 1} box1InterestCents`, cents: form.box1InterestCents },
        { label: `1099-INT #${index + 1} box3UsTreasuryInterestCents`, cents: form.box3UsTreasuryInterestCents },
      ]),
    },
    {
      raisesLotThreshold: true,
      records: input.form1099Divs.map((form, index) => [
        { label: `1099-DIV #${index + 1} box1aOrdinaryDividendsCents`, cents: form.box1aOrdinaryDividendsCents },
        { label: `1099-DIV #${index + 1} usTreasuryDividendCents`, cents: form.usTreasuryDividendCents },
      ]),
    },
    {
      highMagnitude: true,
      raisesLotThreshold: true,
      records: input.form1099Necs.map((nec, index) => [
        { label: `1099-NEC #${index + 1} box1NonemployeeCompensationCents`, cents: nec.box1NonemployeeCompensationCents },
      ]),
    },
    {
      raisesLotThreshold: true,
      records: input.form1099Miscs.map((form, index) => [
        { label: `1099-MISC #${index + 1} box1RentsCents`, cents: form.box1RentsCents },
        { label: `1099-MISC #${index + 1} box2RoyaltiesCents`, cents: form.box2RoyaltiesCents },
        { label: `1099-MISC #${index + 1} box3OtherIncomeCents`, cents: form.box3OtherIncomeCents },
        { label: `1099-MISC #${index + 1} box5FishingBoatProceedsCents`, cents: form.box5FishingBoatProceedsCents },
        { label: `1099-MISC #${index + 1} box6MedicalHealthCarePaymentsCents`, cents: form.box6MedicalHealthCarePaymentsCents },
      ]),
    },
    {
      raisesLotThreshold: true,
      records: input.form1099Gs.map((form, index) => [
        { label: `1099-G #${index + 1} box1UnemploymentCents`, cents: form.box1UnemploymentCents },
      ]),
    },
    {
      raisesLotThreshold: true,
      records: input.form1099Ks.map((form, index) => [
        { label: `1099-K #${index + 1} box1aGrossAmountCents`, cents: form.box1aGrossAmountCents },
      ]),
    },
    {
      raisesLotThreshold: true,
      records: input.formW2Gs.map((form, index) => [
        { label: `W-2G #${index + 1} box1GrossWinningsCents`, cents: form.box1GrossWinningsCents },
      ]),
    },
    {
      capitalLot: true,
      records: input.capitalLots.map((lot, index) => [
        { label: `capitalLots #${index + 1} proceedsCents`, cents: lot.proceedsCents },
        { label: `capitalLots #${index + 1} costBasisCents`, cents: lot.costBasisCents },
      ]),
    },
    {
      highMagnitude: true,
      raisesLotThreshold: true,
      records: [
        [{ label: "scheduleCNetProfitCents", cents: input.scheduleCNetProfitCents }],
        [{ label: "spouseScheduleCNetProfitCents", cents: input.spouseScheduleCNetProfitCents }],
      ],
    },
    {
      raisesLotThreshold: true,
      records: [
        [
          { label: "scheduleEOrdinaryIncomeCents", cents: input.scheduleEOrdinaryIncomeCents },
          { label: "additionalIncomeCents", cents: input.additionalIncomeCents },
          { label: "gamblingWinningsCents", cents: input.gamblingWinningsCents },
        ],
      ],
    },
    {
      records: input.obbbDeductions
        ? [
            [
              { label: "obbbDeductions.qualifiedTipsCents", cents: input.obbbDeductions.qualifiedTipsCents },
              { label: "obbbDeductions.qualifiedOvertimeCents", cents: input.obbbDeductions.qualifiedOvertimeCents },
              { label: "obbbDeductions.primaryQualifiedOvertimeCents", cents: input.obbbDeductions.primaryQualifiedOvertimeCents },
              { label: "obbbDeductions.spouseQualifiedOvertimeCents", cents: input.obbbDeductions.spouseQualifiedOvertimeCents },
              { label: "obbbDeductions.qualifiedAutoLoanInterestCents", cents: input.obbbDeductions.qualifiedAutoLoanInterestCents },
              { label: "obbbDeductions.nonItemizerCharitableCashCents", cents: input.obbbDeductions.nonItemizerCharitableCashCents },
            ],
          ]
        : [],
    },
    {
      records: input.hsa
        ? [
            [
              { label: "hsa.directContributionsCents", cents: input.hsa.directContributionsCents },
              { label: "hsa.spouseDirectContributionsCents", cents: input.hsa.spouseDirectContributionsCents },
              { label: "hsa.priorYearExcessHsaCents", cents: input.hsa.priorYearExcessHsaCents },
              { label: "hsa.yearEndAccountValueCents", cents: input.hsa.yearEndAccountValueCents },
              { label: "hsa.spousePriorYearExcessHsaCents", cents: input.hsa.spousePriorYearExcessHsaCents },
              { label: "hsa.spouseYearEndAccountValueCents", cents: input.hsa.spouseYearEndAccountValueCents },
              { label: "hsa.primaryFamilyLimitCents", cents: input.hsa.primaryFamilyLimitCents },
              { label: "hsa.lastMonthRuleFailureCents", cents: input.hsa.lastMonthRuleFailureCents },
              { label: "hsa.qhfdFailureCents", cents: input.hsa.qhfdFailureCents },
              { label: "hsa.spouseLastMonthRuleFailureCents", cents: input.hsa.spouseLastMonthRuleFailureCents },
              { label: "hsa.spouseQhfdFailureCents", cents: input.hsa.spouseQhfdFailureCents },
            ],
          ]
        : [],
    },
    { records: input.form8606 ? [form8606Fields("form8606", input.form8606)] : [] },
    { records: input.spouseForm8606 ? [form8606Fields("spouseForm8606", input.spouseForm8606)] : [] },
    {
      alwaysSuspect: true,
      records: [
        [
          { label: "fedEstimatedPaymentsCents", cents: input.fedEstimatedPaymentsCents },
          { label: "ncEstimatedPaymentsCents", cents: input.ncEstimatedPaymentsCents },
          ...Object.entries(input.stateEstimatedPaymentsCents ?? {}).map(([state, cents]) => ({
            label: `stateEstimatedPaymentsCents.${state}`,
            cents,
          })),
        ],
      ],
    },
    {
      records: [
        [
          { label: "priorShortTermLossCarryforwardCents", cents: input.priorShortTermLossCarryforwardCents },
          { label: "priorLongTermLossCarryforwardCents", cents: input.priorLongTermLossCarryforwardCents },
          { label: "priorYearAmtCreditCents", cents: input.priorYearAmtCreditCents },
          { label: "priorForeignTaxCreditCarryforwardCents", cents: input.priorForeignTaxCreditCarryforwardCents },
          { label: "priorQbiLossCarryforwardCents", cents: input.priorQbiLossCarryforwardCents },
        ],
      ],
    },
  ];
  return groups;
}

function amountAtLeast(cents: number | undefined, thresholdCents: number): boolean {
  return cents !== undefined && Number.isSafeInteger(cents) && Math.abs(cents) >= thresholdCents;
}

function recordHasAmountAtLeast(record: readonly NonWageField[], thresholdCents: number): boolean {
  return record.some((field) => amountAtLeast(field.cents, thresholdCents));
}

function hasNonWageAmountAtLeast(groups: readonly NonWageGroup[], thresholdCents: number): boolean {
  return groups.some((group) => group.records.some((record) => recordHasAmountAtLeast(record, thresholdCents)));
}

function hasCentScaleAmount(input: TaxReturnInput, groups: readonly NonWageGroup[]): boolean {
  return (
    input.w2s.some(
      (w2) =>
        amountAtLeast(w2.box1WagesCents, WHOLE_DOLLAR_SUSPECT_CENTS) ||
        amountAtLeast(w2.box2FedWithheldCents, WHOLE_DOLLAR_SUSPECT_CENTS) ||
        amountAtLeast(w2.box3SsWagesCents, WHOLE_DOLLAR_SUSPECT_CENTS) ||
        amountAtLeast(w2.box5MedicareWagesCents, WHOLE_DOLLAR_SUSPECT_CENTS) ||
        amountAtLeast(w2.box16StateWagesCents, WHOLE_DOLLAR_SUSPECT_CENTS),
    ) || hasNonWageAmountAtLeast(groups, WHOLE_DOLLAR_SUSPECT_CENTS)
  );
}

export function unitSanityHints(input: TaxReturnInput): string[] {
  const nonWageGroups = buildNonWageGroups(input);
  const hasCentScale = hasCentScaleAmount(input, nonWageGroups);
  const hints: string[] = [];
  let flaggedCount = 0;
  const suspectWage = (cents: number) => Number.isSafeInteger(cents) && cents > 0 && cents < WHOLE_DOLLAR_SUSPECT_CENTS;
  const suspectNonWage = (cents: number) => Number.isSafeInteger(cents) && cents > 0 && cents < NON_WAGE_WHOLE_DOLLAR_SUSPECT_CENTS;
  const suspectUnderNonWageScale = (cents: number) => Number.isSafeInteger(cents) && cents > 0 && cents < NON_WAGE_CENT_SCALE_CENTS;
  const flag = (label: string, cents: number | undefined, predicate: (value: number) => boolean = suspectNonWage) => {
    if (cents === undefined || !predicate(cents)) return;
    flaggedCount += 1;
    if (hints.length < MAX_UNIT_HINTS) {
      hints.push(`${label} is ${formatUsd(cents)} — confirm amounts are in integer cents, not whole dollars`);
    }
  };
  const suspectW2Box1 = (w2: TaxReturnInput["w2s"][number]): boolean => {
    if (!suspectWage(w2.box1WagesCents)) return false;
    if (!hasCentScale) return true;
    const sameW2CentScale =
      w2.box2FedWithheldCents >= WHOLE_DOLLAR_SUSPECT_CENTS ||
      w2.box3SsWagesCents >= WHOLE_DOLLAR_SUSPECT_CENTS ||
      (w2.box5MedicareWagesCents ?? 0) >= WHOLE_DOLLAR_SUSPECT_CENTS ||
      (w2.box16StateWagesCents ?? 0) >= WHOLE_DOLLAR_SUSPECT_CENTS;
    return sameW2CentScale || w2.box1WagesCents < MIXED_RETURN_WAGE_SUSPECT_CENTS;
  };
  input.w2s.forEach((w2, index) => {
    if (!suspectW2Box1(w2)) return;
    flag(`W-2 #${index + 1} box1WagesCents`, w2.box1WagesCents, suspectWage);
    flag(`W-2 #${index + 1} box2FedWithheldCents`, w2.box2FedWithheldCents, suspectWage);
  });
  const wageFlagged = flaggedCount > 0;
  const highMagnitudePredicate = hasCentScale ? suspectNonWage : suspectUnderNonWageScale;
  for (const group of nonWageGroups) {
    if (group.alwaysSuspect) {
      for (const record of group.records) {
        for (const field of record) flag(field.label, field.cents);
      }
    }
    if (!group.highMagnitude) continue;
    for (const record of group.records) {
      if (!recordHasAmountAtLeast(record, NON_WAGE_CENT_SCALE_CENTS)) {
        for (const field of record) flag(field.label, field.cents, highMagnitudePredicate);
      } else if (group.internalContradiction && recordHasAmountAtLeast(record, WHOLE_DOLLAR_SUSPECT_CENTS)) {
        for (const field of record) flag(field.label, field.cents);
      }
    }
  }
  if (!hasCentScale && !hasNonWageAmountAtLeast(nonWageGroups, NON_WAGE_CENT_SCALE_CENTS)) {
    const capitalLotFields: NonWageField[] = [];
    let hasStrongDollarSignal = wageFlagged;
    for (const group of nonWageGroups) {
      const fields = group.records.flat();
      if (group.raisesLotThreshold || group.capitalLot) {
        hasStrongDollarSignal ||= fields.some((field) => field.cents !== undefined && suspectNonWage(field.cents));
      }
      if (group.capitalLot) capitalLotFields.push(...fields);
      else if (!group.highMagnitude && !group.alwaysSuspect) {
        for (const field of fields) flag(field.label, field.cents);
      }
    }
    const lotPredicate = hasStrongDollarSignal ? suspectUnderNonWageScale : suspectNonWage;
    for (const field of capitalLotFields) flag(field.label, field.cents, lotPredicate);
  }
  if (flaggedCount > 0) {
    hints.push(
      `Summary: ${flaggedCount} amount(s) look like whole dollars rather than integer cents — convert dollars to cents (e.g. $85,000 = 8500000) and confirm every flagged field.`,
    );
  }
  return hints;
}
