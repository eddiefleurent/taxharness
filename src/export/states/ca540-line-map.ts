import { d } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import { CA_YEARS } from "../../tax/states/client.js";
import { type CaDependentIdentitySlot, caDependentIdentityRows } from "./ca-dependent-rows.js";
import { ca540ExportAmounts, ptetCreditAppliedCentsOf, stateLineCents, wholeDollarDigits } from "./state-field-map-kit.js";

export const CA_540_LINE_FIELDS = {
  personalCount: "540_form_1041",
  personalAmount: "540_form_1042",
  blindCount: "540_form_1043",
  blindAmount: "540_form_1044",
  seniorCount: "540_form_1045",
  seniorAmount: "540_form_1046",
  dependentCount: "540_form_2015",
  dependentAmount: "540_form_2016",
  exemptionAmount: "540_form_2017",
  stateWages: "540_form_2018",
  subtractions: "540_form_2020",
  scheduleCaAgi: "540_form_2021",
  additions: "540_form_2022",
  caAgi: "540_form_2023",
  deduction: "540_form_2024",
  tax: "540_form_2030",
  exemptionCredits: "540_form_2031",
  taxAfterExemptions: "540_form_2032",
  taxLine35: "540_form_2036",
  cdccCredit: "540_form_2037",
  line43CreditName: "540_form_2038",
  line43CreditCode: "540_form_2039",
  line43CreditAmount: "540_form_2040",
  line44CreditName: "540_form_2041",
  line44CreditCode: "540_form_2042",
  line44CreditAmount: "540_form_2043",
  rentersCredit: "540_form_3004",
  totalCredits: "540_form_3005",
  taxAfterCredits: "540_form_3006",
  amt: "540_form_3007",
  bhstSurtax: "540_form_3008",
  otherTaxes: "540_form_3009",
  overpaidAvailable: "540_form_4004",
  totalAmountDue: "540_form_5006",
  dependent1FirstName: "540_form_2003",
  dependent1LastName: "540_form_2004",
  dependent1Ssn: "540_form_2005",
  dependent1Relationship: "540_form_2006",
  dependent2FirstName: "540_form_2007",
  dependent2LastName: "540_form_2008",
  dependent2Ssn: "540_form_2009",
  dependent2Relationship: "540_form_2010",
  dependent3FirstName: "540_form_2011",
  dependent3LastName: "540_form_2012",
  dependent3Ssn: "540_form_2013",
  dependent3Relationship: "540_form_2014",
} as const;

const CA_540_DEPENDENT_SLOTS: readonly CaDependentIdentitySlot[] = [
  [
    CA_540_LINE_FIELDS.dependent1FirstName,
    CA_540_LINE_FIELDS.dependent1LastName,
    CA_540_LINE_FIELDS.dependent1Ssn,
    CA_540_LINE_FIELDS.dependent1Relationship,
  ],
  [
    CA_540_LINE_FIELDS.dependent2FirstName,
    CA_540_LINE_FIELDS.dependent2LastName,
    CA_540_LINE_FIELDS.dependent2Ssn,
    CA_540_LINE_FIELDS.dependent2Relationship,
  ],
  [
    CA_540_LINE_FIELDS.dependent3FirstName,
    CA_540_LINE_FIELDS.dependent3LastName,
    CA_540_LINE_FIELDS.dependent3Ssn,
    CA_540_LINE_FIELDS.dependent3Relationship,
  ],
];

export function ca540DependentWarnings(input: TaxReturnInputDraft): string[] {
  return caDependentIdentityRows(input, CA_540_DEPENDENT_SLOTS).warnings;
}

