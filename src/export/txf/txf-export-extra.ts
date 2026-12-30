import { sumSafeCents } from "../../tax/core/money.js";
import { miscOwner, taxParamsFor } from "../../tax/core/params.js";
import { computeScheduleEPropertyAmounts, type ScheduleEPropertyInput, type TaxReturnInput } from "../../tax/core/schemas.js";
import type { TxfRecord } from "./txf-record.js";

const NEGATIVE_CODES = new Set([
  265, 615, 616, 641, 649, 461, 462, 463, 464, 480, 507, 508, 509, 510, 511, 529, 530, 532, 533, 625, 626, 558, 273, 275, 276, 280, 283,
  485, 535, 302, 606, 611, 612, 636, 563, 328, 329, 330, 331, 332, 333, 334, 335, 336, 337, 338, 339, 340, 341, 502, 295, 296,
]);

export function summaryRecords(boxes: Array<[number, number]>, line: number, description: string, copy?: number): TxfRecord[] {
  return boxes
    .filter(([, amount]) => amount !== 0)
    .map(([code, amount]) => ({
      type: "S" as const,
      code,
      line,
      description,
      amounts: [NEGATIVE_CODES.has(code) ? -Math.abs(amount) : amount],
      ...(copy !== undefined ? { copy } : {}),
    }));
}

function includesSpouseFor(input: TaxReturnInput): boolean {
  return taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
}

function isScheduleEPropertyExcluded(prop: ScheduleEPropertyInput, amounts: ReturnType<typeof computeScheduleEPropertyAmounts>): boolean {
  return amounts.mastersExcluded || (amounts.section280aApplicable && (prop.fairRentalDays ?? 0) === 0);
}

function reportableScheduleEProperties(
  props: readonly ScheduleEPropertyInput[] | undefined,
): Array<{ prop: ScheduleEPropertyInput; amounts: ReturnType<typeof computeScheduleEPropertyAmounts> }> {
  const reportable: Array<{ prop: ScheduleEPropertyInput; amounts: ReturnType<typeof computeScheduleEPropertyAmounts> }> = [];
  for (const prop of props ?? []) {
    const amounts = computeScheduleEPropertyAmounts(prop);
    if (isScheduleEPropertyExcluded(prop, amounts)) continue;
    reportable.push({ prop, amounts });
  }
  return reportable;
}

export function scheduleERecords(input: TaxReturnInput): TxfRecord[] {
  const records: TxfRecord[] = [];
  let line = 1;
  if ((input.passiveActivities ?? []).length === 0 && input.scheduleEOrdinaryIncomeCents !== 0) {
    records.push(...summaryRecords([[325, input.scheduleEOrdinaryIncomeCents]], line, "Schedule E"));
  }
  let copy = 0;
  for (const { prop, amounts } of reportableScheduleEProperties(input.scheduleEProperties)) {
    const label = prop.isRoyalty || prop.propertyType === "6" ? "Schedule E royalty" : "Schedule E rental";
    const boxes: Array<[number, number]> = [
      [326, amounts.rentsCents],
      [327, amounts.royaltiesCents],
      [328, amounts.advertisingCents],
      [329, amounts.autoAndTravelCents],
      [330, amounts.cleaningAndMaintenanceCents],
      [331, amounts.commissionsCents],
      [332, amounts.insuranceCents],
      [333, amounts.legalAndProfessionalCents],
      [334, amounts.mortgageInterestCents],
      [335, amounts.otherInterestCents],
      [336, amounts.repairsCents],
      [337, amounts.suppliesCents],
      [338, amounts.taxesCents],
      [339, amounts.utilitiesCents],
      [340, amounts.depreciationCents],
      [341, amounts.otherExpensesCents],
      [502, amounts.managementFeesCents],
    ];
    if (!boxes.some(([, amount]) => amount !== 0)) continue;
    line += 1;
    copy += 1;
    records.push(...summaryRecords(boxes, line, label, copy));
  }
  return records;
}

export function k1TxfRecords(input: TaxReturnInput, _safeLabelFn: (value: string, fallback: string) => string): TxfRecord[] {
  const includesSpouse = includesSpouseFor(input);
  const included = includesSpouse ? (input.k1s ?? []) : (input.k1s ?? []).filter((k1) => k1.owner !== "spouse");
  const records: TxfRecord[] = [];
  let line = 1;
  if (input.k1ShortTermCapitalGainCents !== 0)
    records.push(...summaryRecords([[453, input.k1ShortTermCapitalGainCents]], line, "K-1 short-term capital gain"));
  if (input.k1LongTermCapitalGainCents !== 0)
    records.push(...summaryRecords([[454, input.k1LongTermCapitalGainCents]], line, "K-1 long-term capital gain"));
  for (const [k1Index, k1] of included.entries()) {
    line += 1;
    const description = `K-1 ${k1Index + 1}`;
    const ordinary = sumSafeCents([
      k1.nonpassiveIncomeCents,
      -k1.nonpassiveLossCents,
      -k1.section179Cents,
      k1.passiveIncomeCents,
      -k1.passiveLossCents,
    ]);
    if (ordinary !== 0) records.push(...summaryRecords([[448, ordinary]], line, description, k1Index + 1));
  }
  return records;
}

export function form1099GRecords(input: TaxReturnInput): TxfRecord[] {
  const includesSpouse = includesSpouseFor(input);
  const included = includesSpouse ? input.form1099Gs : input.form1099Gs.filter((f) => f.owner !== "spouse");
  return included.flatMap((form, index) =>
    summaryRecords(
      [
        [479, form.box1UnemploymentCents],
        [260, form.box2StateLocalRefundCents ?? 0],
        [606, form.box4FederalWithholdingCents],
      ],
      index + 1,
      "1099-G unemployment compensation",
    ),
  );
}

export function form1099MiscRecords(input: TaxReturnInput): TxfRecord[] {
  const includesSpouse = includesSpouseFor(input);
  const included = includesSpouse ? input.form1099Miscs : input.form1099Miscs.filter((f) => miscOwner(f, input) !== "spouse");
  return included.flatMap((form, index) =>
    summaryRecords(
      [
        [555, form.box1RentsCents],
        [556, form.box2RoyaltiesCents],
        [557, form.box3OtherIncomeCents],
        [559, form.box5FishingBoatProceedsCents],
        [560, form.box6MedicalHealthCarePaymentsCents],
        [674, form.box8SubstitutePaymentsCents],
        [558, form.box4FedWithheldCents],
        [563, form.stateWithheldCents ?? 0],
      ],
      index + 1,
      "1099-MISC income",
    ),
  );
}

export function ssaRecords(input: TaxReturnInput): TxfRecord[] {
  const includesSpouse = includesSpouseFor(input);
  const included = input.ssa1099s.filter((f) => includesSpouse || f.recipient !== "spouse");
  return included.flatMap((form, index) => {
    const spouse = form.recipient === "spouse";
    return summaryRecords(
      [
        [spouse ? 483 : 266, form.box5NetBenefitsCents],
        [spouse ? 612 : 611, form.box6FederalTaxWithheldCents],
      ],
      index + 1,
      "SSA-1099 benefits",
    );
  });
}

export function form1098ERecords(input: TaxReturnInput, _safeLabelFn: (value: string, fallback: string) => string): TxfRecord[] {
  const includesSpouse = includesSpouseFor(input);
  const included = includesSpouse ? input.form1098Es : input.form1098Es.filter((f) => f.owner !== "spouse");
  return included.flatMap((form, index) =>
    summaryRecords([[636, form.box1StudentLoanInterestCents]], index + 1, `Student loan interest ${index + 1}`),
  );
}
