import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { Form1116PassiveResult } from "../../tax/index.js";
import { taxParamsFor } from "../../tax/index.js";
import { FORM_1116_2026_FIELDS } from "./f1116-fields-2026.js";
import { divergence, minus, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;

export const FORM_1116_FIELDS = {
  categorySection951a: p1("LineA-B_ReadOrder[0].c1_1[0]"),
  categoryForeignBranch: p1("LineA-B_ReadOrder[0].c1_1[1]"),
  categoryPassive: p1("LineC-D_ReadOrder[0].c1_1[0]"),
  categoryGeneral: p1("LineC-D_ReadOrder[0].c1_1[1]"),
  countryColA: p1("Table_Part1_LinesI-1a[0].Rowi[0].f1_04[0]"),
  line1aDescription: p1("Table_Part1_LinesI-1a[0].Line1a[0].Line1a_Text[0].f1_07[0]"),
  line1aColA: p1("Table_Part1_LinesI-1a[0].Line1a[0].ColA[0].f1_10[0]"),
  line1aTotal: p1("f1_13[0]"),
  line2ColA: p1("Table_Part1_Lines2-6[0].Line2[0].f1_14[0]"),
  line3aColA: p1("Table_Part1_Lines2-6[0].Line3a[0].f1_17[0]"),
  line3bColA: p1("Table_Part1_Lines2-6[0].Line3b[0].f1_20[0]"),
  line3cColA: p1("Table_Part1_Lines2-6[0].Line3c[0].f1_23[0]"),
  line3dColA: p1("Table_Part1_Lines2-6[0].Line3d[0].f1_26[0]"),
  line3eColA: p1("Table_Part1_Lines2-6[0].Line3e[0].f1_29[0]"),
  line3fColA: p1("Table_Part1_Lines2-6[0].Line3f[0].f1_32[0]"),
  line3gColA: p1("Table_Part1_Lines2-6[0].Line3g[0].f1_35[0]"),
  line4aColA: p1("Table_Part1_Lines2-6[0].Line4a[0].f1_38[0]"),
  line4bColA: p1("Table_Part1_Lines2-6[0].Line4b[0].f1_41[0]"),
  line6ColA: p1("Table_Part1_Lines2-6[0].Line6[0].f1_47[0]"),
  line6Total: p1("f1_50[0]"),
  line7NetForeignIncome: p1("f1_51[0]"),
  partTwoPaid: p1("Part2[0].ActiveHeaderElements[0].c1_3[0]"),
  partTwoAccrued: p1("Part2[0].ActiveHeaderElements[0].c1_3[1]"),
  partTwoRowADividendsUsd: p1("Table_Part2[0].RowA[0].f1_57[0]"),
  partTwoRowATotalUsd: p1("Table_Part2[0].RowA[0].f1_61[0]"),
  line8TotalForeignTaxes: p1("f1_82[0]"),
  line9TaxesFromLine8: p2("Line9_ReadOrder[0].f2_01[0]"),
  line10Carryover: p2("f2_02[0]"),
  line11TotalTaxes: p2("f2_03[0]"),
  line12Reduction: p2("f2_04[0]"),
  line13HighTaxKickout: p2("f2_05[0]"),
  line14AvailableTaxes: p2("f2_06[0]"),
  line15ForeignIncome: p2("Line15_ReadOrder[0].f2_07[0]"),
  line16Adjustments: p2("f2_08[0]"),
  line17NetForeignIncome: p2("f2_09[0]"),
  line18WorldwideTaxableIncome: p2("f2_10[0]"),
  line19Ratio: p2("f2_11[0]"),
  line20UsTax: p2("f2_12[0]"),
  line21Limitation: p2("f2_13[0]"),
  line22Section960Increase: p2("f2_14[0]"),
  line23TotalLimitation: p2("f2_15[0]"),
  line24PassiveCredit: p2("f2_16[0]"),
  line25Section951aCredit: p2("f2_17[0]"),
  line26ForeignBranchCredit: p2("f2_18[0]"),
  line27PassiveCredit: p2("f2_19[0]"),
  line28GeneralCredit: p2("f2_20[0]"),
  line32TotalCredits: p2("f2_24[0]"),
  line33SmallerCredit: p2("f2_25[0]"),
  line34BoycottReduction: p2("f2_26[0]"),
  line35ForeignTaxCredit: p2("f2_27[0]"),
} as const;

const RATIO_SCALE = 10_000n;

type Form1116Category = "passive" | "general" | "foreign_branch" | "section_951a";

interface PartFourBasketCredit {
  category: Form1116Category;
  allowedCreditCents: number;
}

interface BasketOptions {
  category: Form1116Category;
  label: string;
  combinedCreditCents: number;
  partFourBaskets?: readonly PartFourBasketCredit[];
}

export function form1116Ratio(numeratorCents: number, denominatorCents: number): string {
  if (numeratorCents <= 0 || denominatorCents <= 0) return "0.0000";
  if (numeratorCents >= denominatorCents) return "1.0000";
  const num = BigInt(numeratorCents);
  const den = BigInt(denominatorCents);
  const scaled = (num * RATIO_SCALE * 2n + den) / (den * 2n);
  if (scaled >= RATIO_SCALE) return "1.0000";
  return `0.${scaled.toString().padStart(4, "0")}`;
}

function activeBasket(form: Form1116PassiveResult | undefined): Form1116PassiveResult | undefined {
  if (!form) return undefined;
  const active = form.foreignTaxPaidCents > 0 || form.priorCarryforwardCents > 0 || form.carryforwardOutCents > 0;
  return active ? form : undefined;
}

export function form1116Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const { federal } = result;
  return (
    !!activeBasket(federal.form1116) ||
    !!activeBasket(federal.form1116General) ||
    !!activeBasket(federal.form1116ForeignBranch) ||
    !!activeBasket(federal.form1116Section951a)
  );
}

