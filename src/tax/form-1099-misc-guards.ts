import type { EngineWarning } from "./core/engine-warning.js";
import { linkedNecBusinessIndex, withLinkedNecReceipts } from "./core/info-return-totals.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import { miscOwner, taxParamsFor } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { form1099MiscSeCents } from "./core/self-employment.js";

export function form1099MiscBox6SeWarnings(input: TaxReturnInput): EngineWarning[] {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  return input.form1099Miscs.flatMap((row, index) => {
    if (!includesSpouse && miscOwner(row, input) === "spouse") return [];
    if (row.box6MedicalHealthCarePaymentsCents <= 0 || row.box6SubjectToSeTax !== undefined || row.subjectToSeTax) return [];
    return [
      {
        code: "FORM_1099_MISC_BOX6_SE_TAX_REVIEW",
        message: `Form 1099-MISC record ${index + 1} reports Box 6 medical and health care payments (${formatUsd(row.box6MedicalHealthCarePaymentsCents)}) without box6SubjectToSeTax set. It is included on Schedule C and Schedule SE by default per the Form 1099-MISC recipient instructions; set box6SubjectToSeTax to true to confirm self-employment income or false if not subject to self-employment tax.`,
        target: { section: "review-section-tech" },
      },
    ];
  });
}

export function scheduleCMiscCombinedWarnings(input: TaxReturnInput): EngineWarning[] {
  const joint = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const businessGrossFor = (owner: "primary" | "spouse") =>
    sumSafeCents(
      (input.scheduleCBusinesses ?? [])
        .filter((b) => b.owner === owner)
        .map((b) => sumSafeCents([b.grossReceiptsCents, b.otherIncomeCents])),
    );
  const miscSeFor = (owner: "primary" | "spouse") =>
    sumSafeCents(input.form1099Miscs.filter((f) => miscOwner(f, input) === owner).map(form1099MiscSeCents));
  const primaryMiscCents = miscSeFor("primary");
  const primaryScheduleCCents = sumSafeCents([
    input.scheduleCOwner === "primary" ? Math.max(0, input.scheduleCNetProfitCents) : 0,
    businessGrossFor("primary"),
  ]);
  const spouseMiscCents = joint ? miscSeFor("spouse") : 0;
  const spouseScheduleCCents = joint
    ? sumSafeCents([
        input.scheduleCOwner === "spouse" ? Math.max(0, input.scheduleCNetProfitCents) : 0,
        Math.max(0, input.spouseScheduleCNetProfitCents),
        businessGrossFor("spouse"),
      ])
    : 0;
  const overlaps: Array<{ miscCents: number; baseCents: number }> = [];
  if (primaryMiscCents > 0 && primaryScheduleCCents > 0) overlaps.push({ miscCents: primaryMiscCents, baseCents: primaryScheduleCCents });
  if (spouseMiscCents > 0 && spouseScheduleCCents > 0) overlaps.push({ miscCents: spouseMiscCents, baseCents: spouseScheduleCCents });
  if (overlaps.length === 0) return [];
  const miscCents = sumSafeCents(overlaps.map((o) => o.miscCents));
  const baseCents = sumSafeCents(overlaps.map((o) => o.baseCents));
  return [
    {
      code: "SCHEDULE_C_MISC_AND_NET_PROFIT_COMBINED",
      message: `Form 1099-MISC self-employment income (${formatUsd(miscCents)}) and Schedule C business income (${formatUsd(baseCents)}) are added together. If the 1099-MISC income is already included in scheduleCBusinesses or Schedule C net profit, keep the Form 1099-MISC record (so any Box 4 or state withholding is preserved) and remove the duplicated receipts from Schedule C; if they are separate business income streams, keep both.`,
      target: { section: "review-section-tech" },
    },
  ];
}

