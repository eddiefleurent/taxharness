import type { CarryKind, CarryRow } from "../../tax/core/index.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { type FiledPacketDraft, type PacketSafeHarbor, rollForwardFromFiledPacket } from "../../tax/index.js";

const CARRY_LABELS: Record<CarryKind, string> = {
  shortTerm: "Short-term capital loss carryover",
  longTerm: "Long-term capital loss carryover",
  qbi: "Qualified business loss carryover",
  nol: "Net operating loss carryover",
  sstb: "Specified service business loss carryover",
  amt: "Prior-year minimum tax credit (Form 8801)",
  ira: "Your nondeductible IRA basis (Form 8606)",
  spouseIra: "Spouse's nondeductible IRA basis (Form 8606)",
  charityCash: "Cash charitable contribution carryover",
  charityNonCash: "Noncash charitable contribution carryover",
  charityConservation: "Conservation easement carryover",
  ftcPassive: "Passive foreign tax credit carryover (Form 1116)",
  ftcGeneral: "General foreign tax credit carryover (Form 1116)",
  ftcForeignBranch: "Foreign branch foreign tax credit carryover (Form 1116)",
  passive: "Passive activity loss carryover (Form 8582)",
  depreciation: "Depreciation carryover",
  section179: "Section 179 carryover",
  installment: "Installment sale balance",
  wash: "Deferred wash-sale basis",
  basis: "K-1 loss suspended for lack of basis (Form 7203)",
  at_risk: "Loss disallowed by at-risk limits (Form 6198)",
  investmentInterest: "Investment interest expense carryover (Form 4952)",
  mortgageCredit: "Mortgage interest credit carryover (Form 8396)",
  adoptionCredit: "Adoption credit carryover (Form 8839)",
  homeOfficeOperating: "Home office operating expense carryover (Form 8829)",
  homeOfficeDepreciation: "Home office depreciation carryover (Form 8829)",
  cleanEnergyCredit: "Residential clean energy credit carryover (Form 5695)",
  form2555HousingDeduction: "Foreign housing deduction carryover (Form 2555)",
  depletion: "Oil and gas percentage depletion carryover",
};

interface RolloverRow {
  key: string;
  label: string;
  originYear: number | undefined;
  amountCents: number;
  citations: string[];
}

function citations(row: CarryRow): string[] {
  return (row.evidence ?? []).map(
    (e) => `Page ${e.page}: ${e.printedLabel}${e.legibility === "degraded" ? " (hard to read, check it)" : ""}`,
  );
}

export type RolloverPreview =
  | {
      ok: true;
      sourceYear: number;
      rows: RolloverRow[];
      keptExistingLedger: boolean;
      safeHarbor: PacketSafeHarbor | undefined;
      warnings: string[];
      nextInput: TaxReturnInputDraft;
    }
  | { ok: false; error: string };

function rowKey(row: CarryRow, index: number): string {
  return `${row.kind}-${row.originYear ?? "any"}-${index}`;
}

export function previewPriorYearRollover(
  draft: FiledPacketDraft,
  targetTaxYear: number,
  taxInput: TaxReturnInputDraft | null,
): RolloverPreview {
  if (draft.taxYear !== targetTaxYear - 1)
    return { ok: false, error: `Use your filed ${targetTaxYear - 1} return to start your ${targetTaxYear} return.` };
  try {
    const result = rollForwardFromFiledPacket(draft, targetTaxYear, taxInput ?? undefined);
    const keptExistingLedger = result.nextInput.carryoverLedger !== result.carryoverLedger;
    return {
      ok: true,
      sourceYear: result.carryoverLedger.sourceYear,
      rows: result.carryoverLedger.entries.map((row, index) => ({
        key: rowKey(row, index),
        label: CARRY_LABELS[row.kind],
        originYear: row.originYear,
        amountCents: row.amountCents,
        citations: citations(row),
      })),
      keptExistingLedger,
      safeHarbor: result.safeHarbor,
      warnings: result.warnings,
      nextInput: result.nextInput,
    };
  } catch {
    return { ok: false, error: "These lines could not be rolled forward. Confirm the tax year and the extracted lines." };
  }
}

export function markLedgerReviewed(nextInput: TaxReturnInputDraft, keptExistingLedger: boolean): TaxReturnInputDraft {
  const ledger = nextInput.carryoverLedger;
  if (!ledger || keptExistingLedger) return nextInput;
  return { ...nextInput, carryoverLedger: { ...ledger, reviewed: true } };
}

const FILED_RETURN_NAME = /1040|tax[\s_-]*return|filed/i;

function isPdfFile(file: { name: string; type?: string }): boolean {
  return file.type === "application/pdf" || file.name.trim().toLowerCase().endsWith(".pdf");
}

export function isPriorYearReturnPdf(file: { name: string; type?: string }, taxYear: number): boolean {
  const name = file.name.trim();
  return isPdfFile(file) && FILED_RETURN_NAME.test(name) && name.includes(String(taxYear - 1));
}

export function classifiedPriorYearPdf<T extends { name: string; type?: string }>(
  audit: readonly { filename: string; skipReason?: string | undefined }[],
  files: readonly T[],
  priorTaxYear: number | undefined,
  taxYear: number,
): T | undefined {
  if (priorTaxYear === undefined || priorTaxYear !== taxYear - 1) return undefined;
  const classified = new Set(audit.filter((row) => row.skipReason === "prior_year_1040").map((row) => row.filename));
  return files.find((file) => isPdfFile(file) && classified.has(file.name));
}
