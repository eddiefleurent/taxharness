import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { roundToWholeDollarsCents, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { individualBreakAmounts } from "../../tax/index.js";
import { moFederalTaxDeductionLines, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { mo1040Names2026 } from "./mo-1040-field-names-2026.js";
import {
  otherStateCreditCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditCarryforwardCentsOf,
  type StateAmendmentFieldInput,
  stateAdditionsCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";

export const MO_MO1040_FIELDS = {
  federalAgiY: "line1-Y",
  federalAgiS: "line1-S",
  additionsY: "line2-Y",
  additionsS: "line2-S",
  totalIncomeY: "line3-Y",
  totalIncomeS: "line3-S",
  subtractionsY: "line4-Y",
  subtractionsS: "line4-S",
  moAgiY: "line5-Y",
  moAgiS: "line5-S",
  moAgiTotal: "line6",
  pctY: "line7-Y",
  pctS: "line7-S",
  pensionSsExemption: "line8",
  fedTaxFromReturn: "line9",
  fedOtherTax: "line10",
  fedTotalTax: "line11",
  fedTaxPct: "line12",
  fedTaxDeduction: "line13",
  standardOrItemized: "line14",
  hohQssExemption: "line15",
  longTermCare: "line16",
  healthCareMinistry: "line17",
  activeDutyMilitary: "line18",
  inactiveDutyMilitary: "line19",
  farmland: "line21",
  reserved22: "line22",
  reserved20: "line20",
  reserved23: "line23",
  fosterParent: "line24",
  totalDeductions: "line25",
  subtotal: "line26",
  allocatedY: "line27Y",
  allocatedS: "line27S",
  zoneModificationY: "line28Y",
  zoneModificationS: "line28S",
  taxableY: "line29Y",
  taxableS: "line29S",
  taxY: "line30Y",
  taxS: "line30S",
  residentCreditY: "line31Y",
  residentCreditS: "line31S",
  moPctY: "line32Y",
  moPctS: "line32S",
  balanceY: "line33Y",
  balanceS: "line33S",
  otherTaxesY: "line34Y",
  otherTaxesS: "line34S",
  subtotalTaxY: "line35Y",
  subtotalTaxS: "line35S",
  totalTax: "line36",
  withholding: "line37",
  estimatedPayments: "line38",
  nonresidentPartnerPayments: "line39",
  entertainerPayments: "line40",
  extensionPayments: "line41",
  miscCredits: "line42",
  propertyTaxCredit: "line43",
  workingFamilyCredit: "line44",
  totalPayments: "line45",
  originalPayments: "line46",
  originalOverpayment: "line47",
  amendedTotalPayments: "line48",
  overpayment: "line49",
  appliedToNextYear: "line50",
  contributionsTotal: "line51",
  mostDeposit: "line52",
  refund: "line53",
  underpayment: "line54",
  estimatedPenalty: "line55",
  amountDue: "line56",
  singleCheckbox: "c.single",
  marriedCombinedCheckbox: "c.married",
  marriedSeparateCheckbox: "c.marrfilingsep",
  headCheckbox: "c.headofhousehold",
  qssCheckbox: "c.widower",
  age62SelfCheckbox: "62-Y",
  age62SpouseCheckbox: "62-S",
  age65SelfCheckbox: "65-Y",
  age65SpouseCheckbox: "65-S",
  blindSelfCheckbox: "blind-Y",
  blindSpouseCheckbox: "blind-S",
  disabledSelfCheckbox: "disabled-Y",
  disabledSpouseCheckbox: "disabled-S",
  nonobligatedSelfCheckbox: "nonobl-Y",
  nonobligatedSpouseCheckbox: "nonoblig-S",
  amendedCheckbox: "amended",
  amendedReasonText: "amendedTXT",
} as const;

export function mo1040FieldsForYear(taxYear?: number) {
  const names2026 = mo1040Names2026 satisfies Record<
    Exclude<keyof typeof MO_MO1040_FIELDS, "reserved20" | "reserved22" | "reserved23" | "amendedReasonText">,
    string
  >;
  return taxYear === 2026 ? names2026 : MO_MO1040_FIELDS;
}

const olderMo1040Names: Readonly<Partial<Record<string, string>>> = MO_MO1040_FIELDS;
const mo1040Renames2026 = new Map(Object.entries(mo1040Names2026).map(([key, field]) => [olderMo1040Names[key], field]));

export function mo1040FieldForYear(field: string, taxYear?: number): string {
  return taxYear === 2026 ? (mo1040Renames2026.get(field) ?? field) : field;
}

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
const isQss = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true;

function pairs(list: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of list) text[field] = w(cents);
  return text;
}

const MO_FEDERAL_TAX_PERCENTS = [
  [2_500_000, "35"],
  [5_000_000, "25"],
  [10_000_000, "15"],
  [12_500_000, "5"],
] as const;

export function moFederalTaxPercent(moAgiCents: number): string {
  return MO_FEDERAL_TAX_PERCENTS.find(([ceilingCents]) => moAgiCents <= ceilingCents)?.[1] ?? "0";
}

export function mapMoMo1040Fields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  _residency?: unknown,
  amendment?: StateAmendmentFieldInput,
): FormFieldValues {
  const F = mo1040FieldsForYear(input.taxYear);
  const joint = isJoint(input);
  const fedAgi = r.federal.agiCents;
  const treasury = lineOf(s, "2");
  const refund = lineOf(s, "REFUND-SUB");
  const capGain = lineOf(s, "2b");
  const engineDeduction = lineOf(s, "3");
  const fedDeduction = lineOf(s, "13");
  const taxBeforeCredits = lineOf(s, "7");
  const wftc = s.lines.find((row) => row.line === "8" && row.label.includes("Working Family"))?.amountCents ?? 0;
  const ostc = otherStateCreditCentsOf(s);
  const additions = stateAdditionsCentsOf(s);
  const ptetCredit = ptetCreditAppliedCentsOf(s);
  const totalIncomeY = sumSafeCents([fedAgi, additions]);
  const hohQssExemption = input.filingStatus === "hoh" || isQss(input) ? 140_000 : 0;
  const standardOrItemized = Math.max(0, sumSafeCents([engineDeduction, -hohQssExemption]));
  const moAgiBeforeExemptions = Math.max(0, sumSafeCents([totalIncomeY, -treasury, -refund, -capGain]));
  const pensionSsExemption = Math.max(
    0,
    sumSafeCents([moAgiBeforeExemptions, -s.taxableIncomeCents, -fedDeduction, -standardOrItemized, -hohQssExemption]),
  );
  const totalDeductions = sumSafeCents([pensionSsExemption, fedDeduction, standardOrItemized, hohQssExemption]);
  const subtotal = Math.max(0, sumSafeCents([moAgiBeforeExemptions, -totalDeductions]));
  const balance = Math.max(0, sumSafeCents([taxBeforeCredits, -ostc]));
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents, ptetCredit, wftc]);
  const isAmended = amendment?.isAmended === true;
  const priorPaidCents = isAmended ? amendment.priorPaidCents : 0;
  const priorOverpaymentCents = isAmended ? amendment.priorOverpaymentCents : 0;
  const amendedTotalPayments = isAmended ? sumSafeCents([totalPayments, priorPaidCents, -priorOverpaymentCents]) : 0;
  const settlementOverpayment = isAmended ? Math.max(0, sumSafeCents([amendedTotalPayments, -balance])) : s.refundCents;
  const settlementUnderpayment = isAmended ? Math.max(0, sumSafeCents([balance, -amendedTotalPayments])) : s.amountOwedCents;
  const fedLine22 = Math.max(
    0,
    sumSafeCents([
      r.federal.totalTaxCents,
      -r.federal.seTaxCents,
      -r.federal.niitCents,
      -r.federal.additionalMedicareTaxCents,
      -r.federal.earlyDistributionPenaltyCents,
      -(r.federal.form5329?.totalPartThreeTaxCents ?? 0),
      -(r.federal.form5329?.totalPartFourTaxCents ?? 0),
      -(r.federal.form5329?.totalPartNineTaxCents ?? 0),
      -(r.federal.hsa?.additionalTaxesCents ?? 0),
      -r.federal.otherTaxesCents,
    ]),
  );
  const { line9Cents, line10Cents } = moFederalTaxDeductionLines(
    {
      federalIncomeTaxAfterCreditsCents: fedLine22,
      earnedIncomeCreditCents: r.federal.earnedIncomeCreditCents,
      educationRefundableCreditCents: r.federal.educationRefundableCreditCents,
      adoptionRefundableCreditCents: individualBreakAmounts(r.federal.individualBreaks).adoptionRefundableCreditCents,
      netPremiumTaxCreditCents: r.federal.netPremiumTaxCreditCents,
      schedule2Line5TaxCents: sumSafeCents([r.federal.earlyDistributionPenaltyCents, r.federal.form1099Q?.totalAdditionalTaxCents ?? 0]),
      schedule2Line8TaxCents: sumSafeCents([
        r.federal.earlyDistributionPenaltyCents,
        r.federal.form5329?.totalPartThreeTaxCents ?? 0,
        r.federal.form5329?.totalPartFourTaxCents ?? 0,
        r.federal.form5329?.totalPartNineTaxCents ?? 0,
        r.federal.hsa?.primary.excessContributionExciseCents ?? 0,
        r.federal.hsa?.spouse?.excessContributionExciseCents ?? 0,
        r.federal.form1099Q?.totalAdditionalTaxCents ?? 0,
      ]),
      foreignTaxCreditCents: r.federal.foreignTaxCreditCents,
    },
    input.taxYear,
  );
  const fedTax = roundToWholeDollarsCents(line9Cents);
  const fedOtherTax = roundToWholeDollarsCents(line10Cents);
  const fedTaxTotal = Math.max(0, sumSafeCents([fedTax, fedOtherTax]));
  const warnings: string[] = [];
  if (pensionSsExemption > 0) {
    warnings.push(
      "MO_PENSION_SS_BUNDLED: Pension and Social Security exemption amounts are combined on Line 8 of this PDF export so Line 29 equals Missouri taxable income; verify Form MO-A Part 3 before filing.",
    );
  }
  if (treasury > 0 || refund > 0 || capGain > 0) {
    warnings.push(
      "MO_SUBTRACTIONS_BUNDLED: U.S. Treasury interest, state tax refund, and capital gain subtractions are combined on Line 4 of this PDF export; verify Form MO-A Part 1 before filing.",
    );
  }
  if (wftc > 0) {
    warnings.push(
      "MO_WFTC_IN_PAYMENTS: The Missouri Working Family Tax Credit is entered on Line 44 of this PDF export (in total payments) rather than as a reduction of Line 36 total tax; attach Form MO-WFTC before filing.",
    );
  }
  if (input.filingStatus === "mfj") {
    warnings.push(
      "MO_COMBINED_SPLIT_NOT_SET: Missouri combined-filer yourself/spouse columns on this PDF export show the combined amounts in the yourself column; verify Lines 1-5 and 27-35 column allocation before filing.",
    );
  }
  const moPtetCf = ptetCreditCarryforwardCentsOf(s);
  if (moPtetCf > 0) warnings.push(`MO_PTET_CARRYFORWARD: $${w(moPtetCf)} unused Missouri PTET credit (Form MO-TC) carries forward.`);
  const text = pairs([
    [F.federalAgiY, fedAgi],
    [F.federalAgiS, 0],
    [F.additionsY, additions],
    [F.additionsS, 0],
    [F.totalIncomeY, totalIncomeY],
    [F.totalIncomeS, 0],
    [F.subtractionsY, sumSafeCents([treasury, refund, capGain])],
    [F.subtractionsS, 0],
    [F.moAgiY, moAgiBeforeExemptions],
    [F.moAgiS, 0],
    [F.moAgiTotal, moAgiBeforeExemptions],
    [F.pensionSsExemption, pensionSsExemption],
    [F.fedTaxFromReturn, fedTax],
    [F.fedOtherTax, fedOtherTax],
    [F.fedTotalTax, fedTaxTotal],
    [F.fedTaxDeduction, fedDeduction],
    [F.standardOrItemized, standardOrItemized],
    [F.hohQssExemption, hohQssExemption],
    [F.longTermCare, 0],
    [F.healthCareMinistry, 0],
    [F.activeDutyMilitary, 0],
    [F.inactiveDutyMilitary, 0],
    ...("reserved20" in F ? ([[F.reserved20, 0]] as const) : []),
    [F.farmland, 0],
    ...("reserved22" in F
      ? ([
          [F.reserved22, 0],
          [F.reserved23, 0],
        ] as const)
      : []),
    [F.fosterParent, 0],
    [F.totalDeductions, totalDeductions],
    [F.subtotal, subtotal],
    [F.allocatedY, subtotal],
    [F.allocatedS, 0],
    [F.zoneModificationY, 0],
    [F.zoneModificationS, 0],
    [F.taxableY, s.taxableIncomeCents],
    [F.taxableS, 0],
    [F.taxY, taxBeforeCredits],
    [F.taxS, 0],
    [F.residentCreditY, ostc],
    [F.residentCreditS, 0],
    [F.balanceY, balance],
    [F.balanceS, 0],
    [F.otherTaxesY, 0],
    [F.otherTaxesS, 0],
    [F.subtotalTaxY, balance],
    [F.subtotalTaxS, 0],
    [F.totalTax, balance],
    [F.withholding, withholding],
    [F.estimatedPayments, s.estimatedPaymentsCents],
    [F.nonresidentPartnerPayments, 0],
    [F.entertainerPayments, 0],
    [F.extensionPayments, 0],
    [F.miscCredits, ptetCredit],
    [F.propertyTaxCredit, 0],
    [F.workingFamilyCredit, wftc],
    [F.totalPayments, totalPayments],
    [F.originalPayments, priorPaidCents],
    [F.originalOverpayment, priorOverpaymentCents],
    [F.amendedTotalPayments, amendedTotalPayments],
    [F.overpayment, settlementOverpayment],
    [F.appliedToNextYear, 0],
    [F.contributionsTotal, 0],
    [F.mostDeposit, 0],
    [F.refund, settlementOverpayment],
    [F.underpayment, settlementUnderpayment],
    [F.estimatedPenalty, 0],
    [F.amountDue, settlementUnderpayment],
  ]);
  text[F.pctY] = "100";
  text[F.pctS] = "0";
  text[F.fedTaxPct] = moFederalTaxPercent(moAgiBeforeExemptions);
  text[F.moPctY] = "100";
  text[F.moPctS] = "100";
  if (isAmended && amendment.explanation) {
    if ("amendedReasonText" in F) text[F.amendedReasonText] = amendment.explanation.slice(0, 120);
    else warnings.push("The 2026 MO-1040 has no fillable amendment explanation field; include the explanation separately.");
  }
  return {
    text,
    checkboxes: {
      [F.singleCheckbox]: input.filingStatus === "single",
      [F.marriedCombinedCheckbox]: joint,
      [F.marriedSeparateCheckbox]: input.filingStatus === "mfs",
      [F.headCheckbox]: input.filingStatus === "hoh",
      [F.qssCheckbox]: isQss(input),
      [F.age62SelfCheckbox]: isPrimaryAtLeastAge(input, 62) && !isPrimaryAtLeastAge(input, 65),
      [F.age62SpouseCheckbox]: joint && isSpouseAtLeastAge(input, 62) && !isSpouseAtLeastAge(input, 65),
      [F.age65SelfCheckbox]: isPrimaryAtLeastAge(input, 65),
      [F.age65SpouseCheckbox]: joint && isSpouseAtLeastAge(input, 65),
      [F.blindSelfCheckbox]: input.primaryBlind === true,
      [F.blindSpouseCheckbox]: joint && input.spouseBlind === true,
      [F.disabledSelfCheckbox]: false,
      [F.disabledSpouseCheckbox]: false,
      [F.nonobligatedSelfCheckbox]: false,
      [F.nonobligatedSpouseCheckbox]: false,
      ...(isAmended ? { [F.amendedCheckbox]: true } : {}),
    },
    warnings,
  };
}
