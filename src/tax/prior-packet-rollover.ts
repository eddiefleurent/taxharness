import { hydrateCarryovers } from "./carryover-hydration.js";
import { type CarryoverLedger, CarryoverLedgerSchema, type CarryRow, FTC_BASKET_KINDS } from "./core/index.js";
import { mulRateHalfUp, sumSafeCents } from "./core/money.js";
import { taxParamsFor } from "./core/params.js";
import { type FilingStatus, type TaxReturnInputDraft, type TaxYear, TaxYearSchema } from "./core/schemas.js";
import {
  type CarryoverCitationField,
  type FiledPacketDraft,
  FiledPacketDraftSchema,
  type PriorYearCarryoverExtract,
} from "./filed-packet-evidence.js";

const FTC_CARRYFORWARD_YEARS = 10;
const ORDINARY_CHARITY_YEARS = 5;
const CONSERVATION_CHARITY_YEARS = 15;
const REVIEW_WARNING =
  "Prior-year balances come from a filed return you confirmed. Review them before filing; omitted amounts are not zero.";

export interface PacketSafeHarbor {
  priorYearTaxCents: number;
  priorYearAgiCents: number;
  highIncomeThresholdCents: number;
  percentOfPriorYearTax: 100 | 110;
  requiredAnnualPaymentCents: number;
}

interface PacketRolloverOptions {
  overwrite?: boolean;
}

function within(target: number, originYear: number, years: number): boolean {
  return target > originYear && target - originYear <= years;
}

function liveCarryovers(extract: PriorYearCarryoverExtract, target: number, warnings: Set<string>): PriorYearCarryoverExtract {
  const ftc = (extract.foreignTaxCreditVintages ?? []).filter((v) => {
    const live = within(target, v.originYear, FTC_CARRYFORWARD_YEARS);
    if (!live) warnings.add("Form 1116 vintages older than ten years (IRC 904(c)) were left out.");
    return live;
  });
  const charity = (extract.charitableVintages ?? []).filter((v) => {
    const live = within(target, v.originYear, v.kind === "conservation" ? CONSERVATION_CHARITY_YEARS : ORDINARY_CHARITY_YEARS);
    if (!live) warnings.add("Expired charitable carryovers (five years, or fifteen for conservation easements) were left out.");
    return live;
  });
  const { foreignTaxCreditVintages: _f, charitableVintages: _c, ...rest } = extract;
  return { ...rest, ...(ftc.length && { foreignTaxCreditVintages: ftc }), ...(charity.length && { charitableVintages: charity }) };
}

interface CitationKey {
  originYear?: number;
  basket?: string;
  charityKind?: string;
}

function citedRow(extract: PriorYearCarryoverExtract, fields: readonly CarryoverCitationField[], key: CitationKey = {}): Partial<CarryRow> {
  const evidence = (extract.citations ?? [])
    .filter(
      (c) =>
        fields.includes(c.field) &&
        (key.originYear === undefined || c.originYear === key.originYear) &&
        (key.basket === undefined || c.basket === key.basket) &&
        (key.charityKind === undefined || c.charityKind === key.charityKind),
    )
    .map((c) => c.evidence)
    .slice(0, 8);
  return evidence.length ? { evidence } : {};
}

function ledgerRows(extract: PriorYearCarryoverExtract, sourceYear: number, warnings: Set<string>): CarryRow[] {
  const rows: CarryRow[] = [];
  const add = (kind: CarryRow["kind"], amountCents: number | undefined, extra: Partial<CarryRow> = {}) => {
    if (amountCents !== undefined && amountCents > 0) rows.push({ kind, amountCents, provenance: "user_attested", ...extra });
  };
  const cite = (field: CarryoverCitationField) => citedRow(extract, [field]);
  add("shortTerm", extract.shortTermLossCarryforwardCents, cite("shortTermLossCarryforwardCents"));
  add("longTerm", extract.longTermLossCarryforwardCents, cite("longTermLossCarryforwardCents"));
  add("qbi", extract.qbiLossCarryforwardCents, cite("qbiLossCarryforwardCents"));
  add("sstb", extract.qbiSstbLossCarryforwardCents, cite("qbiSstbLossCarryforwardCents"));
  add("amt", extract.amtCreditCarryforwardCents, cite("amtCreditCarryforwardCents"));
  add("ira", extract.primaryIraBasisCents, cite("primaryIraBasisCents"));
  add("spouseIra", extract.spouseIraBasisCents, cite("spouseIraBasisCents"));
  add("passive", extract.passiveLossCarryforwardCents, { source: "aggregate", ...cite("passiveLossCarryforwardCents") });
  const nol = [extract.nolPre2018CarryforwardCents, extract.nolPost2017CarryforwardCents].filter((v) => v !== undefined);
  if (nol.length) add("nol", sumSafeCents(nol), citedRow(extract, ["nolPre2018CarryforwardCents", "nolPost2017CarryforwardCents"]));
  for (const v of extract.foreignTaxCreditVintages ?? []) {
    add(FTC_BASKET_KINDS[v.basket], v.amountCents, {
      originYear: v.originYear,
      ...citedRow(extract, ["foreignTaxCreditVintages"], { originYear: v.originYear, basket: v.basket }),
    });
  }
  for (const v of extract.charitableVintages ?? [])
    add(v.kind === "cash" ? "charityCash" : v.kind === "nonCash" ? "charityNonCash" : "charityConservation", v.amountCents, {
      originYear: v.originYear,
      ...citedRow(extract, ["charitableVintages"], { originYear: v.originYear, charityKind: v.kind }),
    });
  for (const { basisAdjustmentCents, ...wash } of extract.deferredWashSaleLots ?? [])
    rows.push({ kind: "wash", amountCents: basisAdjustmentCents, provenance: "user_attested", originYear: sourceYear, wash });
  if (extract.passiveLossCarryforwardCents) warnings.add("Allocate the suspended Form 8582 loss by activity before claiming it.");
  if (extract.deferredWashSaleLots?.length) warnings.add("Match deferred wash-sale lots to replacement sales and apply basis only once.");
  return rows;
}

