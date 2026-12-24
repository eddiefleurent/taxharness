import type { TaxReturnInputDraft } from "../../../src/tax/core/schemas.js";
import { sumSafeCents } from "../../../src/tax/engine.js";
import type { Fields } from "./fields.js";
import type { PriorReturnFacts } from "./prior-return.js";

export const QUALIFYING_CHILD_RELATIONSHIPS: ReadonlySet<string> = new Set([
  "son",
  "daughter",
  "stepson",
  "stepdaughter",
  "stepchild",
  "foster child",
  "brother",
  "sister",
  "stepbrother",
  "stepsister",
  "grandson",
  "granddaughter",
  "grandchild",
  "niece",
  "nephew",
  "half brother",
  "half sister",
  "child",
]);

export function age(fields: Fields, key: string, applyJan1Rule = false): number | undefined {
  const raw = fields.value(key);
  if (raw === undefined) return undefined;
  const date = typeof raw === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw) : null;
  if (!date) throw new Error(`Invalid date at ${fields.path}.${key}`);
  const jan1Bonus = applyJan1Rule && date[2] === "01" && date[3] === "01" ? 1 : 0;
  return 2025 - Number(date[1]) + jan1Bonus;
}

export function familyInputs(
  data: Fields,
  form: Fields,
  primary?: number,
  spouse?: number,
  priorReturn?: PriorReturnFacts,
): Partial<TaxReturnInputDraft> & { rowToDependentIndex: (number | undefined)[] } {
  const joint = form.value("filing_status") === "married_jointly";
  const hasSsn = data.value("has_ssn") === true;
  const primaryClaimable = form.value("tp_dependent") === true;
  const spouseClaimable = joint && form.value("sp_dependent") === true;
  const claiming = form.value("tp_elects_to_claim_dependent_credit") !== false;
  const dependents: NonNullable<TaxReturnInputDraft["federalDependentCredits"]>["dependents"] = [];
  const rowToDependentIndex: (number | undefined)[] = [];
  let qualifyingForEicCount = 0;
  const dependentRows = form.list("dependent_detail");
  for (const [rowIndex, row] of dependentRows.entries()) {
    rowToDependentIndex.push(undefined);
    const years = age(row, "dependent_date_of_birth");
    const months = row.value("dependent_months_lived_in_us") ?? row.value("dependent_months_lived");
    const disabled = row.value("dependent_disabled") === true;
    const student = row.value("dependent_student_for_5_plus_months") === true;
    const citizen = row.value("dependent_us_citizen_national_or_resident_alien") === true;
    const lived = typeof months === "number" && months > 6;
    const rawSsn = row.value("dependent_ssn");
    const ssnDigits = typeof rawSsn === "string" ? rawSsn.replace(/\D/g, "") : "";
    const ownRelationship = row.value("dependent_relationship");
    const hasSsnMap = Boolean(
      ssnDigits && priorReturn?.dependentRelationshipsBySsn && ssnDigits in priorReturn.dependentRelationshipsBySsn,
    );
    const relationship =
      typeof ownRelationship === "string" && ownRelationship.trim()
        ? ownRelationship.trim()
        : hasSsnMap
          ? priorReturn?.dependentRelationshipsBySsn?.[ssnDigits]
          : priorReturn?.dependentRelationships[rowIndex];
    const relationshipPasses = relationship === undefined || QUALIFYING_CHILD_RELATIONSHIPS.has(relationship.toLowerCase());
    const child =
      relationshipPasses &&
      lived &&
      (disabled || (years !== undefined && years < (student ? 24 : 19) && years < Math.max(primary ?? 0, joint ? (spouse ?? 0) : 0)));
    const relative =
      row.value("dependent_relative_gross_income_eq_or_above_threshold") === false && row.value("dependent_supported_by_tp") === true;
    const married = row.value("dependent_married") === true;
    if (child && citizen && !married) qualifyingForEicCount += 1;
    if (!claiming || !citizen || married || !(relative || (child && row.value("dependent_supported_themselves") !== true))) continue;
    dependents.push({
      age: years,
      isDisabled: disabled,
      qualifyingChildUnder17: child && years !== undefined && years < 17,
      meetsCitizenshipRequirement: citizen,
      tin: hasSsn ? ("work_ssn" as const) : undefined,
      eicDetails: { qualifyingForEic: child, disabled, monthsInUs: typeof months === "number" ? months : undefined },
    });
    rowToDependentIndex[rowToDependentIndex.length - 1] = dependents.length - 1;
  }
  if (dependents.length || qualifyingForEicCount > 0)
    data.warnings.push(
      priorReturn?.dependentRelationships.length
        ? "Applied prior-year 1040 dependent relationships to the IRC 32(c)(3) qualifying-child relationship test. Assumed listed dependents share the return's SSN eligibility. Assumed no special Schedule 8812 situations. Verify individual TINs and residency."
        : "Assumed listed dependents meet relationship tests and share the return's SSN eligibility. Assumed no special Schedule 8812 situations. Verify individual TINs and residency.",
    );
  const qualifyingChildrenCount = qualifyingForEicCount;
  const ages = [primary ?? 0, joint ? (spouse ?? 0) : 0];
  const eligible =
    hasSsn &&
    (qualifyingChildrenCount > 0 || (!primaryClaimable && !spouseClaimable)) &&
    form.value("main_home_not_us") !== true &&
    form.value("nonresident_alien") !== true &&
    form.value("eic_not_allowed") !== true;
  const tin = hasSsn ? ("work_ssn" as const) : undefined;
  return {
    rowToDependentIndex,
    primaryClaimable,
    spouseClaimable,
    primaryBlind: form.value("tp_blind") === true || (form.raw("tp_blind") === undefined && priorReturn?.taxpayerBlind === true),
    spouseBlind: joint && (form.value("sp_blind") === true || (form.raw("sp_blind") === undefined && priorReturn?.spouseBlind === true)),
    qualifyingSurvivingSpouse: form.value("filing_status") === "qualifying_widower",
    federalDependentCredits: dependents.length
      ? { specialSituations: false, primaryTin: tin, spouseTin: joint ? tin : undefined, dependents }
      : undefined,
    earnedIncomeCredit: eligible
      ? {
          qualifyingChildrenCount,
          meetsAgeAndResidencyRules: qualifyingChildrenCount > 0 || ages.some((a) => a >= 25 && a < 65),
          canBeClaimedAsDependent: primaryClaimable || spouseClaimable,
          isQualifyingChildOfAnother: false,
        }
      : undefined,
  };
}

