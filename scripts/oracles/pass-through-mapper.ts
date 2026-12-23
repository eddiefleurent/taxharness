import { sumSafeCents } from "../../src/tax/core/money.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { buildPolicyEngineInput, type PeriodValue, type PolicyEngineMapping } from "./mapper.js";

const sum = (amounts: readonly number[]) => sumSafeCents([...amounts]);

const PASS_THROUGH_DRAFT_KEYS: ReadonlySet<string> = new Set([
  "taxYear",
  "state",
  "filingStatus",
  "qualifyingSurvivingSpouse",
  "w2s",
  "scheduleK1s",
  "scheduleCNetProfitCents",
  "scheduleCOwner",
  "qbiW2WagesCents",
  "qbiUbiaCents",
  "qbiIsSstb",
  "qbiMaterialParticipation",
  "federalDependentCredits",
]);

const PASS_THROUGH_K1_KEYS: ReadonlySet<string> = new Set([
  "id",
  "entityName",
  "form",
  "owner",
  "limitedPartner",
  "materialParticipation",
  "ordinaryBusinessCents",
  "selfEmploymentEarningsCents",
  "qbiIncomeCents",
  "qbiW2WagesCents",
  "qbiUbiaCents",
  "qbiIsSstb",
]);

type Owner = "primary" | "spouse";

interface Business {
  owner: Owner;
  variable: "partnership_income" | "s_corp_income" | "self_employment_income";
  incomeCents: number;
  selfEmploymentCents: number;
  w2WagesCents: number;
  ubiaCents: number;
  isSstb: boolean;
}

function k1Gap(k1: NonNullable<TaxReturnInputDraft["scheduleK1s"]>[number]): string | undefined {
  const extra = Object.entries(k1).find(([key, value]) => !PASS_THROUGH_K1_KEYS.has(key) && Boolean(value));
  if (extra) return `K-1 field ${extra[0]} has no pass-through mapping`;
  if (k1.form === "1041") return "Estate and trust K-1s have no pass-through mapping";
  if (!k1.materialParticipation) return "Passive K-1 activities have no pass-through mapping";
  if ((k1.selfEmploymentEarningsCents ?? 0) < 0) return "K-1 self-employment losses have no pass-through mapping";
  if ((k1.ordinaryBusinessCents ?? 0) < 0) return "K-1 ordinary losses have no pass-through mapping";
  if ((k1.qbiIncomeCents ?? 0) !== (k1.ordinaryBusinessCents ?? 0)) {
    return "PolicyEngine derives QBI from business income, so K-1 QBI must equal ordinary business income";
  }
  if ((k1.form === "1120S" || k1.limitedPartner) && k1.selfEmploymentEarningsCents) {
    return "Only a general partner's K-1 can carry self-employment earnings";
  }
  return undefined;
}

function passThroughBusinesses(draft: TaxReturnInputDraft): Business[] {
  const businesses: Business[] = (draft.scheduleK1s ?? []).map((k1) => ({
    owner: k1.owner ?? "primary",
    variable: k1.form === "1120S" ? "s_corp_income" : "partnership_income",
    incomeCents: k1.ordinaryBusinessCents ?? 0,
    selfEmploymentCents: k1.selfEmploymentEarningsCents ?? 0,
    w2WagesCents: k1.qbiW2WagesCents ?? 0,
    ubiaCents: k1.qbiUbiaCents ?? 0,
    isSstb: k1.qbiIsSstb ?? false,
  }));
  if (draft.scheduleCNetProfitCents) {
    businesses.push({
      owner: draft.scheduleCOwner ?? "primary",
      variable: "self_employment_income",
      incomeCents: draft.scheduleCNetProfitCents,
      selfEmploymentCents: 0,
      w2WagesCents: draft.qbiW2WagesCents ?? 0,
      ubiaCents: draft.qbiUbiaCents ?? 0,
      isSstb: draft.qbiIsSstb ?? false,
    });
  }
  return businesses;
}

function passThroughGapFor(draft: TaxReturnInputDraft, businesses: readonly Business[]): string | undefined {
  const extra = Object.entries(draft).find(([key, value]) => !PASS_THROUGH_DRAFT_KEYS.has(key) && value !== undefined);
  if (extra) return `Return field ${extra[0]} has no pass-through mapping`;
  if (draft.state !== "none") return "The pass-through bridge compares federal tax only and needs state none";
  if ((draft.scheduleCNetProfitCents ?? 0) < 0 || draft.qbiMaterialParticipation === false) {
    return "Schedule C losses and passive Schedule C activity have no pass-through mapping";
  }
  for (const k1 of draft.scheduleK1s ?? []) {
    const gap = k1Gap(k1);
    if (gap) return gap;
  }
  const joint = (draft.filingStatus ?? "mfj") === "mfj" && !draft.qualifyingSurvivingSpouse;
  if (!joint && businesses.some((business) => business.owner === "spouse")) return "A spouse business needs a joint return";
  for (const owner of ["primary", "spouse"] as const) {
    const owned = businesses.filter((business) => business.owner === owner);
    if (owned.length < 2) continue;
    if (new Set(owned.map((business) => business.isSstb)).size > 1) {
      return "PolicyEngine holds one SSTB flag per person, so one owner cannot mix SSTB and other businesses";
    }
    if (owned.some((business) => business.w2WagesCents > 0 || business.ubiaCents > 0)) {
      return "PolicyEngine pools W-2 wages and UBIA per person, so one owner cannot have several wage-limited businesses";
    }
  }
  return undefined;
}

export function mapToPolicyEnginePassThrough(draft: TaxReturnInputDraft, taxsimid: number): PolicyEngineMapping {
  const businesses = passThroughBusinesses(draft);
  const scopeGap = passThroughGapFor(draft, businesses);
  if (scopeGap) return { scopeGap };
  const input = buildPolicyEngineInput(draft, taxsimid, 0, false);
  const { people } = input.situation;
  for (const [owner, person] of Object.entries(people)) {
    const owned = businesses.filter((business) => business.owner === owner);
    if (owned.length === 0) continue;
    const dollars = (amounts: number[]): PeriodValue => ({ [draft.taxYear]: sum(amounts) / 100 });
    for (const variable of new Set(owned.map((business) => business.variable))) {
      person[variable] = dollars(owned.filter((business) => business.variable === variable).map((business) => business.incomeCents));
    }
    person.partnership_self_employment_net_earnings = dollars(owned.map((business) => business.selfEmploymentCents));
    person.w2_wages_from_qualified_business = dollars(owned.map((business) => business.w2WagesCents));
    person.unadjusted_basis_qualified_property = dollars(owned.map((business) => business.ubiaCents));
    person.business_is_sstb = { [draft.taxYear]: owned.some((business) => business.isSstb) };
  }
  return { input };
}
