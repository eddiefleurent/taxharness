import { sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import { caStatedWagesCents } from "../../tax/states/client.js";
import { type CaDependentIdentitySlot, caDependentIdentityRows } from "./ca-dependent-rows.js";
import { splitRatio4, stateLineCents, wholeDollarDigits } from "./state-field-map-kit.js";

const CA_540NR_LINE_FIELDS = {
  exemptionAmount: "540NR_form_2003",
  caWages: "540NR_form_2004",
  subtractions: "540NR_form_2006",
  afterSubtractions: "540NR_form_2007",
  additions: "540NR_form_2008",
  allSourceAgi: "540NR_form_2009",
  deduction: "540NR_form_2010",
  allSourceTax: "540NR_form_2016",
  caAgi: "540NR_form_2017",
  taxRateWhole: "540NR_form_2019",
  taxRateFrac: "540NR_form_2020",
  caTaxBeforeExemptions: "540NR_form_2021",
  proratedExemptions: "540NR_form_2024",
  regularTaxBeforeCredits: "540NR_form_2025",
  taxLine42: "540NR_form_2029",
  amt: "540NR_form_3011",
  bhstSurtax: "540NR_form_3012",
  otherTaxes: "540NR_form_3013",
  calEitc: "540NR_form_3019",
  yctc: "540NR_form_3020",
} as const;

export const CA_540NR_FIELDS = {
  ...CA_540NR_LINE_FIELDS,
  federalAgi: "540NR_form_2005",
  totalTaxableIncome: "540NR_form_2011",
  caTaxableIncome: "540NR_form_2018",
  ratioWhole: "540NR_form_2022",
  ratioFrac: "540NR_form_2023",
  cdccCredit: "540NR_form_2030",
  line58CreditName: "540NR_form_3001",
  line58CreditCode: "540NR_form_3002",
  line58CreditAmount: "540NR_form_3003",
  line59CreditName: "540NR_form_3004",
  line59CreditCode: "540NR_form_3005",
  line59CreditAmount: "540NR_form_3006",
  rentersCredit: "540NR_form_3008",
  totalCredits: "540NR_form_3009",
  taxAfterCredits: "540NR_form_3010",
  totalTax: "540NR_form_3014",
  withholding: "540NR_form_3015",
  estimatedPayments: "540NR_form_3016",
  totalPayments: "540NR_form_3022",
  overpayment: "540NR_form_3027",
  taxDue: "540NR_form_4003",
  amountOwed: "540NR_form_5001",
  refund: "540NR_form_5007",
  dependent1FirstName: "540NR_form_1040",
  dependent1LastName: "540NR_form_1041",
  dependent1Ssn: "540NR_form_1042",
  dependent1Relationship: "540NR_form_1043",
  dependent2FirstName: "540NR_form_1044",
  dependent2LastName: "540NR_form_1045",
  dependent2Ssn: "540NR_form_1046",
  dependent2Relationship: "540NR_form_1047",
  dependent3FirstName: "540NR_form_1048",
  dependent3LastName: "540NR_form_1049",
  dependent3Ssn: "540NR_form_1050",
  dependent3Relationship: "540NR_form_1051",
} as const;

const CA_540NR_DEPENDENT_SLOTS: readonly CaDependentIdentitySlot[] = [
  [
    CA_540NR_FIELDS.dependent1FirstName,
    CA_540NR_FIELDS.dependent1LastName,
    CA_540NR_FIELDS.dependent1Ssn,
    CA_540NR_FIELDS.dependent1Relationship,
  ],
  [
    CA_540NR_FIELDS.dependent2FirstName,
    CA_540NR_FIELDS.dependent2LastName,
    CA_540NR_FIELDS.dependent2Ssn,
    CA_540NR_FIELDS.dependent2Relationship,
  ],
  [
    CA_540NR_FIELDS.dependent3FirstName,
    CA_540NR_FIELDS.dependent3LastName,
    CA_540NR_FIELDS.dependent3Ssn,
    CA_540NR_FIELDS.dependent3Relationship,
  ],
];

export function ca540NrExemptionRatio(s: StateReturnResult): number | undefined {
  const worldwideTaxableCents = stateLineCents(s, "19");
  const caTaxableCents = stateLineCents(s, "35");
  if (worldwideTaxableCents === undefined || caTaxableCents === undefined) return undefined;
  return worldwideTaxableCents > 0 ? caTaxableCents / worldwideTaxableCents : 0;
}

export function ca540NrDependentWarnings(input: TaxReturnInputDraft): string[] {
  return caDependentIdentityRows(input, CA_540NR_DEPENDENT_SLOTS).warnings;
}

export function ca540NrLinePairs(input: TaxReturnInputDraft, s: StateReturnResult): Array<readonly [string, string]> {
  const F = CA_540NR_LINE_FIELDS;
  const worldwideTaxCents = stateLineCents(s, "31");
  const allSourceAgiCents = stateLineCents(s, "17");
  if (worldwideTaxCents === undefined || allSourceAgiCents === undefined) return [];
  const line = (id: string): number => stateLineCents(s, id) ?? 0;
  const w = wholeDollarDigits;
  const { includesSpouseWages } = taxParamsFor(input.taxYear, input.filingStatus ?? "mfj", input.qualifyingSurvivingSpouse === true);
  const caWagesCents = caStatedWagesCents((input.w2s ?? []).filter((w2) => includesSpouseWages || w2.owner !== "spouse"));
  const beforeCreditsCents = Math.max(0, sumSafeCents([line("37"), -line("39")]));
  const worldwideTaxableCents = line("19");
  const [rateWhole, rateFrac] = splitRatio4(worldwideTaxableCents > 0 ? worldwideTaxCents / worldwideTaxableCents : 0);
  const optional: ReadonlyArray<readonly [string, number]> = [
    [F.amt, line("NR AMT")],
    [F.bhstSurtax, line("72")],
    [F.otherTaxes, line("NR EARLY")],
    [F.calEitc, line("85")],
    [F.yctc, line("86")],
  ];
  return [
    ...caDependentIdentityRows(input, CA_540NR_DEPENDENT_SLOTS).pairs,
    [F.exemptionAmount, w(line("11"))],
    [F.caWages, w(caWagesCents)],
    [F.subtractions, w(line("14"))],
    [F.afterSubtractions, w(sumSafeCents([allSourceAgiCents, -line("16")]))],
    [F.additions, w(line("16"))],
    [F.allSourceAgi, w(allSourceAgiCents)],
    [F.deduction, w(line("18"))],
    [F.allSourceTax, w(worldwideTaxCents)],
    [F.caAgi, w(line("32"))],
    [F.taxRateWhole, rateWhole],
    [F.taxRateFrac, rateFrac],
    [F.caTaxBeforeExemptions, w(line("37"))],
    [F.proratedExemptions, w(line("39"))],
    [F.regularTaxBeforeCredits, w(beforeCreditsCents)],
    [F.taxLine42, w(beforeCreditsCents)],
    ...optional.filter(([, amountCents]) => amountCents > 0).map(([field, amountCents]) => [field, w(amountCents)] as const),
  ];
}
