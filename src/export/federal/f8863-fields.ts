import type { Form8863Student, Form8863StudentResult } from "../../tax/core/form-8863.js";
import { makeLineMath } from "../../tax/core/line-math.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { RoundingMode, TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { isForm8863Complete } from "../../tax/index.js";
import { type SupportingFieldWriter, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p = (n: number) => `topmostSubform[0].Page1[0].f1_${n}[0]`;
const PAGE_TWO = "topmostSubform[0].Page2[0].";

export const FORM_8863_FIELDS = {
  line1: p(5),
  line2: p(6),
  line3: p(7),
  line4: p(8),
  line5: p(9),
  line10: p(15),
  line13: p(18),
  line14: p(19),
  line15: p(20),
  line16: p(21),
  line7: p(12),
  line8: p(13),
  line9: p(14),
  line11: p(16),
  line12: p(17),
  line6Whole: p(10),
  line6Frac: p(11),
  line17Whole: p(22),
  line17Frac: p(23),
  line18: p(24),
  line19: p(25),
  line30: `${PAGE_TWO}f2_34[0]`,
  line31: `${PAGE_TWO}f2_35[0]`,
} as const;

export function form8863Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const credit = result.federal.form8863;
  return !!credit && credit.filingStatusEligible && (credit.tentativeAotcCents > 0 || credit.tentativeLlcCents > 0);
}

function writeForm8863PartThree(
  out: SupportingFieldWriter,
  student: Form8863Student,
  calculated: Form8863StudentResult | undefined,
  roundingMode: RoundingMode,
  taxYear: number,
): void {
  const d = student.details;
  if (d) {
    if (d.name) out.note(taxYear >= 2026 ? `${PAGE_TWO}f2_5[0]` : `${PAGE_TWO}f2-5[0]`, d.name);
    const ssn = (d.ssn ?? "").replace(/-/g, "");
    if (/^\d{9}$/.test(ssn))
      [ssn.slice(0, 3), ssn.slice(3, 5), ssn.slice(5)].forEach((v, i) => {
        out.note(`${PAGE_TWO}StudentSSN[0].f2_${6 + i}[0]`, v);
      });
    if (d.institution) out.note(`${PAGE_TWO}Line22a[0].f2_9[0]`, d.institution);
    if (d.address) out.note(`${PAGE_TWO}Line22a[0].f2_10[0]`, d.address);
    const ein = (d.ein ?? "").replace(/-/g, "");
    if (/^\d{9}$/.test(ein))
      [...ein].forEach((v, i) => {
        out.note(`${PAGE_TWO}Line22a[0].f2_${11 + i}[0]`, v);
      });
    for (const [key, n] of [
      ["received1098T", 1],
      ["prior1098TBox7", 2],
    ] as const)
      if (d[key] !== undefined) out.check(`${PAGE_TWO}Line22a[0].c2_${n}[${d[key] ? 0 : 1}]`);
    for (const [key, n, applicable] of [
      ["fourPriorYears", 5, true],
      ["halfTime", 6, d.fourPriorYears === false],
      ["completedFourYears", 7, d.fourPriorYears === false && d.halfTime === true],
      ["felony", 8, d.fourPriorYears === false && d.halfTime === true && d.completedFourYears === false],
    ] as const)
      if (applicable && d[key] !== undefined) out.check(`${PAGE_TWO}c2_${n}[${d[key] ? 0 : 1}]`);
  }
  if (calculated && student.creditType === "aotc") {
    const expenses = Math.min(400_000, calculated.qualifiedExpensesCents);
    const excess = Math.max(0, expenses - 200_000);
    out.amount(`${PAGE_TWO}f2_31[0]`, expenses);
    out.amount(`${PAGE_TWO}f2_32[0]`, excess);
    out.amount(`${PAGE_TWO}f2_33[0]`, makeLineMath(roundingMode).applyRate(excess, 0.25));
    out.amount(FORM_8863_FIELDS.line30, calculated.tentativeAotcCents);
  } else if (calculated) {
    out.amount(FORM_8863_FIELDS.line31, calculated.qualifiedExpensesCents);
  }
}

