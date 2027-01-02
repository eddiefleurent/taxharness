import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import type { ImpactRow } from "./EditorKit.js";
import { isJoint, listOrUndefined, newRecordId, type Owner, pruned, removeAt, replaceAt, withField } from "./editor-patch.js";

type Draft = TaxReturnInputDraft;
type FlatKey = "educatorExpenses" | "studentLoanInterest" | "seHealthInsurance" | "seRetirement" | "form5695";
type Section<K extends FlatKey> = NonNullable<Draft[K]>;
export type HsaDraft = NonNullable<Draft["hsa"]>;
export type HsaCoverage = "none" | "self" | "family";
type IraPerson = NonNullable<NonNullable<Draft["iraDeduction"]>["primary"]>;
type SaversPerson = NonNullable<Draft["saversCredit"]>["primary"];
type AdoptionDraft = NonNullable<Draft["adoptionCredit"]>;
type AdoptionChild = NonNullable<AdoptionDraft["children"]>[number];
type AdoptionCarryforward = NonNullable<AdoptionDraft["carryforwards"]>[number];
type Form4684Draft = NonNullable<Draft["form4684"]>;
export type CasualtyEvent = NonNullable<Form4684Draft["sectionAEvents"]>[number];
type CasualtyProperty = CasualtyEvent["properties"][number];

const SECTION_SEEDS: { [K in FlatKey]: Section<K> } = {
  educatorExpenses: {},
  studentLoanInterest: {},
  seHealthInsurance: {},
  seRetirement: {},
  form5695: {},
};

export const ENERGY_CREDIT_LAST_COST_YEAR = 2025;

export function setSectionField<K extends FlatKey, F extends keyof Section<K>>(
  input: Draft,
  key: K,
  field: F,
  value: Section<K>[F] | undefined,
): Draft {
  const current: Section<K> = input[key] ?? SECTION_SEEDS[key];
  return withField(input, key, pruned(withField(current, field, value)));
}

function hasSpouseW2CodeW(input: Draft): boolean {
  return (input.w2s ?? []).some(
    (w2) => w2.owner === "spouse" && (w2.box12 ?? []).some((item) => item.code === "W" && item.amountCents > 0),
  );
}

function pruneHsa(input: Draft, hsa: HsaDraft): HsaDraft | undefined {
  const cleaned = pruned(hsa);
  if (!cleaned) return undefined;
  if (cleaned.spouseCoverage !== "none") return cleaned;
  const needsExplicitNone =
    cleaned.coverage !== undefined ||
    (cleaned.spouseDirectContributionsCents ?? 0) > 0 ||
    (cleaned.spousePriorYearExcessHsaCents ?? 0) > 0 ||
    hasSpouseW2CodeW(input);
  if (needsExplicitNone) return cleaned;
  const { spouseCoverage: _none, ...rest } = cleaned;
  return pruned(rest);
}

export function setHsaCoverage(input: Draft, coverage: HsaCoverage): Draft {
  if (coverage === "none") {
    const hsa = input.hsa;
    if (!hsa) return input;
    const {
      coverage: _coverage,
      directContributionsCents: _direct,
      age55OrOlder: _age55,
      eligibleMonths: _months,
      lastMonthRule: _lastMonth,
      medicareStartMonth: _medicare,
      primaryFamilyLimitCents: _familyLimit,
      ...kept
    } = hsa;
    return withField(input, "hsa", pruneHsa(input, kept));
  }
  return { ...input, hsa: { ...input.hsa, coverage } };
}

export function setHsaSpouseCoverage(input: Draft, coverage: HsaCoverage): Draft {
  if (coverage === "none") {
    const hsa = input.hsa;
    if (!hsa) return input;
    const {
      spouseCoverage: _coverage,
      spouseAge55OrOlder: _age55,
      spouseEligibleMonths: _months,
      spouseLastMonthRule: _lastMonth,
      spouseMedicareStartMonth: _medicare,
      ...kept
    } = hsa;
    return withField(input, "hsa", pruneHsa(input, { ...kept, spouseCoverage: "none" }));
  }
  if (!isJoint(input)) return input;
  return { ...input, hsa: { ...input.hsa, spouseCoverage: coverage } };
}

