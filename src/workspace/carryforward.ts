import { buildCarryforwardFromReturn, type PriorYearCarryforward, parsePriorYearCarryforward } from "../parsers/carryforward.js";
import { parseReturnJson } from "../security/json-guard.js";
import { hydrateCarryovers } from "../tax/carryover-hydration.js";
import { type CarryoverLedger, CarryoverLedgerSchema, type CarryRow, FTC_BASKET_KINDS } from "../tax/core/index.js";
import { formatUsd } from "../tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../tax/core/schemas.js";
import type { PriorYearCarryoverExtract } from "../tax/filed-packet-evidence.js";
import type { TaxCalculationResult } from "../tax/results.js";

type ForeignTaxVintageDraft = NonNullable<TaxReturnInputDraft["foreignTaxCreditVintages"]>[number];

interface CarryforwardHydrationExtras {
  carryoverLedger?: CarryoverLedger;
  foreignTaxCreditVintages?: ForeignTaxVintageDraft[];
  rejectedVintages?: boolean;
}

const REJECTED_VINTAGES_WARNING =
  "Foreign tax credit vintages were not imported: each needs a taxYear of 1980 or later, a non-negative amountCents and a known basket, with at most 32 entries.";

function buildCarryoverLedgerEntries(carryforward: PriorYearCarryforwardSummary, vintages?: readonly ForeignTaxVintageDraft[]): CarryRow[] {
  const entries: CarryRow[] = [];
  const push = (kind: CarryRow["kind"], amountCents: number | undefined) => {
    if (amountCents && amountCents > 0) entries.push({ kind, amountCents, provenance: "user_attested" });
  };
  push("shortTerm", carryforward.shortTermLossCarryforwardCents);
  push("longTerm", carryforward.longTermLossCarryforwardCents);
  push("qbi", carryforward.qbiLossCarryforwardCents);
  push("sstb", carryforward.qbiSstbLossCarryforwardCents);
  push("amt", carryforward.amtCreditCarryforwardCents);
  push("ira", carryforward.traditionalIraBasisCarryforwardCents);
  push("spouseIra", carryforward.spouseForm8606BasisCarryforwardCents);
  push("passive", carryforward.passiveActivityLossCarryforwardCents);
  push("charityCash", carryforward.charitableContributionCarryoverCents);
  for (const vintage of vintages ?? []) {
    if (vintage.amountCents > 0) {
      entries.push({
        kind: FTC_BASKET_KINDS[vintage.basket],
        amountCents: vintage.amountCents,
        originYear: vintage.taxYear,
        provenance: "user_attested",
      });
    }
  }
  return entries;
}

function extractVintagesFromLedger(ledger: CarryoverLedger | undefined): ForeignTaxVintageDraft[] {
  if (!ledger) return [];
  const vintages: ForeignTaxVintageDraft[] = [];
  for (const row of ledger.entries) {
    const basket = Object.entries(FTC_BASKET_KINDS).find(([, kind]) => kind === row.kind)?.[0];
    if (
      (basket === "passive" || basket === "general" || basket === "foreign_branch") &&
      row.originYear !== undefined &&
      row.amountCents > 0
    ) {
      vintages.push({ basket, taxYear: row.originYear, amountCents: row.amountCents });
    }
  }
  return vintages;
}

function extractHydrationExtras(raw: unknown): CarryforwardHydrationExtras {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const extras: CarryforwardHydrationExtras = {};
  if ("carryoverLedger" in raw && raw.carryoverLedger !== undefined) {
    const parsed = CarryoverLedgerSchema.safeParse(raw.carryoverLedger);
    if (parsed.success) extras.carryoverLedger = parsed.data;
  }
  if ("foreignTaxCreditVintages" in raw && raw.foreignTaxCreditVintages !== undefined) {
    const parsed = TaxReturnInputSchema.shape.foreignTaxCreditVintages.safeParse(raw.foreignTaxCreditVintages);
    if (!parsed.success) extras.rejectedVintages = true;
    else if (parsed.data && parsed.data.length > 0) extras.foreignTaxCreditVintages = parsed.data;
  }
  return extras;
}

export { CARRYFORWARD_SCHEMA_VERSION } from "../parsers/carryforward.js";

export type PriorYearCarryforwardSummary = PriorYearCarryforward;

type CarryforwardImportResult =
  | { ok: true; nextInput: TaxReturnInputDraft; carryforward: PriorYearCarryforwardSummary; summary: string; warnings: string[] }
  | { ok: false; error: string };

