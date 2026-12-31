import type { TaxReturnInputDraft } from "./core/schemas.js";
import type { PriorYearCarryoverExtract } from "./filed-packet-evidence.js";

type ScalarField =
  | "priorShortTermLossCarryforwardCents"
  | "priorLongTermLossCarryforwardCents"
  | "priorQbiLossCarryforwardCents"
  | "priorQbiSstbLossCarryforwardCents"
  | "priorYearAmtCreditCents"
  | "priorYearNonActivePassiveLossCents";

const SCALARS: ReadonlyArray<readonly [ScalarField, (e: PriorYearCarryoverExtract) => number | undefined, string]> = [
  ["priorShortTermLossCarryforwardCents", (e) => e.shortTermLossCarryforwardCents, "short-term capital loss carryover"],
  ["priorLongTermLossCarryforwardCents", (e) => e.longTermLossCarryforwardCents, "long-term capital loss carryover"],
  ["priorQbiLossCarryforwardCents", (e) => e.qbiLossCarryforwardCents, "QBI loss carryforward"],
  ["priorQbiSstbLossCarryforwardCents", (e) => e.qbiSstbLossCarryforwardCents, "SSTB QBI loss carryforward"],
  ["priorYearAmtCreditCents", (e) => e.amtCreditCarryforwardCents, "Form 8801 credit carryforward"],
  ["priorYearNonActivePassiveLossCents", (e) => e.passiveLossCarryforwardCents, "Form 8582 suspended loss"],
];

interface HydrateCarryoverOptions {
  overwrite?: boolean;
}

export function hydrateCarryovers<T extends Partial<TaxReturnInputDraft>>(
  existing: T,
  extract: PriorYearCarryoverExtract,
  options: HydrateCarryoverOptions = {},
): { nextInput: T; warnings: string[] } {
  const overwrite = options.overwrite === true;
  const next: T = { ...existing };
  const warnings: string[] = [];
  const kept = (label: string) => warnings.push(`Kept your entered ${label}. The prior-year return shows a different amount.`);
  const empty = (value: number | undefined) => value === undefined || value === 0;
  for (const [field, read, label] of SCALARS) {
    const incoming = read(extract);
    if (incoming === undefined) continue;
    const current = existing[field];
    if (empty(current) || overwrite) next[field] = incoming;
    else if (current !== incoming) kept(label);
  }
  const pre = extract.nolPre2018CarryforwardCents;
  const post = extract.nolPost2017CarryforwardCents;
  if (pre !== undefined || post !== undefined) {
    const nol = { ...existing.nolCarryforward };
    for (const [key, incoming] of [
      ["pre2018CarryforwardCents", pre],
      ["post2017CarryforwardCents", post],
    ] as const) {
      if (incoming === undefined) continue;
      if (empty(nol[key]) || overwrite) nol[key] = incoming;
      else if (nol[key] !== incoming) kept("net operating loss carryforward");
    }
    next.nolCarryforward = nol;
  }
  const basis = extract.primaryIraBasisCents;
  if (basis !== undefined && basis > 0) {
    const current = existing.form8606?.priorBasisCents;
    if (empty(current) || overwrite) next.form8606 = { ...existing.form8606, priorBasisCents: basis };
    else if (current !== basis) kept("Form 8606 IRA basis");
  }
  const spouse = extract.spouseIraBasisCents;
  if (spouse !== undefined) {
    const has = existing.spouseForm8606?.priorBasisCents !== undefined;
    if ((spouse > 0 && (!has || overwrite)) || (spouse === 0 && overwrite && existing.spouseForm8606 !== undefined))
      next.spouseForm8606 = { ...existing.spouseForm8606, priorBasisCents: spouse };
    else if (has && existing.spouseForm8606?.priorBasisCents !== spouse) kept("spouse Form 8606 IRA basis");
  }
  const harbor = extract.safeHarbor;
  if (harbor?.priorYearTaxCents !== undefined && harbor.priorYearAgiCents !== undefined) {
    const current = existing.form2210;
    const taxConflict = current?.priorYearTaxCents !== undefined && current.priorYearTaxCents !== harbor.priorYearTaxCents;
    const agiConflict = current?.priorYearAgiCents !== undefined && current.priorYearAgiCents !== harbor.priorYearAgiCents;
    const statusConflict =
      harbor.priorYearFilingStatus !== undefined &&
      current?.priorYearFilingStatus !== undefined &&
      current.priorYearFilingStatus !== harbor.priorYearFilingStatus;
    const nextTax = current?.priorYearTaxCents === undefined || overwrite ? harbor.priorYearTaxCents : current.priorYearTaxCents;
    const nextAgi = current?.priorYearAgiCents === undefined || overwrite ? harbor.priorYearAgiCents : current.priorYearAgiCents;
    const nextStatus =
      harbor.priorYearFilingStatus !== undefined && (current?.priorYearFilingStatus === undefined || overwrite)
        ? harbor.priorYearFilingStatus
        : current?.priorYearFilingStatus;
    next.form2210 = {
      ...current,
      priorYearTaxCents: nextTax,
      priorYearAgiCents: nextAgi,
      ...(nextStatus !== undefined ? { priorYearFilingStatus: nextStatus } : {}),
    };
    if (!overwrite && (taxConflict || agiConflict)) kept("Form 2210 prior-year tax and AGI");
    if (!overwrite && statusConflict)
      warnings.push("Kept your entered Form 2210 prior-year filing status. The prior-year return shows a different filing status.");
  }
  const vintages = extract.foreignTaxCreditVintages;
  if (vintages?.length) {
    const mapped = vintages.map((v) => ({ taxYear: v.originYear, amountCents: v.amountCents, basket: v.basket }));
    if (!existing.foreignTaxCreditVintages?.length || overwrite) next.foreignTaxCreditVintages = mapped;
    else if (JSON.stringify(existing.foreignTaxCreditVintages) !== JSON.stringify(mapped)) kept("Form 1116 carryover vintages");
  }
  return { nextInput: next, warnings };
}
