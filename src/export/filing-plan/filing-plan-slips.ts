import { isNyTaxableBox14Code } from "../../tax/core/box14-ny.js";
import { lotFederalWithheldCents, lotFormName } from "../../tax/core/capital-lot-withholding.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { safe1099RBox7Code, safeBox12Code, safeBox14Code } from "./filing-plan-codes.js";
import type { FilingPlanField } from "./filing-plan-types.js";

type Slip<K extends keyof TaxReturnInputDraft> = NonNullable<TaxReturnInputDraft[K]> extends readonly (infer T)[] ? T : never;
type StateRows = Slip<"w2s">["additionalStates"];

const US_POSTAL_CODES = new Set<string>(
  "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(
    " ",
  ),
);
const SAFE_DATE_RE = /^(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})$/;

export function safeStateCode(code: string | undefined): string | undefined {
  const normalized = (code ?? "").trim().toUpperCase();
  return US_POSTAL_CODES.has(normalized) ? normalized : undefined;
}

function safeDateValue(value: string | undefined): string | undefined {
  const trimmed = (value ?? "").trim();
  return SAFE_DATE_RE.test(trimmed) ? trimmed : undefined;
}

export function moneyField(label: string, amountCents: number): FilingPlanField {
  return { label, amountCents, amountUsd: formatUsd(amountCents) };
}

class SlipRows {
  readonly items: FilingPlanField[] = [];
  constructor(private readonly slip: string) {}

  money(box: string, amountCents: number | undefined): this {
    if (amountCents) this.items.push(moneyField(`${this.slip} ${box}`, amountCents));
    return this;
  }

  value(box: string, value: string | undefined): this {
    if (value) this.items.push({ label: `${this.slip} ${box}`, value });
    return this;
  }

  checked(box: string, isChecked: boolean | undefined): this {
    return this.value(box, isChecked === true ? "Checked" : undefined);
  }

  extraStates(rows: StateRows, withheldBox: string, incomeBox?: string): this {
    for (const [index, row] of (rows ?? []).entries()) {
      const where = `(${safeStateCode(row.state) ?? "state on slip"}, state row ${index + 2})`;
      if (incomeBox) this.money(`${incomeBox} ${where}`, row.incomeCents);
      this.money(`${withheldBox} ${where}`, row.withheldCents);
    }
    return this;
  }
}

function pushOtherLocalities(rows: SlipRows, w2: Slip<"w2s">): void {
  const localities = w2.localWithholdingRows ?? [];
  const scalarWithheldCents = w2.box19LocalWithheldCents ?? 0;
  for (const [index, row] of localities.entries()) {
    const state = safeStateCode(row.state);
    const where = `(${state ? `${state}, ` : ""}locality ${index + 1} of ${localities.length}; Box 20 name is on the W-2)`;
    rows.money(`Box 18 Local wages ${where}`, row.wagesCents);
    rows.money(`Box 19 Local withheld ${where}`, row.withheldCents);
  }
  if (!localities.some((row) => row.wagesCents)) rows.money("Box 18 Local wages", w2.box18LocalWagesCents);
  if (localities.length === 0) rows.money("Box 19 Local withheld (Box 20 name is on the W-2)", scalarWithheldCents);
  else if (scalarWithheldCents !== sumSafeCents(localities.map((row) => row.withheldCents)))
    rows.money("Box 19 Local withheld total entered (does not match the locality rows; check the W-2)", scalarWithheldCents);
  rows.money("Box 19 Local withheld, state not identified (enter each Box 19 row from the W-2)", w2.unallocatedLocalWithheldCents);
}

export function w2SlipFields(w2: Slip<"w2s">, index: number): FilingPlanField[] {
  const rows = new SlipRows(`W-2 #${index + 1} (${w2.owner})`)
    .money("Box 1 Wages", w2.box1WagesCents)
    .money("Box 2 Federal withheld", w2.box2FedWithheldCents)
    .money("Box 3 Social security wages", w2.box3SsWagesCents)
    .money("Box 4 Social security tax withheld", w2.socialSecurityTaxWithheldCents)
    .money("Box 5 Medicare wages", w2.box5MedicareWagesCents)
    .money("Box 6 Medicare tax withheld", w2.box6MedicareWithheldCents)
    .money("Box 7 Social security tips", w2.box7SocialSecurityTipsCents)
    .money("Box 10 Dependent care benefits", w2.box10DependentCareBenefitsCents);
  for (const entry of w2.box12 ?? []) rows.money(`Box 12 Code ${safeBox12Code(entry.code)}`, entry.amountCents);
  rows
    .checked("Box 13 Statutory employee", w2.box13?.statutoryEmployee)
    .checked("Box 13 Retirement plan", w2.box13?.retirementPlan)
    .checked("Box 13 Third-party sick pay", w2.box13?.thirdPartySickPay);
  const box14Items = w2.box14Items ?? [];
  for (const entry of box14Items) rows.money(`Box 14 ${safeBox14Code(entry.code)}`, entry.amountCents);
  if (!box14Items.some((entry) => isNyTaxableBox14Code(entry.code))) rows.money("Box 14 NY pretax", w2.box14NyPretaxCents);
  rows
    .money("Box 14 RRTA compensation", w2.rrtaCompensationCents)
    .money("Box 14 RRTA Tier 1 tax", w2.rrtaTier1TaxCents)
    .money("Box 14 RRTA Additional Medicare Tax withheld", w2.rrtaAdditionalMedicareWithheldCents)
    .value("Box 15 State", safeStateCode(w2.state))
    .money("Box 16 State wages", w2.box16StateWagesCents)
    .money("Box 17 State withheld", w2.box17StateWithheldCents)
    .extraStates(w2.additionalStates, "Box 17 State withheld", "Box 16 State wages");
  pushOtherLocalities(rows, w2);
  return rows
    .money("Box 19 NYC city withheld (Box 20 locality NYC)", w2.box19NycWithheldCents)
    .money("Box 19 Yonkers city withheld (Box 20 locality Yonkers)", w2.box19YonkersWithheldCents).items;
}