export function parseCarryforwardPayload(raw: unknown): { carryforward: PriorYearCarryforwardSummary; warnings: string[] } {
  if (typeof raw === "string") {
    throw new Error("Prior-year carryforward payload must be a JSON object");
  }
  const { carryforward, warnings } = parsePriorYearCarryforward(raw);
  return { carryforward, warnings };
}

export function carryforwardFromResult(result: TaxCalculationResult): PriorYearCarryforwardSummary {
  return buildCarryforwardFromReturn(result);
}

function carryforwardExportFilename(result: TaxCalculationResult): string {
  return `taxharness-carryforward-${result.federal.taxYear}-to-${result.federal.taxYear + 1}.json`;
}

export function buildCarryforwardExport(result: TaxCalculationResult): { json: string; filename: string } {
  return { json: `${JSON.stringify(carryforwardFromResult(result), null, 2)}\n`, filename: carryforwardExportFilename(result) };
}

function summaryParts(carryforward: PriorYearCarryforwardSummary): string[] {
  const parts: string[] = [];
  const iraBasis = carryforward.traditionalIraBasisCarryforwardCents ?? 0;
  const spouseIraBasis = carryforward.spouseForm8606BasisCarryforwardCents ?? 0;
  if (carryforward.shortTermLossCarryforwardCents > 0)
    parts.push(`ST capital loss ${formatUsd(carryforward.shortTermLossCarryforwardCents)}`);
  if (carryforward.longTermLossCarryforwardCents > 0)
    parts.push(`LT capital loss ${formatUsd(carryforward.longTermLossCarryforwardCents)}`);
  if (carryforward.qbiLossCarryforwardCents > 0) parts.push(`QBI loss ${formatUsd(carryforward.qbiLossCarryforwardCents)}`);
  const qbiSstbLoss = carryforward.qbiSstbLossCarryforwardCents ?? 0;
  if (qbiSstbLoss > 0) parts.push(`SSTB QBI loss ${formatUsd(qbiSstbLoss)}`);
  if (carryforward.amtCreditCarryforwardCents > 0) parts.push(`AMT credit ${formatUsd(carryforward.amtCreditCarryforwardCents)}`);
  if (iraBasis > 0) parts.push(`Form 8606 IRA basis ${formatUsd(iraBasis)}`);
  if (spouseIraBasis > 0) parts.push(`Spouse Form 8606 IRA basis ${formatUsd(spouseIraBasis)}`);
  const deferredWashBasis = carryforward.deferredWashSaleBasisCents ?? 0;
  if (deferredWashBasis > 0) parts.push(`deferred wash-sale basis ${formatUsd(deferredWashBasis)}`);
  if (carryforward.priorYearFederalTaxCents > 0 || carryforward.priorYearAgiCents !== 0) {
    parts.push(
      `Form 2210 prior tax ${formatUsd(carryforward.priorYearFederalTaxCents)} / AGI ${formatUsd(carryforward.priorYearAgiCents)}`,
    );
  }
  return parts;
}

export function applyCarryforwardToInput(
  existing: TaxReturnInputDraft,
  carryforward: PriorYearCarryforwardSummary,
  extras?: CarryforwardHydrationExtras,
): TaxReturnInputDraft {
  const iraBasis = carryforward.traditionalIraBasisCarryforwardCents ?? 0;
  const spouseIraBasis = carryforward.spouseForm8606BasisCarryforwardCents;
  const isJoint = existing.filingStatus === "mfj";
  const applySpouseBasis =
    isJoint &&
    spouseIraBasis !== undefined &&
    ((spouseIraBasis > 0 && existing.spouseForm8606?.priorBasisCents === undefined) ||
      (spouseIraBasis === 0 && existing.spouseForm8606 !== undefined));
  const { priorYearFederalTaxCents, priorYearAgiCents } = carryforward;
  const vintages = extras?.foreignTaxCreditVintages ?? extractVintagesFromLedger(extras?.carryoverLedger) ?? [];
  const explicitLedger = extras?.carryoverLedger;
  const sourceYear = explicitLedger?.sourceYear ?? carryforward.priorTaxYear ?? existing.taxYear - 1;
  const validSourceYear = sourceYear + 1 === existing.taxYear;
  const ledgerEntries = buildCarryoverLedgerEntries(carryforward, vintages);
  const hydratedLedger: CarryoverLedger | undefined =
    explicitLedger && validSourceYear
      ? { ...explicitLedger, reviewed: explicitLedger.reviewed ?? false }
      : !existing.carryoverLedger && validSourceYear && ledgerEntries.length > 0
        ? {
            version: 1,
            reviewed: false,
            sourceYear,
            provenance: "user_attested",
            entries: ledgerEntries,
            expectedDocuments: [],
            warnings: ["Imported prior-year carryforward balances require review before filing."],
          }
        : existing.carryoverLedger;
  const sstb = carryforward.qbiSstbLossCarryforwardCents ?? 0;
  const extract: PriorYearCarryoverExtract = {
    shortTermLossCarryforwardCents: carryforward.shortTermLossCarryforwardCents,
    longTermLossCarryforwardCents: carryforward.longTermLossCarryforwardCents,
    qbiLossCarryforwardCents: carryforward.qbiLossCarryforwardCents,
    ...(sstb > 0 && { qbiSstbLossCarryforwardCents: sstb }),
    ...(carryforward.amtCreditCarryforwardCents > 0 && { amtCreditCarryforwardCents: carryforward.amtCreditCarryforwardCents }),
    ...(iraBasis > 0 && { primaryIraBasisCents: iraBasis }),
    ...(applySpouseBasis && spouseIraBasis !== undefined && { spouseIraBasisCents: spouseIraBasis }),
    ...((priorYearFederalTaxCents > 0 || priorYearAgiCents !== 0) && {
      safeHarbor: { priorYearTaxCents: priorYearFederalTaxCents, priorYearAgiCents },
    }),
    ...(vintages.length > 0 && {
      foreignTaxCreditVintages: vintages.map((v) => ({ basket: v.basket, originYear: v.taxYear, amountCents: v.amountCents })),
    }),
  };
  const { nextInput } = hydrateCarryovers(existing, extract, { overwrite: true });
  return { ...nextInput, ...(hydratedLedger ? { carryoverLedger: hydratedLedger } : {}) };
}

