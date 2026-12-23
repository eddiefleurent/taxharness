import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { AmendmentReport, StateAmendmentReport } from "../../tax/index.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { nyUsesItemized, type ResolvedFilingStatus, resolveCheckboxStatus } from "../states/state-checkbox-maps.js";
import { otherStateCreditCentsOf, stateLineCents, wholeDollarDigits } from "../states/state-field-map-kit.js";

export const NY_IT201X_FIELDS = {
  federalAgi: "nys 19 dollars",
  nyAgi: "nys 33 dollars",
  taxableIncome: "38 dollars",
  nyTax: "39 dollars",
  nyHouseholdCredit: "40 dollars",
  nyResidentCredit: "41 dollars",
  nyTotalNonrefundableCredits: "43 dollars",
  nyTaxAfterCredits: "44 dollars",
  totalNyTax: "46 dollars",
  nycTaxableIncome: "47 dollars",
  nycResidentTax: "47a dollars",
  nycHouseholdCredit: "48 dollars",
  nycTaxAfterHousehold: "49 dollars",
  nycPartYearTax: "50 dollars",
  nycTaxBeforeCredits: "52 dollars",
  nycNetTax: "54 dollars",
  mctmtZone1Base: "54a dollars",
  mctmtZone2Base: "54b dollars",
  mctmtZone1Tax: "54c dollars",
  mctmtZone2Tax: "54d dollars",
  mctmtTotal: "54e dollars",
  yonkersResidentSurcharge: "55 dollars",
  yonkersPartYearSurcharge: "57 dollars",
  totalLocalTaxes: "58 dollars",
  useTax: "59 dollars",
  totalTaxes: "61 dollars",
  totalTaxesLine62: "62 dollars",
  esccCredit: "63 dollars",
  cdccCredit: "63a dollars",
  nyEic: "64 dollars",
  realPropertyTaxCredit: "66 dollars",
  tuitionCredit: "67 dollars",
  nycSchoolCreditFixed: "68 dollars",
  nycSchoolCreditRateReduction: "69 dollars",
  nycEic: "70 dollars",
  otherRefundableCredits: "71 dollars",
  nyWithheld: "72 dollars",
  nycWithheld: "73 dollars",
  yonkersWithheld: "74 dollars",
  estimatedPayments: "75 dollars",
  priorPaid: "76 dollars",
  totalPayments: "77 dollars",
  priorOverpayment: "78 dollars",
  netPayments: "79 dollars",
  refund: "80 dollars",
  amountOwed: "81 dollars",
  explanation: "83k explain",
  filingStatus: "Filing Status",
  federalItemized: "Itemized",
  dependent: "Dependent",
  amendedFederal: "Amended",
  deductionType: "deduction type",
  reasonOther: "ln83k",
} as const;

const NY_IT201X_FILING_STATUS: Record<ResolvedFilingStatus, string> = {
  single: "1#20Single",
  mfj: "2#20Married#20Filing#20Joint#20Return#20#28enter#20spouse#90s#20social#20security#20number#20above#29",
  mfs: "3#20Married#20Filing#20Seperate#20Return#20#28enter#20spouse#90s#20social#20security#20number#20above#29",
  hoh: "Head#20of#20Household#20#28with#20qualifying#20person#29",
  qss: "Qualifying#20widow#28er#29#20with#20dependent#20child",
};

const NY_IT201X_EXPLANATION_MAX_LEN = 60;
const w = wholeDollarDigits;

function putPositive(text: Record<string, string>, field: string, cents: number | undefined): void {
  if (cents !== undefined && cents > 0) text[field] = w(cents);
}

function putDefined(text: Record<string, string>, field: string, cents: number | undefined): void {
  if (cents !== undefined) text[field] = w(cents);
}