function safeHarborFor(
  extract: PriorYearCarryoverExtract,
  taxYear: TaxYear,
  targetStatus: FilingStatus | undefined,
  warnings: Set<string>,
) {
  const harbor = extract.safeHarbor;
  const tax = harbor?.priorYearTaxCents;
  const agi = harbor?.priorYearAgiCents;
  const status = targetStatus ?? harbor?.priorYearFilingStatus;
  if (tax === undefined || agi === undefined || status === undefined) {
    warnings.add("Prior-year total tax, AGI or filing status was not confirmed, so the Form 2210 safe harbor was not worked out.");
    return undefined;
  }
  const highIncomeThresholdCents = taxParamsFor(taxYear, status).federal.form2210HighIncomeAgiThresholdCents;
  const percentOfPriorYearTax = agi > highIncomeThresholdCents ? 110 : 100;
  return {
    priorYearTaxCents: tax,
    priorYearAgiCents: agi,
    highIncomeThresholdCents,
    percentOfPriorYearTax,
    requiredAnnualPaymentCents: mulRateHalfUp(tax, percentOfPriorYearTax, 100),
  } satisfies PacketSafeHarbor;
}

function spouseAllowed(extract: PriorYearCarryoverExtract, taxYear: TaxYear, status: FilingStatus | undefined, warnings: Set<string>) {
  if (extract.spouseIraBasisCents === undefined || status === undefined || taxParamsFor(taxYear, status).includesSpouseWages)
    return extract;
  warnings.add("Spouse Form 8606 basis applies only to a joint return. It was not added.");
  const { spouseIraBasisCents: _spouse, ...rest } = extract;
  return rest;
}

export function rollForwardFromFiledPacket(
  confirmedDraft: FiledPacketDraft,
  targetTaxYear: number,
  existingInput?: TaxReturnInputDraft,
  options: PacketRolloverOptions = {},
): { nextInput: TaxReturnInputDraft; carryoverLedger: CarryoverLedger; safeHarbor: PacketSafeHarbor | undefined; warnings: string[] } {
  const draft = FiledPacketDraftSchema.parse(confirmedDraft);
  if (!draft.confirmed) throw new Error("Confirm the extracted prior-year lines before rolling them forward.");
  const taxYear = TaxYearSchema.parse(targetTaxYear);
  const sourceYear = taxYear - 1;
  if (draft.taxYear !== sourceYear) throw new Error("Use a filed return from the year before the target year.");
  if (existingInput && existingInput.taxYear !== taxYear) throw new Error("The workspace tax year does not match the target year.");
  const warnings = new Set<string>([REVIEW_WARNING]);
  const status = existingInput?.filingStatus;
  const extract = spouseAllowed(liveCarryovers(draft.carryovers ?? {}, taxYear, warnings), taxYear, status, warnings);
  const base: TaxReturnInputDraft = existingInput ?? { taxYear };
  const { safeHarbor: harbor, ...withoutHarbor } = extract;
  const confirmedHarbor = harbor?.priorYearTaxCents !== undefined && harbor.priorYearAgiCents !== undefined;
  const hydrated = hydrateCarryovers(base, confirmedHarbor ? extract : withoutHarbor, options);
  for (const warning of hydrated.warnings) warnings.add(warning);
  const safeHarbor = safeHarborFor(extract, taxYear, status, warnings);
  const entries = ledgerRows(extract, sourceYear, warnings);
  const carryoverLedger = CarryoverLedgerSchema.parse({
    version: 1,
    reviewed: false,
    sourceYear,
    provenance: "user_attested",
    entries,
    expectedDocuments: [],
    warnings: [...warnings].slice(0, 32),
  });
  const keepLedger = existingInput?.carryoverLedger !== undefined && options.overwrite !== true;
  if (keepLedger) warnings.add("Kept the carryover ledger already in this workspace.");
  const nextInput = keepLedger ? hydrated.nextInput : { ...hydrated.nextInput, carryoverLedger };
  return { nextInput, carryoverLedger, safeHarbor, warnings: [...warnings] };
}