export function importCarryforwardJson(existing: TaxReturnInputDraft, jsonText: string): CarryforwardImportResult {
  let raw: unknown;
  try {
    raw = parseReturnJson(jsonText);
  } catch {
    return { ok: false, error: "Invalid prior-year carryforward JSON" };
  }
  try {
    const extras = extractHydrationExtras(raw);
    const stripped =
      typeof raw === "object" && raw !== null && !Array.isArray(raw) && ("carryoverLedger" in raw || "foreignTaxCreditVintages" in raw)
        ? Object.fromEntries(Object.entries(raw).filter(([k]) => k !== "carryoverLedger" && k !== "foreignTaxCreditVintages"))
        : raw;
    const { carryforward, warnings } = parseCarryforwardPayload(stripped);
    const expectedPriorYear = existing.taxYear - 1;
    if (carryforward.priorTaxYear !== undefined && carryforward.priorTaxYear !== expectedPriorYear) {
      return { ok: false, error: `Expected a ${expectedPriorYear} carryforward JSON; got ${carryforward.priorTaxYear}` };
    }
    const parts = summaryParts(carryforward);
    const yearLabel = carryforward.priorTaxYear ? `${carryforward.priorTaxYear} ` : "";
    const detail = parts.length > 0 ? parts.join(", ") : "no non-zero carryforward balances";
    return {
      ok: true,
      nextInput: applyCarryforwardToInput(existing, carryforward, extras),
      carryforward,
      summary: `Imported ${yearLabel}carryforward JSON (${detail}).`,
      warnings: extras.rejectedVintages ? [...warnings, REJECTED_VINTAGES_WARNING] : warnings,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Invalid prior-year carryforward JSON." };
  }
}

export function applyCarryforwardFileTexts(
  initial: TaxReturnInputDraft | null,
  fallbackOptions: Pick<TaxReturnInputDraft, "taxYear" | "filingStatus" | "state" | "roundingMode">,
  entries: readonly { name: string; text: string }[],
):
  | { ok: true; nextInput: TaxReturnInputDraft; message: string; warnings: string[]; carryforward?: PriorYearCarryforwardSummary }
  | { ok: false; message: string } {
  let current: TaxReturnInputDraft = initial ?? { ...fallbackOptions, w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: [] };
  const summaries: string[] = [];
  const warnings: string[] = [];
  let lastCarryforward: PriorYearCarryforwardSummary | undefined;
  for (const { name, text } of entries) {
    const imported = importCarryforwardJson(current, text);
    if (!imported.ok) return { ok: false, message: `${name}: ${imported.error}` };
    current = imported.nextInput;
    lastCarryforward = imported.carryforward;
    summaries.push(imported.summary);
    warnings.push(...imported.warnings);
  }
  return {
    ok: true,
    nextInput: current,
    message: summaries.join(" "),
    warnings,
    ...(lastCarryforward ? { carryforward: lastCarryforward } : {}),
  };
}
