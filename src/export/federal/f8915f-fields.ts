import { classify1099RDistributionAccount } from "../../tax/core/form-1099r-helpers.js";
import { makeLineMath } from "../../tax/core/line-math.js";
import { sumSafeCents } from "../../tax/core/money.js";
import { FEDERAL_YEAR_TABLES } from "../../tax/core/params.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { isCoveredTraditionalDistribution } from "../../tax/form-8606.js";
import { divergence, positive, returnParams, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;
const p3 = (path: string) => `topmostSubform[0].Page3[0].${path}`;

function yearCheckbox(prefix: "c1_1" | "c1_2", startYear: number, year: number): string | undefined {
  const index = year - startYear;
  return index >= 0 && index <= 7 ? p1(`${prefix}[${index}]`) : undefined;
}

const FORM_8915F_COMMON_FIELDS = {
  name: p1("f1_01[0]"),
  ssn: p1("f1_02[0]"),
  itemA2025: p1("c1_1[4]"),
  itemAOtherBox: p1("c1_1[8]"),
  itemAOtherText: p1("f1_03[0]"),
  itemBOtherBox: p1("c1_2[8]"),
  itemBOtherText: p1("f1_04[0]"),
  itemCFema1: p1("f1_05[0]"),
  itemCFema2: p1("f1_06[0]"),
  itemCFema3: p1("f1_07[0]"),
  itemCFema4: p1("f1_08[0]"),
  itemCFema5: p1("f1_09[0]"),
  itemCFema6: p1("f1_10[0]"),
  part1Disaster1Fema: p2("Table1_Part1[0].Row1[0].f2_01[0]"),
  part1Disaster2Fema: p2("Table1_Part1[0].Row2[0].f2_04[0]"),
  part1MoreThanTwoDisasters: p2("c2_1[0]"),
  line1aColB: p2("Table_Lines1-5[0].Row1a[0].f2_09[0]"),
  line1bColB: p2("Table_Lines1-5[0].Row1b[0].f2_11[0]"),
  line1cColB: p2("Table_Lines1-5[0].Row1c[0].f2_13[0]"),
  line1dColB: p2("Table_Lines1-5[0].Row1d[0].f2_15[0]"),
  line1eColB: p2("Table_Lines1-5[0].Row1e[0].f2_17[0]"),
  line2ColA: p2("Table_Lines1-5[0].Row2[0].f2_18[0]"),
  line2ColB: p2("Table_Lines1-5[0].Row2[0].f2_19[0]"),
  line3ColA: p2("Table_Lines1-5[0].Row3[0].f2_20[0]"),
  line3ColB: p2("Table_Lines1-5[0].Row3[0].f2_21[0]"),
  line4ColA: p2("Table_Lines1-5[0].Row4[0].f2_22[0]"),
  line4ColB: p2("Table_Lines1-5[0].Row4[0].f2_23[0]"),
  line8No: p3("c3_1[0]"),
  line8Yes: p3("c3_1[1]"),
  line8PlanQualified: p3("f3_01[0]"),
  line9PlanCost: p3("f3_02[0]"),
  line10PlanTaxable: p3("f3_03[0]"),
  line11ElectOut: p3("Line11_ReadOrder[0].c3_2[0]"),
  line11PlanCurrentYear: p3("f3_04[0]"),
  line12PlanPriorSpread: p3("f3_05[0]"),
  line13PlanTotalIncome: p3("f3_06[0]"),
  line14PlanRepayments: p3("f3_07[0]"),
  line15PlanTaxableThisYear: p3("f3_08[0]"),
  line16Yes: p3("c3_3[0]"),
  line16No: p3("c3_3[1]"),
  line17Yes: p3("c3_4[0]"),
  line17No: p3("c3_4[1]"),
  line18Form8606Line15b: p3("f3_09[0]"),
  line19Form8606Line25b: p3("f3_10[0]"),
  line20IraNon8606: p3("f3_11[0]"),
  line21IraTaxable: p3("f3_12[0]"),
  line22ElectOut: p3("Line22_ReadOrder[0].c3_5[0]"),
  line22IraCurrentYear: p3("f3_13[0]"),
  line23IraPriorSpread: p3("f3_14[0]"),
  line24IraTotalIncome: p3("f3_15[0]"),
  line25IraRepayments: p3("f3_16[0]"),
  line26IraTaxableThisYear: p3("f3_17[0]"),
} as const;

export const FORM_8915F_FIELDS = {
  ...FORM_8915F_COMMON_FIELDS,
  itemB2025: p1("c1_2[5]"),
  line5aColA: p2("Table_Lines1-5[0].Row5a[0].f2_22[0]"),
  line5bColA: p2("Table_Lines1-5[0].Row5b[0].f2_24[0]"),
  line5bColB: p2("Table_Lines1-5[0].Row5b[0].f2_25[0]"),
  line6TotalQualified: p2("f2_26[0]"),
  line7TaxableExcess: p2("f2_27[0]"),
} as const;

const FORM_8915F_FIELDS_2026 = {
  ...FORM_8915F_COMMON_FIELDS,
  line5aColA: p2("Table_Lines1-5[0].Row5a[0].f2_24[0]"),
  line5bColA: p2("Table_Lines1-5[0].Row5b[0].f2_26[0]"),
  line5cColA: p2("Table_Lines1-5[0].Row5c[0].f2_28[0]"),
  line5cColB: p2("Table_Lines1-5[0].Row5c[0].f2_29[0]"),
  line6TotalQualified: p2("f2_30[0]"),
  line7TaxableExcess: p2("f2_31[0]"),
} as const;

export function form8915FFieldsForYear(taxYear: 2026): typeof FORM_8915F_FIELDS_2026;
export function form8915FFieldsForYear(taxYear: number): typeof FORM_8915F_FIELDS | typeof FORM_8915F_FIELDS_2026;
export function form8915FFieldsForYear(taxYear: number) {
  return taxYear >= 2026 ? FORM_8915F_FIELDS_2026 : FORM_8915F_FIELDS;
}

const ITEM_C_FIELDS = [
  FORM_8915F_FIELDS.itemCFema1,
  FORM_8915F_FIELDS.itemCFema2,
  FORM_8915F_FIELDS.itemCFema3,
  FORM_8915F_FIELDS.itemCFema4,
  FORM_8915F_FIELDS.itemCFema5,
  FORM_8915F_FIELDS.itemCFema6,
] as const;

interface Owner8915FMapping {
  owner: "primary" | "spouse";
  values: SupportingFormFields;
  totalQualifiedCents: number;
  totalDeferredCents: number;
  missingDisasterId: boolean;
  hasRothIra: boolean;
}

function mapOwner8915F(owner: "primary" | "spouse", input: TaxReturnInput, result: TaxCalculationResult): Owner8915FMapping | undefined {
  const { federal } = result;
  const partOne = owner === "spouse" ? federal.form5329?.spouse?.partOne : federal.form5329?.primary.partOne;
  if (!partOne || (partOne.disasterDistributionCents <= 0 && partOne.disasterDeferredIncomeCents <= 0)) return undefined;

  const ownerForms = input.form1099Rs.filter((form) => {
    const formOwner = form.owner === "spouse" ? "spouse" : "primary";
    return formOwner === owner && !form.isRothConversion && form.qualifiedDisasterRecoveryDistribution === true;
  });
  const active = ownerForms.flatMap((form, index) => {
    const line = partOne.disasterLines[index];
    return line && line.paidCents > 0 ? [{ form, line }] : [];
  });
  const activeForms = active.map(({ form }) => form);
  if (activeForms.length === 0) return undefined;

  const out = supportingFieldWriter(federal.roundingMode);
  const math = makeLineMath(federal.roundingMode);
  const yearParams = FEDERAL_YEAR_TABLES[input.taxYear].form5329;
  const ownerForm8606 = owner === "spouse" ? federal.spouseForm8606 : federal.form8606;
  const F = form8915FFieldsForYear(input.taxYear);

  const itemABox = yearCheckbox("c1_1", 2021, federal.taxYear);
  if (itemABox) out.check(itemABox);
  else {
    out.check(F.itemAOtherBox);
    out.note(F.itemAOtherText, String(federal.taxYear));
  }
  const itemBBox = yearCheckbox("c1_2", input.taxYear >= 2026 ? 2021 : 2020, federal.taxYear);
  if (itemBBox) out.check(itemBBox);
  else {
    out.check(F.itemBOtherBox);
    out.note(F.itemBOtherText, String(federal.taxYear));
  }

  const disasterKeys = new Map<string, number>();
  const namedDisasters: string[] = [];
  let missingDisasterId = false;
  for (const form of activeForms) {
    const key = form.disasterId ?? "default";
    if (!form.disasterId) missingDisasterId = true;
    else if (!namedDisasters.includes(form.disasterId)) namedDisasters.push(form.disasterId);
    const prior = math.line(form.priorDisasterExclusionUsedCents ?? 0);
    disasterKeys.set(key, Math.max(disasterKeys.get(key) ?? 0, prior));
  }

  for (let i = 0; i < Math.min(namedDisasters.length, ITEM_C_FIELDS.length); i += 1) {
    const fema = namedDisasters[i];
    const field = ITEM_C_FIELDS[i];
    if (fema && field) out.note(field, fema);
  }
  if (namedDisasters[0]) out.note(F.part1Disaster1Fema, namedDisasters[0]);
  if (namedDisasters[1]) out.note(F.part1Disaster2Fema, namedDisasters[1]);
  if (disasterKeys.size > 2) out.check(F.part1MoreThanTwoDisasters);

  let priorUsedCount = 0;
  let newDisasterCount = 0;
  let totalPriorUsedCents = 0;
  for (const prior of disasterKeys.values()) {
    if (prior > 0) {
      priorUsedCount += 1;
      totalPriorUsedCents = sumSafeCents([totalPriorUsedCents, prior]);
    } else {
      newDisasterCount += 1;
    }
  }
  const priorCapCents = priorUsedCount * yearParams.disasterPerEventCapCents;
  const line1cCents = positive(sumSafeCents([priorCapCents, -totalPriorUsedCents]));
  const line1dCents = newDisasterCount * yearParams.disasterPerEventCapCents;
  const line1eCents = sumSafeCents([line1cCents, line1dCents]);

  if (totalPriorUsedCents > 0) {
    out.amount(F.line1aColB, priorCapCents);
    out.amount(F.line1bColB, totalPriorUsedCents);
    out.amount(F.line1cColB, line1cCents);
    out.nonZero(F.line1dColB, line1dCents);
  }
  out.amount(F.line1eColB, line1eCents);

  let nonIraColACents = 0;
  let nonIraColBCents = 0;
  let nonIraTaxableCents = 0;
  let nonIraDeferredCents = 0;
  let tradIraColACents = 0;
  let tradIraColBCents = 0;
  let rothIraColACents = 0;
  let rothIraColBCents = 0;
  let rothIraTaxableCents = 0;
  let iraDeferredCents = 0;
  let iraForm8606EligibleCents = 0;
  let iraNon8606EligibleCents = 0;
  const line7Cents = sumSafeCents(partOne.disasterLines.map((line) => line.excessTaxableCents));

  for (const { form, line } of active) {
    const { paidCents: paid, qualifiedCents: qualified, qualifiedTaxableCents: eligible, deferredCents: deferred } = line;
    const account = classify1099RDistributionAccount(form);
    if (account === "non_ira_plan") {
      nonIraColACents = sumSafeCents([nonIraColACents, paid]);
      nonIraColBCents = sumSafeCents([nonIraColBCents, qualified]);
      nonIraTaxableCents = sumSafeCents([nonIraTaxableCents, eligible]);
      nonIraDeferredCents = sumSafeCents([nonIraDeferredCents, deferred]);
    } else if (account === "roth_ira") {
      rothIraColACents = sumSafeCents([rothIraColACents, paid]);
      rothIraColBCents = sumSafeCents([rothIraColBCents, qualified]);
      rothIraTaxableCents = sumSafeCents([rothIraTaxableCents, eligible]);
      iraDeferredCents = sumSafeCents([iraDeferredCents, deferred]);
    } else {
      tradIraColACents = sumSafeCents([tradIraColACents, paid]);
      tradIraColBCents = sumSafeCents([tradIraColBCents, qualified]);
      iraDeferredCents = sumSafeCents([iraDeferredCents, deferred]);
      if (ownerForm8606 && isCoveredTraditionalDistribution(form)) {
        iraForm8606EligibleCents = sumSafeCents([iraForm8606EligibleCents, eligible]);
      } else {
        iraNon8606EligibleCents = sumSafeCents([iraNon8606EligibleCents, eligible]);
      }
    }
  }

  out.nonZero(F.line2ColA, nonIraColACents);
  out.nonZero(F.line2ColB, nonIraColBCents);
  out.nonZero(F.line3ColA, tradIraColACents);
  out.nonZero(F.line3ColB, tradIraColBCents);
  out.nonZero(F.line4ColA, rothIraColACents);
  out.nonZero(F.line4ColB, rothIraColBCents);

  const line5bColACents = sumSafeCents([nonIraColACents, tradIraColACents, rothIraColACents]);
  const line6Cents = sumSafeCents([nonIraColBCents, tradIraColBCents, rothIraColBCents]);
  if (input.taxYear >= 2026) {
    out.amount(FORM_8915F_FIELDS_2026.line5aColA, line5bColACents);
    out.amount(FORM_8915F_FIELDS_2026.line5cColA, line5bColACents);
    out.amount(FORM_8915F_FIELDS_2026.line5cColB, line6Cents);
  } else {
    out.amount(FORM_8915F_FIELDS.line5bColA, line5bColACents);
    out.amount(FORM_8915F_FIELDS.line5bColB, line6Cents);
  }
  out.amount(F.line6TotalQualified, line6Cents);
  out.nonZero(F.line7TaxableExcess, line7Cents);

  const iraTotalQualifiedCents = sumSafeCents([tradIraColBCents, rothIraColBCents]);
  const iraTaxableCents = sumSafeCents([iraForm8606EligibleCents, iraNon8606EligibleCents, rothIraTaxableCents]);
  const totalDeferredCents = sumSafeCents([nonIraDeferredCents, iraDeferredCents]);
  const ownerElectOut = ownerForms.some((form) => form.electOutOfThreeYearDisasterSpread);
  const electOutMismatch = nonIraTaxableCents > 0 && iraTaxableCents > 0 && (nonIraDeferredCents === 0) !== (iraDeferredCents === 0);

  if (nonIraColBCents > 0) {
    const nonIraCurrentYearCents = sumSafeCents([nonIraTaxableCents, -nonIraDeferredCents]);
    out.check(F.line8Yes);
    out.amount(F.line8PlanQualified, nonIraColBCents);
    out.nonZero(F.line9PlanCost, sumSafeCents([nonIraColBCents, -nonIraTaxableCents]));
    out.amount(F.line10PlanTaxable, nonIraTaxableCents);
    if (ownerElectOut) out.check(F.line11ElectOut);
    out.amount(F.line11PlanCurrentYear, nonIraCurrentYearCents);
    out.amount(F.line13PlanTotalIncome, nonIraCurrentYearCents);
    out.amount(F.line15PlanTaxableThisYear, nonIraCurrentYearCents);
  } else {
    out.check(F.line8No);
  }

  if (iraTotalQualifiedCents > 0) {
    const iraCurrentYearCents = sumSafeCents([iraTaxableCents, -iraDeferredCents]);
    out.check(F.line16Yes);
    if (iraForm8606EligibleCents > 0 || rothIraColBCents > 0) {
      out.check(F.line17Yes);
      out.nonZero(F.line18Form8606Line15b, iraForm8606EligibleCents);
      out.nonZero(F.line19Form8606Line25b, rothIraTaxableCents);
      out.nonZero(F.line20IraNon8606, iraNon8606EligibleCents);
    } else {
      out.check(F.line17No);
      out.amount(F.line20IraNon8606, iraNon8606EligibleCents);
    }
    out.amount(F.line21IraTaxable, iraTaxableCents);
    if (ownerElectOut) out.check(F.line22ElectOut);
    out.amount(F.line22IraCurrentYear, iraCurrentYearCents);
    out.amount(F.line24IraTotalIncome, iraCurrentYearCents);
    out.amount(F.line26IraTaxableThisYear, iraCurrentYearCents);
  } else {
    out.check(F.line16No);
  }

  if (electOutMismatch || line6Cents !== partOne.disasterDistributionCents || totalDeferredCents !== partOne.disasterDeferredIncomeCents) {
    out.diverge(
      divergence(
        "FORM_8915F_MISMATCH",
        "Form 8915-F",
        "its qualified disaster distribution or 3-year spread totals do not reconcile with the return.",
      ),
    );
  }

  return {
    owner,
    values: out.done(),
    totalQualifiedCents: line6Cents,
    totalDeferredCents,
    missingDisasterId,
    hasRothIra: rothIraColBCents > 0,
  };
}

export function form8915fTriggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const f5329 = result.federal.form5329;
  return (f5329?.totalDisasterDistributionCents ?? 0) > 0 || (f5329?.totalDisasterDeferredIncomeCents ?? 0) > 0;
}