export function setHsaField<F extends keyof HsaDraft>(input: Draft, field: F, value: HsaDraft[F] | undefined): Draft {
  const hsa = input.hsa;
  return hsa ? withField(input, "hsa", pruneHsa(input, withField(hsa, field, value))) : input;
}

export function clearSpouseHsaAmounts(input: Draft): Draft {
  const hsa = input.hsa;
  if (!hsa) return input;
  const {
    spouseDirectContributionsCents: _direct,
    spousePriorYearExcessHsaCents: _excess,
    spouseLastMonthRuleFailureCents: _lastMonth,
    spouseQhfdFailureCents: _qhfd,
    ...kept
  } = hsa;
  return withField(input, "hsa", pruneHsa(input, kept));
}

export function setIraField<F extends keyof IraPerson>(input: Draft, who: Owner, field: F, value: IraPerson[F] | undefined): Draft {
  const ira = input.iraDeduction ?? {};
  const person: IraPerson = ira[who] ?? {};
  return withField(input, "iraDeduction", pruned(withField(ira, who, pruned(withField(person, field, value)))));
}

export function setSaversField<F extends keyof SaversPerson>(
  input: Draft,
  who: Owner,
  field: F,
  value: SaversPerson[F] | undefined,
): Draft {
  const savers = input.saversCredit ?? { primary: {} };
  const person: SaversPerson = savers[who] ?? {};
  const next = withField(person, field, value);
  const updated = who === "primary" ? { ...savers, primary: next } : withField(savers, "spouse", pruned(next));
  const empty = Object.keys(updated.primary).length === 0 && updated.spouse === undefined;
  return withField(input, "saversCredit", empty ? undefined : updated);
}

function withAdoption(
  input: Draft,
  children: readonly AdoptionChild[],
  carryforwards: readonly AdoptionCarryforward[],
  mfsLivedApartException = input.adoptionCredit?.mfsLivedApartException,
): Draft {
  const apart = input.filingStatus === "mfs" && mfsLivedApartException === true;
  if (children.length === 0 && carryforwards.length === 0 && !apart) return withField(input, "adoptionCredit", undefined);
  return {
    ...input,
    adoptionCredit: { children: [...children], carryforwards: [...carryforwards], ...(apart ? { mfsLivedApartException: true } : {}) },
  };
}

export function setAdoptionMfsException(input: Draft, value: boolean): Draft {
  return withAdoption(input, input.adoptionCredit?.children ?? [], input.adoptionCredit?.carryforwards ?? [], value);
}

export function addAdoptionChild(input: Draft): Draft {
  const children = input.adoptionCredit?.children ?? [];
  return withAdoption(
    input,
    [...children, { id: newRecordId("adoption-child", children.length) }],
    input.adoptionCredit?.carryforwards ?? [],
  );
}

export function setAdoptionChildField<F extends keyof AdoptionChild>(
  input: Draft,
  index: number,
  field: F,
  value: AdoptionChild[F] | undefined,
): Draft {
  const children = input.adoptionCredit?.children ?? [];
  const child = children[index];
  if (!child) return input;
  return withAdoption(input, replaceAt(children, index, withField(child, field, value)), input.adoptionCredit?.carryforwards ?? []);
}

export function removeAdoptionChild(input: Draft, index: number): Draft {
  return withAdoption(input, removeAt(input.adoptionCredit?.children ?? [], index), input.adoptionCredit?.carryforwards ?? []);
}

export function addAdoptionCarryforward(input: Draft): Draft {
  const carryforwards = input.adoptionCredit?.carryforwards ?? [];
  return withAdoption(input, input.adoptionCredit?.children ?? [], [...carryforwards, { originYear: input.taxYear - 1, amountCents: 0 }]);
}

export function setAdoptionCarryforward(input: Draft, index: number, patch: Partial<AdoptionCarryforward>): Draft {
  const carryforwards = input.adoptionCredit?.carryforwards ?? [];
  const current = carryforwards[index];
  if (!current) return input;
  return withAdoption(input, input.adoptionCredit?.children ?? [], replaceAt(carryforwards, index, { ...current, ...patch }));
}

export function removeAdoptionCarryforward(input: Draft, index: number): Draft {
  return withAdoption(input, input.adoptionCredit?.children ?? [], removeAt(input.adoptionCredit?.carryforwards ?? [], index));
}