export function illinoisInputs(data: Fields, form: Fields, followStatedNo = false) {
  const property = data.group("il_sch_ilicr");
  const educationExpensesCents = sumSafeCents(
    property
      .group("il_step2_section_b")
      .list("il_il_education_credit")
      .map((student) => {
        const total = student.dollars("student_total");
        student.ignore(...Object.keys(student.data).filter((key) => key !== "student_total"));
        student.finish();
        return total;
      }),
  );
  const expenses = data.group("il_sch_il1299_c").group("il_step2");
  const propertyTaxCents = Math.max(
    0,
    sumSafeCents([
      gateStatedNo(property, "paid_property_tax", property.dollars("step2_property_tax"), followStatedNo),
      -gateStatedNo(property, "paid_property_tax", property.dollars("step2_business_prop_tax_deduction_amt"), followStatedNo),
    ]),
  );
  property.ignore("paid_property_tax");
  const result = {
    propertyTaxCents,
    primaryEducatorCents: expenses.dollars("materials_supplies_credit_pri_qualified_exp"),
    spouseEducatorCents: expenses.dollars("materials_supplies_credit_spo_qualified_exp"),
    useTaxCents: gateStatedNo(form, "paid_use_tax", form.dollars("use_tax"), followStatedNo),
  };
  form.ignore("paid_use_tax");
  const ilScheduleMOtherAdditionsCents = sumSafeCents(
    data.list("il_sch_ilk1_p").map((k1) => {
      k1.value("steps1_and2_share_percentage_input");
      const cents = k1.dollars("step5_fed_tax_exempt_interest_inc_input");
      k1.finish();
      return cents;
    }),
  );
  property.finish();
  expenses.finish();
  return { ilCredits: result, ilEducationExpensesCents: educationExpensesCents, ilScheduleMOtherAdditionsCents };
}

