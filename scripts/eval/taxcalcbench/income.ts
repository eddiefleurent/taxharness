import type { Form1099Int } from "../../../src/tax/core/schemas.js";
import { sumSafeCents } from "../../../src/tax/engine.js";
import type { Fields } from "./fields.js";

const POST_TCJA_AGREEMENT_YEAR = 2019;

function isPreTcjaAgreement(date: unknown): boolean {
  return typeof date === "string" && /^\d{4}/.test(date) && Number(date.slice(0, 4)) < POST_TCJA_AGREEMENT_YEAR;
}

export function additionalIncome(
  data: Fields,
  priorYearItemized?: boolean,
): { gamblingWinningsCents: number; additionalIncomeCents: number } {
  const group = data.group("addtl_income");
  const gamblingWinningsCents = sumSafeCents([group.dollars("OtherGamblingIncomeAmtTP"), group.dollars("OtherGamblingIncomeAmtSP")]);
  const alimonyCents = ["TP", "SP"].map((suffix) => {
    const received = group.dollars(`alimonyReceived${suffix}`);
    if (received && !isPreTcjaAgreement(group.value(`alimonyRecDate${suffix === "TP" ? "" : "SP"}`))) {
      data.warnings.push("Alimony under an agreement dated after 2018 is not taxable and was excluded.");
      return 0;
    }
    return received;
  });
  const taxableRefundsCents = sumSafeCents([group.dollars("taxableRefundsTP"), group.dollars("taxableRefundsSP")]);
  if (taxableRefundsCents > 0 && priorYearItemized !== true)
    data.warnings.push(
      "State tax refund excluded under IRC 111 tax-benefit rule: no prior-year itemizing evidence that the refunded taxes produced a federal tax benefit.",
    );
  const additionalIncomeCents = sumSafeCents([
    ...alimonyCents,
    ...["juryPay", "prizesAwards", "stockOptions"].flatMap((key) => [group.dollars(`${key}TP`), group.dollars(`${key}SP`)]),
    ...(priorYearItemized === true ? [taxableRefundsCents] : []),
    ...[1, 2, 3].map((slot) => group.dollars(`otherIncomeAmount${slot}`)),
  ]);
  group.ignore("otherIncomeType1", "otherIncomeType2", "otherIncomeType3", "alimonyRecDate", "alimonyRecDateSP");
  group.finish();
  return { gamblingWinningsCents, additionalIncomeCents };
}

export function adjustmentsToIncome(data: Fields): number {
  const adjustments = data.group("adjustments");
  const other = data.group("oth_adjustments");
  const paid = adjustments.dollars("alimonyPaidAmount");
  const alimonyCents = paid && isPreTcjaAgreement(adjustments.value("alimonyPaidDate")) ? paid : 0;
  if (paid && !alimonyCents) data.warnings.push("Alimony under an agreement dated after 2018 is not deductible and was excluded.");
  const total = sumSafeCents([
    alimonyCents,
    adjustments.dollars("attorneyFees"),
    adjustments.dollars("attorneyFeesIRSAward"),
    ...["JURY_PAYAdjustment", "SUB_PAY_TRAAdjustment"].flatMap((key) => [other.dollars(`${key}TP`), other.dollars(`${key}SP`)]),
    other.dollars("refstTP"),
    other.dollars("refstSP"),
  ]);
  adjustments.ignore("alimonyPaidDate", "alimonyPaidID");
  adjustments.finish();
  other.finish();
  return total;
}

export function oidIncome(data: Fields): Form1099Int[] {
  const rows = data.group("irs1040_scheduleb").list("irs1099_oid");
  return rows.map((row, index) => {
    const who = row.value("irs1099oid_who_applies_to");
    const owner = who === "spouse" ? ("spouse" as const) : who === "joint" ? ("joint" as const) : ("primary" as const);
    let stateWithheldCents = 0;
    let stateCode: string | undefined;
    for (const stateRow of row.list("irs1099_oid_state")) {
      const code = stateRow.value("oid_state");
      const withheldCents = stateRow.dollars("oid_state_wh");
      stateRow.value("oid_state_info");
      stateRow.finish();
      stateWithheldCents = sumSafeCents([stateWithheldCents, withheldCents]);
      if (typeof code === "string" && code.trim() && (withheldCents > 0 || stateCode === undefined)) stateCode = code.trim().toUpperCase();
    }
    const form: Form1099Int = {
      id: `oid-${index + 1}`,
      payer: String(row.value("irs1099oid_payer") ?? "OID payer"),
      owner,
      box1InterestCents: row.dollars("irs1099oid_oid"),
      box3UsTreasuryInterestCents: 0,
      box4FedWithheldCents: row.dollars("irs1099oid_federal_withheld"),
      box8TaxExemptInterestCents: 0,
      ...(stateWithheldCents > 0 ? { box17StateWithholdingCents: stateWithheldCents } : {}),
      ...(stateCode ? { state: stateCode } : {}),
    };
    row.ignore(
      "irs1099oid_payer_ein",
      "oid_payer_address_line1_txt",
      "oid_payer_city_nm",
      "oid_payer_state_abbreviation_cd",
      "oid_payer_zip_code",
    );
    row.finish();
    return form;
  });
}

export function k1TaxExemptInterest(data: Fields): number {
  const rows = data.list("schk1");
  return sumSafeCents(
    rows.map((row) => {
      const cents = sumSafeCents(
        Object.keys(row.data)
          .filter((key) => /exempt/i.test(key) && /interest/i.test(key))
          .map((key) => row.dollars(key)),
      );
      return cents;
    }),
  );
}

export function nonPassiveBusinessIncome(data: Fields): number {
  const rows = data.list("schk1");
  return sumSafeCents(
    rows.map((row) => {
      const cents = row.dollars("nonPassiveOBI");
      row.ignore(...Object.keys(row.data).filter((key) => /exempt/i.test(key) && /interest/i.test(key)));
      row.ignore(
        "EIN",
        "Name",
        "USAddressLine1",
        "USCity",
        "USState",
        "USZIPCode",
        "partOrSCorp",
        "atRisk_SCorp",
        "disposed",
        "passive_income_type",
        "specified_service",
      );
      row.finish();
      return cents;
    }),
  );
}