function mapBasket(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  f1116: Form1116PassiveResult,
  options: BasketOptions,
): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const F = federal.taxYear >= 2026 ? FORM_1116_2026_FIELDS : FORM_1116_FIELDS;

  const line1a = f1116.foreignPassiveIncomeCents;
  const line2 = f1116.relatedExpensesCents;
  const line3a = f1116.line3aDeductionCents;
  const line3b = 0;
  const line3c = sumSafeCents([line3a, line3b]);
  const line3d = f1116.grossForeignIncomeCents;
  const line3e = Math.max(line3d, f1116.worldwideGrossIncomeCents);
  const line3f = form1116Ratio(line3d, line3e);
  const line3g = f1116.allocatedDeductionCents;
  const line4a = f1116.line4aInterestCents;
  const line4b = f1116.line4bInterestCents;
  const line6 = sumSafeCents([line2, line3g, line4a, line4b]);
  const line7 = minus(line1a, line6);
  const line15 = line7;
  const line16 = f1116.qdcgAdjustmentApplied ? minus(f1116.adjustedForeignPassiveIncomeCents, f1116.foreignPassiveIncomeCents) : 0;
  const line17 = sumSafeCents([line15, line16]);
  const line18 = f1116.qdcgAdjustmentApplied ? f1116.adjustedWorldwideTaxableIncomeCents : f1116.worldwideTaxableIncomeCents;
  const line19 = form1116Ratio(Math.max(0, line17), line18);
  const line20 = f1116.regularTaxCents;
  const line21 = f1116.limitationCents;
  const line23 = line21;
  const line24 = f1116.allowedCreditCents;

  const includedDivs = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages
    ? input.form1099Divs
    : input.form1099Divs.filter((f) => f.owner !== "spouse");
  const categoryCheckbox =
    options.category === "general"
      ? F.categoryGeneral
      : options.category === "foreign_branch"
        ? F.categoryForeignBranch
        : options.category === "section_951a"
          ? F.categorySection951a
          : F.categoryPassive;
  const onlyRicDivs =
    options.category === "passive" &&
    includedDivs.some((d) => d.box7ForeignTaxPaidCents > 0) &&
    (input.foreignPassiveIncomeCents ?? 0) === 0;
  const line1aLabel =
    options.category === "general"
      ? "Foreign general category income"
      : options.category === "foreign_branch"
        ? "Foreign branch category income"
        : options.category === "section_951a"
          ? "Section 951A category income"
          : f1116.qdcgAdjustmentApplied
            ? "Foreign passive income (QDCG adjusted)"
            : "Foreign passive income";
  out.check(categoryCheckbox, true);
  out.note(F.countryColA, onlyRicDivs ? "RIC" : "Various");
  out.note(F.line1aDescription, line1aLabel);
  out.amount(F.line1aColA, line1a);
  out.amount(F.line1aTotal, line1a);
  out.amount(F.line2ColA, line2);
  out.amount(F.line3aColA, line3a);
  out.amount(F.line3bColA, line3b);
  out.amount(F.line3cColA, line3c);
  out.amount(F.line3dColA, line3d);
  out.amount(F.line3eColA, line3e);
  out.note(F.line3fColA, line3f);
  out.amount(F.line3gColA, line3g);
  out.amount(F.line4aColA, line4a);
  out.amount(F.line4bColA, line4b);
  out.amount(F.line6ColA, line6);
  out.amount(F.line6Total, line6);
  out.amount(F.line7NetForeignIncome, line7);

  const totalTaxesCents = sumSafeCents([f1116.foreignTaxPaidCents, f1116.priorCarryforwardCents]);
  out.check(F.partTwoPaid, true);
  out.check(F.partTwoAccrued, false);
  out.amount(F.partTwoRowADividendsUsd, f1116.foreignTaxPaidCents);
  out.amount(F.partTwoRowATotalUsd, f1116.foreignTaxPaidCents);
  out.amount(F.line8TotalForeignTaxes, f1116.foreignTaxPaidCents);

  out.amount(F.line9TaxesFromLine8, f1116.foreignTaxPaidCents);
  if (options.category !== "section_951a") {
    out.amount(F.line10Carryover, f1116.priorCarryforwardCents);
  }
  out.amount(F.line11TotalTaxes, totalTaxesCents);
  out.amount(F.line12Reduction, 0);
  out.amount(F.line13HighTaxKickout, 0);
  out.amount(F.line14AvailableTaxes, totalTaxesCents);
  out.amount(F.line15ForeignIncome, line15);
  out.amount(F.line16Adjustments, line16);
  out.amount(F.line17NetForeignIncome, line17);
  if (line17 > 0) {
    out.amount(F.line18WorldwideTaxableIncome, line18);
  }
  out.note(F.line19Ratio, line19);
  out.amount(F.line20UsTax, line20);
  out.amount(F.line21Limitation, line21);
  out.amount(F.line22Section960Increase, 0);
  out.amount(F.line23TotalLimitation, line23);
  out.amount(F.line24PassiveCredit, line24);

  let partFourConsistent = true;
  if (options.partFourBaskets) {
    for (const entry of options.partFourBaskets) {
      const partFourLine =
        entry.category === "section_951a"
          ? F.line25Section951aCredit
          : entry.category === "foreign_branch"
            ? F.line26ForeignBranchCredit
            : entry.category === "general"
              ? F.line28GeneralCredit
              : F.line27PassiveCredit;
      out.amount(partFourLine, entry.allowedCreditCents);
    }
    const line32 = options.combinedCreditCents;
    const line33 = Math.min(line20, line32);
    const line34 = 0;
    const line35 = minus(line33, line34);
    out.amount(F.line32TotalCredits, line32);
    out.amount(F.line33SmallerCredit, line33);
    out.amount(F.line34BoycottReduction, line34);
    out.amount(F.line35ForeignTaxCredit, line35);
    partFourConsistent = line35 === federal.foreignTaxCreditCents;
  }

  const expectedLine21 =
    line17 <= 0 || line18 <= 0
      ? 0
      : line17 >= line18
        ? line20
        : Number((BigInt(line20) * BigInt(line17) + BigInt(line18) / 2n) / BigInt(line18));
  const carryoverConsistent =
    options.category === "section_951a"
      ? f1116.carryforwardOutCents === 0
      : sumSafeCents([line24, f1116.carryforwardOutCents]) === totalTaxesCents;
  const consistent =
    line1a <= line3d &&
    Math.max(0, line17) === f1116.netForeignPassiveIncomeCents &&
    Math.abs(line21 - expectedLine21) <= 100 &&
    Math.min(totalTaxesCents, line23) === line24 &&
    Math.min(line20, line24) === line24 &&
    line24 === f1116.allowedCreditCents &&
    line20 === federal.incomeTaxCents &&
    options.combinedCreditCents === federal.foreignTaxCreditCents &&
    partFourConsistent &&
    carryoverConsistent;
  if (!consistent) {
    out.diverge(
      divergence(
        "FORM_1116_RECONCILIATION_MISMATCH",
        options.label,
        "its category credit or carryover does not reconcile with Schedule 3, line 1.",
      ),
    );
  }

  if (f1116.carryforwardOutCents > 0) {
    out.step({
      code: "FORM_1116_CARRYOVER_RECORDS",
      message: `Form 1116: retain records of the unused ${options.category} foreign tax credit for 1-year carryback or 10-year carryforward (Schedule B, Form 1116).`,
    });
  }
  if (line2 > 0) {
    out.step({ code: "FORM_1116_LINE_2_STATEMENT", message: "Form 1116: attach a statement that lists each expense included on line 2." });
  }
  out.step({
    code: "FORM_1116_COUNTRY_AND_DATES",
    message: "Form 1116: confirm country name(s), country of residence on line h, and date(s) paid in Part II before filing.",
  });

  return out.done();
}