export function nyModifications(form: Fields) {
  const additions = form.group("ny_part1_ind_additions");
  const subtractions = form.group("ny_part1_ind_subtractions");
  const result = {
    welfareSurchargeCents: additions.dollars("health_ins_welfare_surcharge_addback"),
    businessTaxAddbackCents: additions.dollars("sch_c_tax_addback"),
    helpInterestCents: subtractions.dollars("ny_help_interest_subtraction"),
  };
  additions.finish();
  subtractions.finish();
  form.finish();
  return result;
}

export function statedYes(value: unknown): boolean {
  return value === true || (typeof value === "string" && value.trim().toLowerCase() === "yes");
}

export function statedNo(value: unknown): boolean {
  return value === false || (typeof value === "string" && value.trim().toLowerCase() === "no");
}

export function gateStatedNo(fields: Fields, flag: string, amount: number, followStatedNo: boolean): number {
  if (!statedNo(fields.value(flag)) || amount === 0) return amount;
  fields.warnings.push(`Contradiction at ${fields.path}.${flag}: ${followStatedNo ? "followed No" : "used stated amount"}`);
  return followStatedNo ? 0 : amount;
}

export function nyLocalResidencyInputs(form: Fields, useTaxCents: number): TaxReturnInputDraft["nyLocalResidency"] {
  form.value("lived_in_nyc");
  form.value("lived_in_yonkers");
  const jointNycResident = form.value("joint_full_year_nyc_resident");
  const tpNycResident = form.value("tp_full_year_nyc_resident");
  const spNycResident = form.value("sp_full_year_nyc_resident");
  const jointYonkersResident = form.value("joint_full_year_yonkers_resident");
  const tpYonkersResident = form.value("tp_full_year_yonkers_resident");
  const spYonkersResident = form.value("sp_full_year_yonkers_resident");
  const nycFullYearResident = statedYes(jointNycResident) || (statedYes(tpNycResident) && !statedNo(spNycResident));
  const yonkersFullYearResident = statedYes(jointYonkersResident) || (statedYes(tpYonkersResident) && !statedNo(spYonkersResident));
  if (!nycFullYearResident && !yonkersFullYearResident && useTaxCents === 0) return undefined;
  return {
    ...(nycFullYearResident ? { nycFullYearResident: true } : {}),
    ...(yonkersFullYearResident ? { yonkersFullYearResident: true } : {}),
    useTaxCents,
  };
}

export function dependentCareEntries(data: Fields) {
  const care = data.group("irs2441");
  const entries = care.list("qualifying_person_grp").map((row) => {
    const amount = row.dollars("qualifying_expenses_paid");
    const person = row.value("person");
    row.finish();
    return { amount, person: typeof person === "string" ? person : undefined };
  });
  care.finish();
  return entries;
}

export function nycUnder4CareExpenses(
  careEntries: readonly { amount: number; person?: string }[],
  dependents: readonly { age?: number }[],
  rowToDependentIndex?: readonly (number | undefined)[],
): number {
  return sumSafeCents(
    careEntries.map(({ amount, person }) => {
      const match = person ? /^dependent_detail#dependent_(\d+)$/.exec(person) : null;
      const rowIndex = match ? Number(match[1]) - 1 : -1;
      const dependentIndex = rowToDependentIndex ? rowToDependentIndex[rowIndex] : rowIndex >= 0 ? rowIndex : undefined;
      const dep = dependentIndex !== undefined ? dependents[dependentIndex] : undefined;
      return dep?.age !== undefined && dep.age < 4 ? amount : 0;
    }),
  );
}