export function mapForm8863Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const out = supportingFieldWriter(result.federal.roundingMode);
  const credit = result.federal.form8863;
  if (!credit) return out.done();
  const magi = credit.magiCents;
  const remaining = Math.max(0, sumSafeCents([credit.phaseoutEndCents, -magi]));
  const width = sumSafeCents([credit.phaseoutEndCents, -credit.phaseoutStartCents]);
  const phaseoutLines: [string, string, string, string, string, string][] = [
    [
      FORM_8863_FIELDS.line2,
      FORM_8863_FIELDS.line3,
      FORM_8863_FIELDS.line4,
      FORM_8863_FIELDS.line5,
      FORM_8863_FIELDS.line6Whole,
      FORM_8863_FIELDS.line6Frac,
    ],
  ];
  if (credit.tentativeLlcCents > 0)
    phaseoutLines.push([
      FORM_8863_FIELDS.line13,
      FORM_8863_FIELDS.line14,
      FORM_8863_FIELDS.line15,
      FORM_8863_FIELDS.line16,
      FORM_8863_FIELDS.line17Whole,
      FORM_8863_FIELDS.line17Frac,
    ]);
  for (const [end, income, difference, span, whole, frac] of phaseoutLines) {
    out.amount(end, credit.phaseoutEndCents);
    out.amount(income, magi);
    out.amount(difference, remaining);
    out.amount(span, width);
    const thousandths = remaining >= width ? 1000 : Math.round((remaining / width) * 1000);
    out.note(whole, String(Math.floor(thousandths / 1000)));
    out.note(frac, String(thousandths % 1000).padStart(3, "0"));
  }
  out.check("topmostSubform[0].Page1[0].c1_1[0]", input.form8863?.underAge24KiddieTaxIneligible ?? false);
  out.amount(
    FORM_8863_FIELDS.line10,
    sumSafeCents(credit.students.filter((student) => student.creditType === "llc").map((student) => student.qualifiedExpensesCents)),
  );
  out.amount(FORM_8863_FIELDS.line1, credit.tentativeAotcCents);
  out.amount(FORM_8863_FIELDS.line7, credit.phasedOutAotcCents);
  out.amount(FORM_8863_FIELDS.line8, credit.refundableAotcCents);
  out.amount(FORM_8863_FIELDS.line9, credit.nonrefundableAotcTentativeCents);
  if (credit.tentativeLlcCents > 0) {
    out.amount(FORM_8863_FIELDS.line11, credit.llcQualifiedExpensesCents);
    out.amount(FORM_8863_FIELDS.line12, credit.tentativeLlcCents);
  }
  out.amount(FORM_8863_FIELDS.line18, credit.phasedOutLlcCents);
  out.amount(FORM_8863_FIELDS.line19, credit.nonrefundableCreditCents);

  const claimed = (input.form8863?.students ?? [])
    .map((student, index) => ({ student, calculated: credit.students[index] }))
    .filter(
      ({ student }) => student.qualifiedExpensesCents > 0 && (student.creditType === "llc" || student.meetsAotcEligibility !== false),
    );

  const first = claimed[0];
  if (first) {
    writeForm8863PartThree(out, first.student, first.calculated, result.federal.roundingMode, result.federal.taxYear);
  }
  for (let index = 1; index < claimed.length; index++) {
    const entry = claimed[index];
    if (!entry) continue;
    const copyOut = supportingFieldWriter(result.federal.roundingMode);
    writeForm8863PartThree(copyOut, entry.student, entry.calculated, result.federal.roundingMode, result.federal.taxYear);
    out.addCopy({
      suffix: `student${index + 1}`,
      label: `Form 8863 (Part III — Student ${index + 1})`,
      values: copyOut.done(),
      pageIndices: [1],
    });
  }

  if (!isForm8863Complete(input)) {
    out.step({
      code: "FORM_8863_DETAILS",
      message:
        "Form 8863: complete the remaining calculation lines and Part III for each student, including student and school details and eligibility questions; attach additional Part III pages as needed.",
    });
  }
  return out.done();
}