export function interestSlipFields(slip: Slip<"form1099Ints">, index: number): FilingPlanField[] {
  return new SlipRows(`1099-INT #${index + 1}`)
    .money("Box 1 Interest", slip.box1InterestCents)
    .money("Box 2 Early withdrawal penalty", slip.box2EarlyWithdrawalPenaltyCents)
    .money("Box 3 U.S. Treasury interest", slip.box3UsTreasuryInterestCents)
    .money("Box 4 Federal withheld", slip.box4FedWithheldCents)
    .money("Box 6 Foreign tax paid", slip.box6ForeignTaxPaidCents)
    .money("Box 8 Tax-exempt interest", slip.box8TaxExemptInterestCents)
    .money("Box 9 Private activity bond interest", slip.box9PrivateActivityBondInterestCents)
    .value("Box 15 State", safeStateCode(slip.state))
    .money("Box 17 State withheld", slip.box17StateWithholdingCents)
    .extraStates(slip.additionalStates, "Box 17 State withheld").items;
}

export function dividendSlipFields(slip: Slip<"form1099Divs">, index: number): FilingPlanField[] {
  return new SlipRows(`1099-DIV #${index + 1}`)
    .money("Box 1a Ordinary dividends", slip.box1aOrdinaryDividendsCents)
    .money("Box 1b Qualified dividends", slip.box1bQualifiedDividendsCents)
    .money("Box 2a Capital gain dist", slip.box2aCapitalGainDistCents)
    .money("Box 2b Unrecaptured section 1250 gain", slip.box2bUnrecap1250GainCents)
    .money("Box 2d Collectibles (28%) gain", slip.box2dCollectiblesGainCents)
    .money("Box 3 Nondividend distributions", slip.box3NondividendDistributionsCents)
    .money("Box 4 Federal withheld", slip.box4FedWithheldCents)
    .money("Box 5 Section 199A", slip.section199aDividendsCents)
    .money("Box 7 Foreign tax paid", slip.box7ForeignTaxPaidCents)
    .money("Box 12 Exempt-interest dividends", slip.exemptInterestDividendsCents)
    .money("Box 13 Specified private activity bond interest", slip.box13SpecifiedPrivateActivityBondInterestCents)
    .value("Box 14 State", safeStateCode(slip.state))
    .money("Box 16 State withheld", slip.box16StateWithholdingCents)
    .extraStates(slip.additionalStates, "Box 16 State withheld").items;
}

export function nonemployeeSlipFields(slip: Slip<"form1099Necs">, index: number): FilingPlanField[] {
  return new SlipRows(`1099-NEC #${index + 1}`)
    .money("Box 1 Compensation", slip.box1NonemployeeCompensationCents)
    .money("Box 4 Federal withheld", slip.box4FedWithheldCents)
    .money("Box 5 State withheld", slip.stateWithheldCents)
    .value("Box 6 State", safeStateCode(slip.state))
    .extraStates(slip.additionalStates, "Box 5 State withheld", "Box 7 State income").items;
}

export function paymentCardSlipFields(slip: Slip<"form1099Ks">, index: number): FilingPlanField[] {
  return new SlipRows(`1099-K #${index + 1}`)
    .money("Box 1a Gross", slip.box1aGrossAmountCents)
    .money("Box 4 Federal withheld", slip.box4FederalWithholdingCents)
    .value("Box 6 State", safeStateCode(slip.state))
    .money("Box 8 State withheld", slip.box8StateWithholdingCents)
    .extraStates(slip.additionalStates, "Box 8 State withheld").items;
}