function mergeManualSteps(primary: SupportingFormFields, copy: SupportingFormFields): void {
  for (const step of copy.manualSteps) {
    if (!primary.manualSteps.some((existing) => existing.code === step.code)) primary.manualSteps.push(step);
  }
}

export function mapForm1116Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const activeEntries = (
    [
      { basket: activeBasket(federal.form1116), category: "passive", suffix: "passive", title: "Passive" },
      { basket: activeBasket(federal.form1116General), category: "general", suffix: "general", title: "General" },
      {
        basket: activeBasket(federal.form1116ForeignBranch),
        category: "foreign_branch",
        suffix: "foreign_branch",
        title: "Foreign Branch",
      },
      { basket: activeBasket(federal.form1116Section951a), category: "section_951a", suffix: "section_951a", title: "Section 951A" },
    ] as const
  ).filter((entry): entry is typeof entry & { basket: Form1116PassiveResult } => entry.basket !== undefined);
  const first = activeEntries[0];
  if (!first) return supportingFieldWriter(federal.roundingMode).done();
  const combinedCreditCents = sumSafeCents(activeEntries.map((entry) => entry.basket.allowedCreditCents));
  const partFourBaskets: PartFourBasketCredit[] = activeEntries.map((entry) => ({
    category: entry.category,
    allowedCreditCents: entry.basket.allowedCreditCents,
  }));
  const primary = mapBasket(input, result, first.basket, {
    category: first.category,
    label: "Form 1116",
    combinedCreditCents,
    partFourBaskets,
  });
  if (primary.divergence || activeEntries.length === 1) return primary;
  const extraCopies: NonNullable<SupportingFormFields["extraCopies"]> = [];
  for (const entry of activeEntries.slice(1)) {
    const label = `Form 1116 (${entry.title})`;
    const copy = mapBasket(input, result, entry.basket, { category: entry.category, label, combinedCreditCents });
    if (copy.divergence) return copy;
    mergeManualSteps(primary, copy);
    extraCopies.push({ suffix: entry.suffix, label, values: copy });
  }
  primary.extraCopies = extraCopies;
  return primary;
}