export function mapForm8915FFields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  if (!form8915fTriggered(input, result)) return out.done();

  const includeSpouse = returnParams(input).includesSpouseWages;
  const owners: Owner8915FMapping[] = [];
  const primary = mapOwner8915F("primary", input, result);
  if (primary) owners.push(primary);
  if (includeSpouse) {
    const spouse = mapOwner8915F("spouse", input, result);
    if (spouse) owners.push(spouse);
  }

  const totalQualified = sumSafeCents(owners.map((entry) => entry.totalQualifiedCents));
  const totalDeferred = sumSafeCents(owners.map((entry) => entry.totalDeferredCents));
  if (
    owners.length === 0 ||
    totalQualified !== (federal.form5329?.totalDisasterDistributionCents ?? 0) ||
    totalDeferred !== (federal.form5329?.totalDisasterDeferredIncomeCents ?? 0)
  ) {
    out.diverge(
      divergence("FORM_8915F_MISMATCH", "Form 8915-F", "its qualified disaster totals do not reconcile with Form 1040 retirement income."),
    );
    return out.done();
  }

  const [first, second] = owners;
  if (!first) return out.done();
  const done: SupportingFormFields = { ...first.values, manualSteps: [...first.values.manualSteps] };

  if (second) {
    if (second.values.divergence) done.divergence ??= second.values.divergence;
    done.extraCopies = [{ suffix: "spouse", label: "Form 8915-F (Spouse)", values: second.values }];
    done.manualSteps.push({
      code: "FORM_8915F_SPOUSE_IDENTITY",
      message:
        "Form 8915-F: enter the primary taxpayer's name and SSN on the first Form 8915-F and the spouse's name and SSN on the second Form 8915-F.",
    });
  } else if (first.owner === "spouse") {
    done.manualSteps.push({
      code: "FORM_8915F_SPOUSE_IDENTITY",
      message: "Form 8915-F: enter the spouse's name and SSN on the attached Form 8915-F.",
    });
  }

  if (owners.some((entry) => entry.missingDisasterId)) {
    done.manualSteps.push({
      code: "FORM_8915F_FEMA_DETAILS",
      message:
        "Form 8915-F: enter the FEMA disaster declaration number (Item C) and declaration/beginning dates (Part I table) before filing.",
    });
  }

  if (owners.some((entry) => entry.hasRothIra)) {
    done.manualSteps.push({
      code: "FORM_8915F_ROTH_FORM_8606_PART3",
      message:
        "Form 8915-F: complete Form 8606 Part III (lines 19-25b) for qualified disaster Roth IRA distributions and confirm Form 8915-F line 19 matches Form 8606 line 25b before filing.",
    });
  }

  return done;
}