export function scheduleCNecCombinedWarnings(rawInput: TaxReturnInput): EngineWarning[] {
  const input = withLinkedNecReceipts(rawInput);
  const joint = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const primaryNecCents = sumSafeCents(
    input.form1099Necs.filter((f) => f.owner !== "spouse").map((f) => f.box1NonemployeeCompensationCents),
  );
  const primaryBizGrossCents = sumSafeCents(
    (input.scheduleCBusinesses ?? []).filter((b) => b.owner !== "spouse").map((b) => b.grossReceiptsCents),
  );
  const primaryEnteredCents = sumSafeCents([
    Math.max(0, input.scheduleCOwner === "primary" ? input.scheduleCNetProfitCents : 0),
    primaryBizGrossCents,
  ]);
  const spouseNecCents = joint
    ? sumSafeCents(input.form1099Necs.filter((f) => f.owner === "spouse").map((f) => f.box1NonemployeeCompensationCents))
    : 0;
  const spouseBizGrossCents = joint
    ? sumSafeCents((input.scheduleCBusinesses ?? []).filter((b) => b.owner === "spouse").map((b) => b.grossReceiptsCents))
    : 0;
  const spouseEnteredCents = joint
    ? sumSafeCents([
        Math.max(0, input.scheduleCOwner === "spouse" ? input.scheduleCNetProfitCents : 0),
        Math.max(0, input.spouseScheduleCNetProfitCents),
        spouseBizGrossCents,
      ])
    : 0;
  const overlaps: Array<{ field: string; necCents: number; baseCents: number }> = [];
  if (primaryNecCents > 0 && primaryEnteredCents > 0) {
    overlaps.push({ field: "your Schedule C net profit", necCents: primaryNecCents, baseCents: primaryEnteredCents });
  }
  if (spouseNecCents > 0 && spouseEnteredCents > 0) {
    const field = "your spouse’s Schedule C net profit";
    overlaps.push({ field, necCents: spouseNecCents, baseCents: spouseEnteredCents });
  }
  if (overlaps.length === 0) return [];
  const necCents = sumSafeCents(overlaps.map((o) => o.necCents));
  const baseCents = sumSafeCents(overlaps.map((o) => o.baseCents));
  const fields = Array.from(new Set(overlaps.map((o) => o.field))).join(" and ");
  const hasSpouseMismatch = spouseNecCents > 0 && spouseEnteredCents > 0 && input.scheduleCOwner !== "spouse";
  const expenseNote = hasSpouseMismatch
    ? "Business expenses currently apply to the primary filer. For spouse-only expenses, select your spouse as the business owner or subtract them from your spouse’s Schedule C net profit."
    : "Enter business expenses for the selected Schedule C owner.";
  return [
    {
      code: "SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED",
      message: `Form 1099-NEC income (${formatUsd(necCents)}) and ${fields} (${formatUsd(baseCents)}) are added together as ${formatUsd(sumSafeCents([necCents, baseCents]))} before expenses. If the 1099-NEC income is already included in ${fields}, keep the Form 1099-NEC record (so any Box 4 withholding is preserved) and remove the duplicated amount from ${fields}; if they are separate business income streams, keep both. To count a 1099-NEC as receipts of one of your scheduleCBusinesses, set form1099Necs[].scheduleCBusinessId to that business and leave the amount out of its grossReceiptsCents. ${expenseNote}`,
      target: { section: "review-section-tech" },
    },
  ];
}

export function unmatchedNecLinkWarnings(input: TaxReturnInput): EngineWarning[] {
  return input.form1099Necs.flatMap((nec, index) =>
    nec.scheduleCBusinessId && nec.box1NonemployeeCompensationCents > 0 && linkedNecBusinessIndex(nec, input.scheduleCBusinesses) < 0
      ? [
          {
            code: "SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED",
            message: `Form 1099-NEC record ${index + 1} has a scheduleCBusinessId that does not match exactly one ${nec.owner} scheduleCBusinesses entry that owes self-employment tax. Its ${formatUsd(nec.box1NonemployeeCompensationCents)} was counted as a separate income stream; correct or clear form1099Necs[${index}].scheduleCBusinessId.`,
            target: { section: "review-section-tech" },
          },
        ]
      : [],
  );
}