function withCasualtyEvents(input: Draft, events: readonly CasualtyEvent[]): Draft {
  const current: Form4684Draft = input.form4684 ?? {};
  const next = withField(current, "sectionAEvents", listOrUndefined(events));
  return withField(input, "form4684", pruned(next));
}

export function addCasualtyEvent(input: Draft): Draft {
  const events = input.form4684?.sectionAEvents ?? [];
  return withCasualtyEvents(input, [...events, { description: `Disaster ${events.length + 1}`, properties: [{}] }]);
}

export function setCasualtyEventField<F extends Exclude<keyof CasualtyEvent, "properties">>(
  input: Draft,
  index: number,
  field: F,
  value: CasualtyEvent[F] | undefined,
): Draft {
  const events = input.form4684?.sectionAEvents ?? [];
  const event = events[index];
  return event ? withCasualtyEvents(input, replaceAt(events, index, withField(event, field, value))) : input;
}

export function removeCasualtyEvent(input: Draft, index: number): Draft {
  return withCasualtyEvents(input, removeAt(input.form4684?.sectionAEvents ?? [], index));
}

function withEventProperties(input: Draft, index: number, properties: readonly CasualtyProperty[]): Draft {
  const events = input.form4684?.sectionAEvents ?? [];
  const event = events[index];
  if (!event) return input;
  if (properties.length === 0) return removeCasualtyEvent(input, index);
  return withCasualtyEvents(input, replaceAt(events, index, { ...event, properties: [...properties] }));
}

export function addCasualtyProperty(input: Draft, index: number): Draft {
  return withEventProperties(input, index, [...(input.form4684?.sectionAEvents?.[index]?.properties ?? []), {}]);
}

export function removeCasualtyProperty(input: Draft, index: number, propertyIndex: number): Draft {
  return withEventProperties(input, index, removeAt(input.form4684?.sectionAEvents?.[index]?.properties ?? [], propertyIndex));
}

export function setCasualtyPropertyField<F extends keyof CasualtyProperty>(
  input: Draft,
  index: number,
  propertyIndex: number,
  field: F,
  value: CasualtyProperty[F] | undefined,
): Draft {
  const properties = input.form4684?.sectionAEvents?.[index]?.properties ?? [];
  const property = properties[propertyIndex];
  return property ? withEventProperties(input, index, replaceAt(properties, propertyIndex, withField(property, field, value))) : input;
}

export function breaksImpact(result: TaxCalculationResult | null | undefined): ImpactRow[] | null {
  if (!result) return null;
  const federal = result.federal;
  const breaks = federal.individualBreaks;
  const creditsCents = sumSafeCents([
    breaks?.saversCredit?.creditCents ?? 0,
    breaks?.adoptionCredit?.nonrefundableCreditCents ?? 0,
    breaks?.adoptionCredit?.refundableCreditCents ?? 0,
    breaks?.form5695?.totalCreditCents ?? 0,
  ]);
  return [
    { key: "adjustments", label: "Adjustments to income (Schedule 1)", cents: federal.adjustmentsCents },
    { key: "agi", label: "Adjusted gross income", cents: federal.agiCents },
    { key: "credits", label: "Credits from this section", cents: creditsCents },
    { key: "total-tax", label: "Total tax", cents: federal.totalTaxCents },
  ];
}

function joinedIssue(prefix: string, values: readonly (number | undefined)[]): string[] {
  return values.some((value) => (value ?? 0) > 0) ? [prefix] : [];
}

export function validateBreaks(input: Draft): string[] {
  const issues: string[] = [];
  if (!isJoint(input)) {
    const hsa = input.hsa;
    issues.push(
      ...joinedIssue("Spouse HSA amounts only count on a joint return.", [hsa?.spouseDirectContributionsCents]),
      ...joinedIssue("Spouse educator expenses only count on a joint return.", [input.educatorExpenses?.spouseExpensesCents]),
    );
  }
  (input.form4684?.sectionAEvents ?? []).forEach((event, index) => {
    const label = event.description ?? `Disaster ${index + 1}`;
    if (event.properties.some((property) => (property.fmvAfterCents ?? 0) > (property.fmvBeforeCents ?? 0))) {
      issues.push(`${label}: the value after the disaster is higher than the value before it.`);
    }
  });
  return issues;
}