export function ca540LinePairs(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  settlement: ReadonlyArray<readonly [string, string]>,
): Array<readonly [string, string]> {
  const F = CA_540_LINE_FIELDS;
  const line = (n: string): number => stateLineCents(s, n) ?? 0;
  const year =
    input.taxYear === 2024 ? CA_YEARS[2024] : input.taxYear === 2025 ? CA_YEARS[2025] : input.taxYear === 2026 ? CA_YEARS[2026] : undefined;
  const perExemption = year ? d(year.personalCredit) : 0;
  const count = (n: string): string => (perExemption > 0 ? String(Math.round(line(n) / perExemption)) : "0");
  const includesSpouse = taxParamsFor(
    input.taxYear ?? 2025,
    input.filingStatus ?? "mfj",
    input.qualifyingSurvivingSpouse === true,
  ).includesSpouseWages;
  const stateWages = sumSafeCents(
    (input.w2s ?? []).filter((w2) => includesSpouse || w2.owner !== "spouse").map((w2) => w2.box16StateWagesCents ?? 0),
  );
  const subtractions = line("14");
  const additions = line("16");
  const caAgi = line("17");
  const taxAfterExemptions = Math.max(0, sumSafeCents([line("31"), -line("32")]));
  const cdccCents = line("40");
  const ostcCents = "otherStateTaxCreditCents" in s && typeof s.otherStateTaxCreditCents === "number" ? s.otherStateTaxCreditCents : 0;
  const ptetCreditCents = ptetCreditAppliedCentsOf(s);
  const rentersCreditCents = line("46");
  const totalCreditsCents = sumSafeCents([cdccCents, ostcCents, ptetCreditCents, rentersCreditCents]);
  const amtCents = line("61");
  const bhstSurtaxCents = line("62");
  const otherTaxesCents = line("63");
  const { grossTaxCents } = ca540ExportAmounts(s);
  const taxAfterCredits = Math.max(0, sumSafeCents([grossTaxCents, -amtCents, -bhstSurtaxCents, -otherTaxesCents]));
  const overpaid = Math.max(0, s.refundCents);
  const w = wholeDollarDigits;
  const pairs: Array<readonly [string, string]> = [
    ...caDependentIdentityRows(input, CA_540_DEPENDENT_SLOTS).pairs,
    [F.personalCount, count("7")],
    [F.personalAmount, w(line("7"))],
    [F.blindCount, count("8")],
    [F.blindAmount, w(line("8"))],
    [F.seniorCount, count("9")],
    [F.seniorAmount, w(line("9"))],
    [F.dependentCount, year && perExemption > 0 ? String(Math.round(line("10") / d(year.dependentCredit))) : "0"],
    [F.dependentAmount, w(line("10"))],
    [F.exemptionAmount, w(line("11"))],
    [F.stateWages, w(stateWages)],
    [F.subtractions, w(subtractions)],
    [F.scheduleCaAgi, w(sumSafeCents([line("13"), -subtractions]))],
    [F.additions, w(additions)],
    [F.caAgi, w(caAgi)],
    [F.deduction, w(line("18"))],
    [F.tax, w(line("31"))],
    [F.exemptionCredits, w(line("32"))],
    [F.taxAfterExemptions, w(taxAfterExemptions)],
    [F.taxLine35, w(taxAfterExemptions)],
    [F.taxAfterCredits, w(taxAfterCredits)],
    [F.overpaidAvailable, w(overpaid)],
    [F.totalAmountDue, settlement.find(([field]) => field === "540_form_5002")?.[1] ?? "0"],
  ];
  if (cdccCents > 0) pairs.push([F.cdccCredit, w(cdccCents)]);
  if (ostcCents > 0) {
    pairs.push([F.line43CreditName, "Other State Tax"], [F.line43CreditCode, "187"], [F.line43CreditAmount, w(ostcCents)]);
  }
  if (ptetCreditCents > 0) {
    const [nameField, codeField, amtField] =
      ostcCents > 0
        ? ([F.line44CreditName, F.line44CreditCode, F.line44CreditAmount] as const)
        : ([F.line43CreditName, F.line43CreditCode, F.line43CreditAmount] as const);
    pairs.push([nameField, "Pass-Through Entity"], [codeField, "242"], [amtField, w(ptetCreditCents)]);
  }
  if (rentersCreditCents > 0) pairs.push([F.rentersCredit, w(rentersCreditCents)]);
  if (totalCreditsCents > 0) pairs.push([F.totalCredits, w(totalCreditsCents)]);
  if (amtCents > 0) pairs.push([F.amt, w(amtCents)]);
  if (bhstSurtaxCents > 0) pairs.push([F.bhstSurtax, w(bhstSurtaxCents)]);
  if (otherTaxesCents > 0) pairs.push([F.otherTaxes, w(otherTaxesCents)]);
  return pairs;
}