export function retirementSlipFields(slip: Slip<"form1099Rs">, index: number): FilingPlanField[] {
  const label = `1099-R #${index + 1}`;
  const rows = new SlipRows(`${label} (Code ${safe1099RBox7Code(slip.box7DistributionCode)})`).money(
    "Box 1 Gross",
    slip.box1GrossDistributionCents,
  ).items;
  return rows.concat(
    new SlipRows(label)
      .money("Box 2a Taxable", slip.box2aTaxableAmountCents)
      .checked("Box 2b Taxable amount not determined", slip.box2bTaxableAmountNotDetermined)
      .checked("Box 2b Total distribution", slip.box2bTotalDistribution)
      .money("Box 4 Federal withheld", slip.box4FedWithheldCents)
      .checked("Box 7 IRA/SEP/SIMPLE", slip.iraSepSimple)
      .money("Box 14 State withheld", slip.stateWithheldCents)
      .value("Box 15 State", safeStateCode(slip.state))
      .extraStates(slip.additionalStates, "Box 14 State withheld", "Box 16 State distribution").items,
  );
}

export function retirementZeroTaxableNotes(slips: readonly Slip<"form1099Rs">[]): string[] {
  return slips.flatMap((slip, index) =>
    slip.box2aTaxableAmountCents === 0 && slip.box1GrossDistributionCents > 0
      ? [`1099-R #${index + 1}: Box 2a is $0.00 on the slip. Enter 0 rather than leaving Box 2a blank.`]
      : [],
  );
}

export function socialSecuritySlipFields(slip: Slip<"ssa1099s">, index: number): FilingPlanField[] {
  return new SlipRows(`SSA-1099 #${index + 1}`)
    .money("Box 5 Net benefits", slip.box5NetBenefitsCents)
    .money("Box 6 Federal withheld", slip.box6FederalTaxWithheldCents).items;
}

export function governmentPaymentSlipFields(slip: Slip<"form1099Gs">, index: number, taxYear: number): FilingPlanField[] {
  const [stateBox, withheldBox] = taxYear >= 2026 ? ["Box 11a State", "Box 12"] : ["Box 10a State", "Box 11"];
  return new SlipRows(`1099-G #${index + 1}`)
    .money("Box 1 Unemployment compensation", slip.box1UnemploymentCents)
    .money("Box 2 State/local tax refund", slip.box2StateLocalRefundCents)
    .value("Box 3 Refund year", slip.box3RefundYear === undefined ? undefined : String(slip.box3RefundYear))
    .money("Box 4 Federal withholding", slip.box4FederalWithholdingCents)
    .money(`${withheldBox} State withholding`, slip.box11StateWithholdingCents)
    .value(stateBox, safeStateCode(slip.state))
    .extraStates(slip.additionalStates, `${withheldBox} State withholding`).items;
}

export function miscellaneousSlipFields(slip: Slip<"form1099Miscs">, index: number): FilingPlanField[] {
  return new SlipRows(`1099-MISC #${index + 1}`)
    .money("Box 1 Rents", slip.box1RentsCents)
    .money("Box 2 Royalties", slip.box2RoyaltiesCents)
    .money("Box 3 Other income", slip.box3OtherIncomeCents)
    .money("Box 4 Federal withheld", slip.box4FedWithheldCents)
    .money("Box 5 Fishing boat proceeds", slip.box5FishingBoatProceedsCents)
    .money("Box 6 Medical and health care payments", slip.box6MedicalHealthCarePaymentsCents)
    .money("Box 8 Substitute payments", slip.box8SubstitutePaymentsCents)
    .money("Box 16 State withheld", slip.stateWithheldCents)
    .value("Box 17 State", safeStateCode(slip.state))
    .extraStates(slip.additionalStates, "Box 16 State withheld", "Box 18 State income").items;
}

export function gamblingSlipFields(slip: Slip<"formW2Gs">, index: number): FilingPlanField[] {
  return new SlipRows(`W-2G #${index + 1}`)
    .money("Box 1 Gross winnings", slip.box1GrossWinningsCents)
    .money("Box 4 Federal withholding", slip.box4FederalWithholdingCents)
    .money("Box 15 State withholding", slip.box15StateWithholdingCents)
    .value("Box 13 State", safeStateCode(slip.state))
    .value("Box 2 Date won", safeDateValue(slip.box2DateWon))
    .extraStates(slip.additionalStates, "Box 15 State withholding", "Box 14 State winnings").items;
}

export function lotWithholdingFields(lots: readonly Slip<"capitalLots">[]): FilingPlanField[] {
  return (["1099-B", "1099-DA"] as const).flatMap((form) => {
    const formLots = lots.filter((lot) => lotFormName(lot) === form);
    const byState = new Map<string, number>();
    const add = (state: string | undefined, cents: number) => {
      const key = safeStateCode(state) ?? "state on slip";
      byState.set(key, sumSafeCents([byState.get(key) ?? 0, cents]));
    };
    for (const lot of formLots) {
      add(lot.state, lot.box16StateWithholdingCents ?? 0);
      for (const row of lot.additionalStates ?? []) add(row.state, row.withheldCents);
    }
    const rows = new SlipRows(`${form} total`).money("Box 4 Federal withheld", lotFederalWithheldCents(formLots));
    for (const [state, cents] of byState) rows.money(`Box 16 State withheld (${state})`, cents);
    return rows.items;
  });
}
