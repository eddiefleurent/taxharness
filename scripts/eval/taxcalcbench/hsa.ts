import type { Form1099Sa, TaxReturnInputDraft } from "../../../src/tax/core/schemas.js";
import * as familyHelpers from "./family.js";
import type { Fields } from "./fields.js";

type Coverage = "family" | "self";
type Gate = (data: Fields, flag: string, amount: number, followStatedNo: boolean) => number;

interface OwnerCoverage {
  coverage: Coverage;
  months: number;
  over55: boolean;
}

function monthCount(fields: Fields, key: string): number {
  const value = fields.value(key);
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? Math.min(12, value) : 0;
}

function ownerCoverage(hsa: Fields, partial: Fields, suffix: "TP" | "SP"): OwnerCoverage | undefined {
  const status = hsa.value(`hsaLastMonthRuleStatus${suffix}`);
  const base: Coverage | undefined = status === "FAMILY" ? "family" : status === "SELF" || status === "SELF_ONLY" ? "self" : undefined;
  const over55Months =
    monthCount(partial, `hsaMonthsOver55NoMedSelf${suffix}`) + monthCount(partial, `hsaMonthsOver55NoMedFamily${suffix}`);
  const selfMonths = monthCount(partial, `hsaMonthsCoverSelf${suffix}`);
  const familyMonths = monthCount(partial, `hsaMonthsCoverFamily${suffix}`);
  const months = Math.min(12, selfMonths + familyMonths);
  if (months === 0) {
    if (familyHelpers.statedNo(hsa.value(`hsaStatusChange${suffix === "TP" ? "DurYrTP" : "DurYrSP"}`))) {
      return base ? { coverage: base, months: 12, over55: false } : undefined;
    }
    return undefined;
  }
  if (selfMonths > 0 && familyMonths > 0)
    hsa.warnings.push("HSA coverage changed between self-only and family during the year. Limit uses the longer coverage type.");
  return { coverage: familyMonths >= selfMonths ? "family" : "self", months, over55: over55Months > 0 };
}

export function hsaInputs(
  data: Fields,
  followStatedNo: boolean,
  gate: Gate,
  primaryAge?: number,
  spouseAge?: number,
): TaxReturnInputDraft["hsa"] {
  const hsaFields = data.group("hsa");
  const partial = data.group("hsa_addtl");
  const directContributionsCents = gate(data, "hsa_credits_screen", hsaFields.dollars("hsaContribCurYrTP"), followStatedNo);
  const spouseDirectContributionsCents = gate(data, "hsa_credits_screen", hsaFields.dollars("hsaContribCurYrSP"), followStatedNo);
  const primary = ownerCoverage(hsaFields, partial, "TP");
  const spouse = ownerCoverage(hsaFields, partial, "SP");
  const familyLimit = hsaFields.dollars("hsaMFSAllowContrib");
  partial.ignore("hsaMo4AddtlContNoMedTP", "hsaMo4AddtlContNoMedSP");
  partial.finish();
  hsaFields.finish();
  const supported = primary && (directContributionsCents || spouseDirectContributionsCents) && (!spouseDirectContributionsCents || spouse);
  if (!supported) {
    if (directContributionsCents || spouseDirectContributionsCents) data.warnings.push("HSA contributions lack supported coverage details");
    return undefined;
  }
  return {
    coverage: primary.coverage,
    directContributionsCents,
    spouseDirectContributionsCents,
    spouseCoverage: spouse?.coverage,
    eligibleMonths: primary.months,
    spouseEligibleMonths: spouse?.months ?? 12,
    age55OrOlder: (primaryAge ?? 0) >= 55 || primary.over55,
    spouseAge55OrOlder: (spouseAge ?? 0) >= 55 || spouse?.over55 === true,
    primaryFamilyLimitCents: familyLimit || undefined,
  };
}

export function hsaDistributionHints(data: Fields) {
  const group = data.group("hsa_dist");
  function owner(suffix: "TP" | "SP") {
    group.ignore(`hsaDistsFromDeadNonSpouse${suffix}`);
    return {
      expenses: Math.max(0, group.dollars(`unreimbQualMedExpOR${suffix}`)),
      rollover: Math.max(0, group.dollars(`hsaRollover${suffix}`)),
      exception: group.dollars(`qualMedExpDisp${suffix}`),
    };
  }
  const hints = { primary: owner("TP"), spouse: owner("SP") };
  group.finish();
  return hints;
}

export function applyHsaDistributions(forms: Form1099Sa[], hints?: ReturnType<typeof hsaDistributionHints>): Form1099Sa[] {
  if (!hints) return forms;
  const remaining = { primary: { ...hints.primary }, spouse: { ...hints.spouse } };
  const eligible = (form: Form1099Sa) =>
    (!form.accountType || form.accountType === "hsa") && !["4", "5", "6"].includes(form.distributionCode ?? "");
  for (const form of forms) {
    if (!eligible(form)) continue;
    const budget = remaining[form.owner];
    budget.expenses = Math.max(0, budget.expenses - form.qualifiedMedicalExpensesCents);
    budget.rollover = Math.max(0, budget.rollover - form.rolloverCents);
  }
  return forms.map((form) => {
    if (!eligible(form)) return form;
    const budget = remaining[form.owner];
    const gross = form.box1GrossDistributionCents;
    const additionalTaxException = form.additionalTaxException || (gross > 0 && budget.exception >= gross);
    if (additionalTaxException) budget.exception = Math.max(0, budget.exception - gross);
    const allocated = Math.min(Math.max(0, gross - form.rolloverCents - form.qualifiedMedicalExpensesCents), budget.rollover);
    const rolloverCents = form.rolloverCents + allocated;
    budget.rollover -= allocated;
    const expenses = Math.min(Math.max(0, gross - rolloverCents - form.qualifiedMedicalExpensesCents), budget.expenses);
    budget.expenses -= expenses;
    return { ...form, rolloverCents, additionalTaxException, qualifiedMedicalExpensesCents: form.qualifiedMedicalExpensesCents + expenses };
  });
}