export function mapNyIt201XFields(
  input: TaxReturnInputDraft,
  afterState: StateReturnResult,
  after: TaxCalculationResult,
  stateReport: StateAmendmentReport,
  report: AmendmentReport,
): FormFieldValues {
  const F = NY_IT201X_FIELDS;
  const settlement = stateReport.settlement;
  const fedAgi = after.federal.agiCents;
  const nyAgi = stateLineCents(afterState, "33") ?? fedAgi;
  const totalTax = afterState.totalTaxCents;
  const useTax = stateLineCents(afterState, "59") ?? 0;
  const localTax = stateLineCents(afterState, "58") ?? afterState.localTaxCents ?? 0;
  const otherStateCredit = otherStateCreditCentsOf(afterState);
  const householdCredit = stateLineCents(afterState, "40") ?? 0;
  const totalNonrefCredits = sumSafeCents([householdCredit, otherStateCredit]);
  const nysTaxNet =
    stateLineCents(afterState, "46") !== undefined
      ? Math.max(0, sumSafeCents([stateLineCents(afterState, "46") ?? 0, -otherStateCredit]))
      : Math.max(0, sumSafeCents([totalTax, -localTax, -useTax]));
  const nysTaxBeforeCredits = stateLineCents(afterState, "39") ?? sumSafeCents([nysTaxNet, totalNonrefCredits]);
  const nyWithheld = afterState.withholdingCents;
  const nycWithheld = stateLineCents(afterState, "73") ?? afterState.localWithholdingCents ?? 0;
  const yonkersWithheld = stateLineCents(afterState, "74") ?? 0;
  const estimated = afterState.estimatedPaymentsCents;
  const priorPaid = settlement?.priorPaidCents ?? 0;
  const priorOverpayment = settlement?.priorOverpaymentCents ?? 0;

  const escc = stateLineCents(afterState, "63") ?? 0;
  const cdcc = stateLineCents(afterState, "64") ?? 0;
  const nyEic = stateLineCents(afterState, "65") ?? 0;
  const realProp = stateLineCents(afterState, "67") ?? 0;
  const tuition = stateLineCents(afterState, "68") ?? 0;
  const nycSchoolFixed = stateLineCents(afterState, "69") ?? 0;
  const nycSchoolRate = stateLineCents(afterState, "69a") ?? 0;
  const nycEic = stateLineCents(afterState, "70") ?? 0;
  const explicitOtherRef = stateLineCents(afterState, "71") ?? 0;
  const itemizedRefCredits = sumSafeCents([escc, cdcc, nyEic, realProp, tuition, nycSchoolFixed, nycSchoolRate, nycEic, explicitOtherRef]);
  const totalRefCredits = afterState.refundableCreditsCents ?? itemizedRefCredits;
  const otherRefCredits = sumSafeCents([explicitOtherRef, Math.max(0, sumSafeCents([totalRefCredits, -itemizedRefCredits]))]);

  const totalPayments = sumSafeCents([
    settlement?.correctedPaymentsCents ?? sumSafeCents([nyWithheld, nycWithheld, yonkersWithheld, estimated, totalRefCredits]),
    priorPaid,
  ]);
  const netPayments = sumSafeCents([totalPayments, -priorOverpayment]);
  const refund = settlement?.additionalRefundCents ?? Math.max(0, sumSafeCents([netPayments, -totalTax]));
  const amountOwed = settlement?.additionalOwedCents ?? Math.max(0, sumSafeCents([totalTax, -netPayments]));

  const text: Record<string, string> = {
    [F.federalAgi]: w(fedAgi),
    [F.nyAgi]: w(nyAgi),
    [F.taxableIncome]: w(afterState.taxableIncomeCents),
    [F.nyTax]: w(nysTaxBeforeCredits),
    [F.nyTaxAfterCredits]: w(Math.max(0, sumSafeCents([nysTaxBeforeCredits, -totalNonrefCredits]))),
    [F.totalNyTax]: w(nysTaxNet),
    [F.useTax]: w(useTax),
    [F.totalTaxes]: w(totalTax),
    [F.totalTaxesLine62]: w(totalTax),
    [F.nyWithheld]: w(nyWithheld),
    [F.nycWithheld]: w(nycWithheld),
    [F.estimatedPayments]: w(estimated),
    [F.priorPaid]: w(priorPaid),
    [F.totalPayments]: w(totalPayments),
    [F.priorOverpayment]: w(priorOverpayment),
    [F.netPayments]: w(netPayments),
    [F.refund]: w(refund),
    [F.amountOwed]: w(amountOwed),
    [F.explanation]: report.explanation.length > NY_IT201X_EXPLANATION_MAX_LEN ? "See attached statement" : report.explanation,
  };

  if (totalNonrefCredits > 0) {
    putPositive(text, F.nyHouseholdCredit, householdCredit);
    putPositive(text, F.nyResidentCredit, otherStateCredit);
    text[F.nyTotalNonrefundableCredits] = w(totalNonrefCredits);
    text[F.nyTaxAfterCredits] = w(Math.max(0, sumSafeCents([nysTaxBeforeCredits, -totalNonrefCredits])));
  }

  const nycLine47 = afterState.lines.find((row) => row.line === "47");
  if (nycLine47) {
    if (nycLine47.label.includes("part-year")) {
      putDefined(text, F.nycPartYearTax, stateLineCents(afterState, "54"));
      putDefined(text, F.nycTaxBeforeCredits, stateLineCents(afterState, "52"));
      putDefined(text, F.nycNetTax, stateLineCents(afterState, "54"));
    } else {
      putDefined(text, F.nycTaxableIncome, nycLine47.amountCents);
      putDefined(text, F.nycResidentTax, stateLineCents(afterState, "47a"));
      putPositive(text, F.nycHouseholdCredit, stateLineCents(afterState, "48"));
      putDefined(text, F.nycTaxAfterHousehold, stateLineCents(afterState, "49"));
      putDefined(text, F.nycTaxBeforeCredits, stateLineCents(afterState, "52"));
      putDefined(text, F.nycNetTax, stateLineCents(afterState, "54"));
    }
  }
  const mctmtBase = stateLineCents(afterState, "54a");
  const mctmtTaxLine = afterState.lines.find((row) => row.line === "54b");
  if (mctmtBase !== undefined && mctmtTaxLine && mctmtTaxLine.amountCents > 0) {
    const isZone2 = mctmtTaxLine.label.includes("Zone 2");
    text[isZone2 ? F.mctmtZone2Base : F.mctmtZone1Base] = w(mctmtBase);
    text[isZone2 ? F.mctmtZone2Tax : F.mctmtZone1Tax] = w(mctmtTaxLine.amountCents);
    text[F.mctmtTotal] = w(mctmtTaxLine.amountCents);
  }
  const yonkersLine55 = afterState.lines.find((row) => row.line === "55");
  if (yonkersLine55) {
    putDefined(
      text,
      yonkersLine55.label.includes("part-year") ? F.yonkersPartYearSurcharge : F.yonkersResidentSurcharge,
      yonkersLine55.amountCents,
    );
  }
  putPositive(text, F.totalLocalTaxes, localTax);
  putPositive(text, F.yonkersWithheld, yonkersWithheld);
  putPositive(text, F.esccCredit, escc);
  putPositive(text, F.cdccCredit, cdcc);
  putPositive(text, F.nyEic, nyEic);
  putPositive(text, F.realPropertyTaxCredit, realProp);
  putPositive(text, F.tuitionCredit, tuition);
  putPositive(text, F.nycSchoolCreditFixed, nycSchoolFixed);
  putPositive(text, F.nycSchoolCreditRateReduction, nycSchoolRate);
  putPositive(text, F.nycEic, nycEic);
  putPositive(text, F.otherRefundableCredits, otherRefCredits);

  const federalChanged = report.rows.some((row) => row.changeCents !== 0);
  const checkboxes: Record<string, boolean | string> = {
    [F.filingStatus]: NY_IT201X_FILING_STATUS[resolveCheckboxStatus(input)],
    [F.federalItemized]: after.federal.deductionUsed === "itemized" ? "yes" : "no",
    [F.dependent]: input.primaryClaimable === true ? "yes" : "no",
    [F.amendedFederal]: federalChanged ? "yes" : "no",
    [F.deductionType]: nyUsesItemized(input, afterState, after) ? "itemized" : "standard",
    [F.reasonOther]: true,
  };

  return { text, checkboxes, warnings: [] };
}
