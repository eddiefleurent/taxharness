import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type {
  Form5329OwnerResult,
  Form5329PartFourOwnerResult,
  Form5329PartNineOwnerResult,
  Form5329PartOneOwnerResult,
  Form5329PartThreeOwnerResult,
  HsaDeductionResult,
} from "../../tax/index.js";
import { makeLineMath } from "../../tax/index.js";
import type { FormFieldValues } from "../field-format.js";
import { hsaScheduleTwoAmounts } from "./f1040s2-fields.js";
import { type Form5329PartTwoAmounts, form5329PartTwoAmounts } from "./f5329-part2.js";
import { divergence, minus, positive, returnParams, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (n: number) => `topmostSubform[0].Page1[0].f1_${n}[0]`;
const p2 = (n: number) => `topmostSubform[0].Page2[0].f2_${n}[0]`;
const p3 = (n: number) => `topmostSubform[0].Page3[0].f3_${n}[0]`;

export const FORM_5329_FIELDS = {
  line1EarlyDistributions: p1(9),
  line2ExceptionCode: p1(10),
  line2ExcludedAmount: p1(11),
  line3SubjectToTax: p1(12),
  line4AdditionalTax: p1(13),
  line5EducationDistributions: p1(14),
  line6EducationExceptions: p1(15),
  line7EducationSubjectToTax: p1(16),
  line8EducationAdditionalTax: p1(17),
  line9PriorYearExcess: p1(18),
  line10UnusedLimit: p1(19),
  line11TaxableDistributions: p1(20),
  line12PriorExcessDistributions: p1(21),
  line13TotalReductions: p1(22),
  line14RemainingPriorExcess: p1(23),
  line15CurrentYearExcess: p1(24),
  line16TotalExcess: p1(25),
  line17AdditionalTax: p1(26),
  line18PriorYearExcess: p1(27),
  line19UnusedLimit: p1(28),
  line20RothDistributions: p1(29),
  line21TotalReductions: p1(30),
  line22RemainingPriorExcess: p1(31),
  line23CurrentYearExcess: p1(32),
  line24TotalExcess: p1(33),
  line25AdditionalTax: p1(34),
  line42PriorYearExcess: p2(17),
  line43UnusedLimit: p2(18),
  line44HsaDistributions: p2(19),
  line45TotalReductions: p2(20),
  line46RemainingPriorExcess: p2(21),
  line47CurrentYearExcess: p2(22),
  line48TotalExcess: p2(23),
  line49AdditionalTax: p2(24),
  line52aRmdTimely: p3(1),
  line52bRmdOther: p3(2),
  line53aDistributedTimely: p3(3),
  line53bDistributedOther: p3(4),
  line54aTaxTimely: p3(5),
  line54bTaxOther: p3(6),
  line55TotalRmdTax: p3(7),
} as const;

export type Form5329FieldMap = Record<keyof typeof FORM_5329_FIELDS, string>;

type HsaAccount = HsaDeductionResult["primary"];

export function hasHsaPartSevenActivity(acct: HsaAccount | undefined): boolean {
  return !!acct && (acct.priorYearExcessCents > 0 || acct.excessContributionCents > 0 || acct.excessContributionExciseCents > 0);
}

interface OwnerCopySpec {
  owner: "primary" | "spouse";
  partOne?: Form5329PartOneOwnerResult;
  partThree?: Form5329PartThreeOwnerResult;
  partFour?: Form5329PartFourOwnerResult;
  partNine?: Form5329PartNineOwnerResult;
  partTwo?: Form5329PartTwoAmounts;
  hsaAcct: HsaAccount | undefined;
  yearEndValueCents: number | undefined;
}

function buildOwnerSpecs(input: TaxReturnInput, result: TaxCalculationResult): OwnerCopySpec[] {
  const { federal } = result;
  const params = returnParams(input);
  const specs: OwnerCopySpec[] = [];
  const primary5329: Form5329OwnerResult | undefined = federal.form5329?.primary;
  const primaryHsa = federal.hsa?.primary;
  const partTwo = form5329PartTwoAmounts(federal.form1099Q);
  const mapsPartTwo = partTwo.line5DistributionsCents > 0 || partTwo.line8AdditionalTaxCents > 0;
  if (primary5329?.hasActivity || hasHsaPartSevenActivity(primaryHsa) || partTwo.line8AdditionalTaxCents > 0) {
    specs.push({
      owner: "primary",
      partOne: primary5329?.partOne,
      partThree: primary5329?.partThree,
      partFour: primary5329?.partFour,
      partNine: primary5329?.partNine,
      ...(mapsPartTwo && { partTwo }),
      hsaAcct: primaryHsa,
      yearEndValueCents: input.hsa?.yearEndAccountValueCents,
    });
  }
  if (params.includesSpouseWages) {
    const spouse5329: Form5329OwnerResult | undefined = federal.form5329?.spouse;
    const spouseHsa = federal.hsa?.spouse;
    if (spouse5329?.hasActivity || hasHsaPartSevenActivity(spouseHsa)) {
      specs.push({
        owner: "spouse",
        partOne: spouse5329?.partOne,
        partThree: spouse5329?.partThree,
        partFour: spouse5329?.partFour,
        partNine: spouse5329?.partNine,
        hsaAcct: spouseHsa,
        yearEndValueCents: input.hsa?.spouseYearEndAccountValueCents,
      });
    }
  }
  return specs;
}

export function form5329Triggered(input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const { federal } = result;
  if (federal.earlyDistributionPenaltyCents > 0) return true;
  if ((federal.form1099Q?.totalAdditionalTaxCents ?? 0) > 0) return true;
  if ((federal.form5329?.totalPartThreeTaxCents ?? 0) > 0) return true;
  if ((federal.form5329?.totalPartFourTaxCents ?? 0) > 0) return true;
  if ((federal.form5329?.totalPartNineTaxCents ?? 0) > 0) return true;
  if (federal.form5329?.primary.hasActivity || federal.form5329?.spouse?.hasActivity) return true;
  if (hasHsaPartSevenActivity(federal.hsa?.primary) || hasHsaPartSevenActivity(federal.hsa?.spouse)) return true;
  return buildOwnerSpecs(input, result).length > 0;
}

function mapOwnerCopy(
  spec: OwnerCopySpec,
  roundingMode: TaxCalculationResult["federal"]["roundingMode"],
  F: Form5329FieldMap,
): { values: FormFieldValues; totalTaxCents: number; hasUncodedException: boolean; divergenceCode?: string } {
  const out = supportingFieldWriter(roundingMode);
  const math = makeLineMath(roundingMode);
  let divergenceCode: string | undefined;
  let totalTaxCents = 0;

  if (spec.partOne?.hasActivity) {
    const {
      line1EarlyDistributionsCents: line1,
      line2ExcludedAmountCents: line2,
      line2ExceptionCode,
      line3SubjectToTaxCents: line3,
      line4AdditionalTaxCents: line4,
    } = spec.partOne;
    out.amount(F.line1EarlyDistributions, line1);
    if (line2ExceptionCode) out.note(F.line2ExceptionCode, line2ExceptionCode);
    out.amount(F.line2ExcludedAmount, line2);
    out.amount(F.line3SubjectToTax, line3);
    out.amount(F.line4AdditionalTax, line4);
    if (minus(line1, line2) !== line3) {
      divergenceCode = "FORM_5329_PART_I_ARITHMETIC";
    }
    totalTaxCents = sumSafeCents([totalTaxCents, line4]);
  }

  if (spec.partTwo) {
    const {
      line5DistributionsCents: line5,
      line6ExceptionsCents: line6,
      line7SubjectToTaxCents: line7,
      line8AdditionalTaxCents: line8,
    } = spec.partTwo;
    out.amount(F.line5EducationDistributions, line5);
    if (line6 > 0) out.amount(F.line6EducationExceptions, line6);
    out.amount(F.line7EducationSubjectToTax, line7);
    out.amount(F.line8EducationAdditionalTax, line8);
    if (minus(line5, line6) !== line7) {
      divergenceCode ??= "FORM_5329_PART_II_ARITHMETIC";
    }
    totalTaxCents = sumSafeCents([totalTaxCents, line8]);
  }

  if (spec.partThree?.hasActivity) {
    const p3 = spec.partThree;
    out.amount(F.line9PriorYearExcess, p3.line9PriorYearExcessCents);
    if (p3.line9PriorYearExcessCents > 0) {
      out.amount(F.line10UnusedLimit, p3.line10UnusedLimitCents);
      out.amount(F.line11TaxableDistributions, p3.line11TaxableDistributionsCents);
      out.amount(F.line12PriorExcessDistributions, p3.line12PriorExcessDistributionsCents);
      out.amount(F.line13TotalReductions, p3.line13TotalReductionsCents);
      out.amount(F.line14RemainingPriorExcess, p3.line14RemainingPriorExcessCents);
    }
    out.amount(F.line15CurrentYearExcess, p3.line15CurrentYearExcessCents);
    out.amount(F.line16TotalExcess, p3.line16TotalExcessCents);
    out.amount(F.line17AdditionalTax, p3.line17AdditionalTaxCents);
    const expectedLine14 = positive(minus(p3.line9PriorYearExcessCents, p3.line13TotalReductionsCents));
    const expectedLine16 = sumSafeCents([expectedLine14, p3.line15CurrentYearExcessCents]);
    const expectedBase =
      p3.yearEndTraditionalIraValueCents === undefined ? expectedLine16 : Math.min(expectedLine16, p3.yearEndTraditionalIraValueCents);
    const expectedTax = math.applyRationalRate(expectedBase, 3n, 50n);
    if (
      p3.line14RemainingPriorExcessCents !== expectedLine14 ||
      p3.line16TotalExcessCents !== expectedLine16 ||
      p3.line17AdditionalTaxCents !== expectedTax
    ) {
      divergenceCode ??= "FORM_5329_PART_III_MISMATCH";
    }
    totalTaxCents = sumSafeCents([totalTaxCents, p3.line17AdditionalTaxCents]);
  }

  if (spec.partFour?.hasActivity) {
    const p4 = spec.partFour;
    out.amount(F.line18PriorYearExcess, p4.line18PriorYearExcessCents);
    if (p4.line18PriorYearExcessCents > 0) {
      out.amount(F.line19UnusedLimit, p4.line19UnusedLimitCents);
      out.amount(F.line20RothDistributions, p4.line20RothDistributionsCents);
      out.amount(F.line21TotalReductions, p4.line21TotalReductionsCents);
      out.amount(F.line22RemainingPriorExcess, p4.line22RemainingPriorExcessCents);
    }
    out.amount(F.line23CurrentYearExcess, p4.line23CurrentYearExcessCents);
    out.amount(F.line24TotalExcess, p4.line24TotalExcessCents);
    out.amount(F.line25AdditionalTax, p4.line25AdditionalTaxCents);
    const expectedLine22 = positive(minus(p4.line18PriorYearExcessCents, p4.line21TotalReductionsCents));
    const expectedLine24 = sumSafeCents([expectedLine22, p4.line23CurrentYearExcessCents]);
    const expectedBase = p4.yearEndRothIraValueCents === undefined ? expectedLine24 : Math.min(expectedLine24, p4.yearEndRothIraValueCents);
    const expectedTax = math.applyRationalRate(expectedBase, 3n, 50n);
    if (
      p4.line22RemainingPriorExcessCents !== expectedLine22 ||
      p4.line24TotalExcessCents !== expectedLine24 ||
      p4.line25AdditionalTaxCents !== expectedTax
    ) {
      divergenceCode ??= "FORM_5329_PART_IV_MISMATCH";
    }
    totalTaxCents = sumSafeCents([totalTaxCents, p4.line25AdditionalTaxCents]);
  }

  const acct = spec.hsaAcct;
  if (acct && hasHsaPartSevenActivity(acct)) {
    const line42 = acct.priorYearExcessCents;
    const line43 = acct.priorYearExcessAbsorbedCents;
    const line44 = acct.taxableDistributionCents;
    const line45 = sumSafeCents([line43, line44]);
    const line46 = positive(minus(line42, line45));
    const line47 = positive(minus(acct.excessContributionCents, line46));
    const line48 = sumSafeCents([line46, line47]);
    const line49 = acct.excessContributionExciseCents;

    out.amount(F.line42PriorYearExcess, line42);
    if (line42 > 0) {
      out.amount(F.line43UnusedLimit, line43);
      out.amount(F.line44HsaDistributions, line44);
      out.amount(F.line45TotalReductions, line45);
      out.amount(F.line46RemainingPriorExcess, line46);
    }
    out.amount(F.line47CurrentYearExcess, line47);
    out.amount(F.line48TotalExcess, line48);
    out.amount(F.line49AdditionalTax, line49);

    const expectedRemainingPrior = minus(minus(line42, acct.priorYearExcessReducedByDistributionsCents), acct.priorYearExcessAbsorbedCents);
    const exciseBase = spec.yearEndValueCents === undefined ? line48 : Math.min(line48, math.line(spec.yearEndValueCents));
    const expectedExcise = math.applyRationalRate(exciseBase, 3n, 50n);
    if (line46 !== expectedRemainingPrior || line48 !== acct.excessContributionCents || line49 !== expectedExcise) {
      divergenceCode ??= "FORM_5329_PART_VII_MISMATCH";
    }
    totalTaxCents = sumSafeCents([totalTaxCents, line49]);
  }

  if (spec.partNine?.hasActivity) {
    const p9 = spec.partNine;
    if (p9.line52aCents > 0 || p9.line53aCents > 0 || p9.line54aCents > 0) {
      out.amount(F.line52aRmdTimely, p9.line52aCents);
      out.amount(F.line53aDistributedTimely, p9.line53aCents);
      out.amount(F.line54aTaxTimely, p9.line54aCents);
    }
    if (p9.line52bCents > 0 || p9.line53bCents > 0 || p9.line54bCents > 0) {
      out.amount(F.line52bRmdOther, p9.line52bCents);
      out.amount(F.line53bDistributedOther, p9.line53bCents);
      out.amount(F.line54bTaxOther, p9.line54bCents);
    }
    out.amount(F.line55TotalRmdTax, p9.line55AdditionalTaxCents);
    if (sumSafeCents([p9.line54aCents, p9.line54bCents]) !== p9.line55AdditionalTaxCents) {
      divergenceCode ??= "FORM_5329_PART_IX_MISMATCH";
    }
    totalTaxCents = sumSafeCents([totalTaxCents, p9.line55AdditionalTaxCents]);
  }

  const done = out.done();
  return {
    values: { text: done.text, checkboxes: done.checkboxes, warnings: done.warnings },
    totalTaxCents,
    hasUncodedException: Boolean(spec.partOne?.hasUncodedException),
    ...(divergenceCode && { divergenceCode }),
  };
}

export function mapForm5329WithFields(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  fields: Form5329FieldMap,
  schedule2Target: string,
): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const specs = buildOwnerSpecs(input, result);
  if (specs.length === 0) return out.done();

  const mapped = specs.map((spec) => ({ spec, copy: mapOwnerCopy(spec, federal.roundingMode, fields) }));
  const totalPartOneTax = sumSafeCents(mapped.map((m) => m.spec.partOne?.line4AdditionalTaxCents ?? 0));
  const totalPartThreeTax = sumSafeCents(mapped.map((m) => m.spec.partThree?.line17AdditionalTaxCents ?? 0));
  const totalPartFourTax = sumSafeCents(mapped.map((m) => m.spec.partFour?.line25AdditionalTaxCents ?? 0));
  const totalPartNineTax = sumSafeCents(mapped.map((m) => m.spec.partNine?.line55AdditionalTaxCents ?? 0));
  const totalPartTwoTax = sumSafeCents(mapped.map((m) => m.spec.partTwo?.line8AdditionalTaxCents ?? 0));
  const totalMappedTax = sumSafeCents(mapped.map((m) => m.copy.totalTaxCents));
  const expectedSchedule2Line8 = sumSafeCents([
    federal.earlyDistributionPenaltyCents,
    federal.form5329?.totalPartThreeTaxCents ?? 0,
    federal.form5329?.totalPartFourTaxCents ?? 0,
    federal.form5329?.totalPartNineTaxCents ?? 0,
    hsaScheduleTwoAmounts(federal).excessContributionExciseCents,
    federal.form1099Q?.totalAdditionalTaxCents ?? 0,
  ]);

  if (
    totalPartOneTax !== federal.earlyDistributionPenaltyCents ||
    totalPartTwoTax !== (federal.form1099Q?.totalAdditionalTaxCents ?? 0) ||
    totalPartThreeTax !== (federal.form5329?.totalPartThreeTaxCents ?? 0) ||
    totalPartFourTax !== (federal.form5329?.totalPartFourTaxCents ?? 0) ||
    totalPartNineTax !== (federal.form5329?.totalPartNineTaxCents ?? 0) ||
    totalMappedTax !== expectedSchedule2Line8
  ) {
    out.diverge(divergence("FORM_5329_SCHEDULE_2_MISMATCH", "Form 5329", `its additional tax does not reconcile to ${schedule2Target}.`));
  }

  const [first, second] = mapped;
  if (!first) return out.done();
  if (first.copy.divergenceCode) {
    out.diverge(
      divergence(
        first.copy.divergenceCode,
        "Form 5329",
        "its Part I, Part II, Part III, Part IV, Part VII, or Part IX lines do not reconcile with the return.",
      ),
    );
  }
  const done = out.done();
  done.text = first.copy.values.text;
  done.checkboxes = first.copy.values.checkboxes;

  if (second) {
    if (second.copy.divergenceCode) {
      done.divergence ??= divergence(
        second.copy.divergenceCode,
        "Form 5329",
        "the spouse Form 5329 lines do not reconcile with the return.",
      );
    }
    done.extraCopies = [{ suffix: "spouse", label: "Form 5329 (Spouse)", values: second.copy.values }];
    done.manualSteps.push({
      code: "FORM_5329_SPOUSE_IDENTITY",
      message:
        "Form 5329: enter the primary taxpayer's name and SSN on the first Form 5329 and the spouse's name and SSN on the second Form 5329.",
    });
  } else if (first.spec.owner === "spouse") {
    done.manualSteps.push({
      code: "FORM_5329_SPOUSE_IDENTITY",
      message: "Form 5329: enter the spouse's name and SSN as the individual subject to the additional tax on the attached Form 5329.",
    });
  }

  if (mapped.some((m) => m.copy.hasUncodedException)) {
    done.manualSteps.push({
      code: "FORM_5329_EXCEPTION_CODE",
      message:
        "Form 5329, line 2: enter the applicable 2-digit exception number from the Form 5329 instructions for the excluded early distribution.",
    });
  }

  return done;
}

export function mapForm5329Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  return mapForm5329WithFields(input, result, FORM_5329_FIELDS, "Schedule 2, line 8");
}
