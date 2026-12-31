import { mulRateHalfUp, sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import { TaxYearSchema } from "../../tax/core/schemas.js";
import { alignRows, canonical, compatibleIdentity, matchUniqueRows } from "./native-pdf-lock.js";
import type { NormalizedPage } from "./native-pdf-money.js";
import { RECORD_ARRAY_KEYS } from "./native-pdf-schema.js";

interface LotAmounts {
  voided?: boolean | null;
  proceedsCents?: number;
  basisCents?: number;
  costBasisCents?: number;
  washSaleCents?: number;
  washSaleDisallowedCents?: number;
  marketDiscountCents?: number;
  adjustmentCents?: number;
  adjustmentCode?: string;
  gainLossCents?: number;
}

function lotRowAdjustmentCents(row: LotAmounts): number {
  const washSale = row.washSaleCents ?? row.washSaleDisallowedCents ?? 0;
  const discount = row.adjustmentCode?.includes("D") ? 0 : -(row.marketDiscountCents ?? 0);
  if (row.adjustmentCents === undefined) return sumSafeCents([washSale, discount]);
  if (row.adjustmentCode === "W") return sumSafeCents([Math.max(0, row.adjustmentCents), discount]);
  if (row.adjustmentCode?.includes("W")) return sumSafeCents([row.adjustmentCents, discount]);
  if (row.adjustmentCode === undefined && washSale > 0 && row.adjustmentCents === washSale) {
    return sumSafeCents([row.adjustmentCents, discount]);
  }
  return sumSafeCents([row.adjustmentCents, Math.max(0, washSale), discount]);
}

export function verifyLotRowChecksums(lots: readonly LotAmounts[]) {
  const failingIndices: number[] = [];
  let checkedCount = 0;
  let activeCount = 0;
  for (const [index, row] of lots.entries()) {
    if (row.voided === true) continue;
    activeCount++;
    const basis = row.basisCents ?? row.costBasisCents;
    if (row.proceedsCents === undefined || basis === undefined || row.gainLossCents === undefined) continue;
    checkedCount++;
    if (sumSafeCents([row.proceedsCents, -basis, lotRowAdjustmentCents(row)]) !== row.gainLossCents) failingIndices.push(index);
  }
  return { failingIndices, checkedCount, allRowsChecked: activeCount > 0 && checkedCount === activeCount };
}

type LotRow = NonNullable<NormalizedPage["capitalLots"]>[number];
type SummaryRow = NonNullable<NormalizedPage["form1099BSummaries"]>[number];

function summaryScope(row: SummaryRow) {
  const box = row.form8949Box;
  return {
    source: box ? (/^[G-L]$/.test(box) ? "crypto" : "1099-b") : (row.source ?? "1099-b"),
    term:
      row.term !== "unknown"
        ? row.term
        : box && /^[ABCGHI]$/.test(box)
          ? ("short" as const)
          : box && /^[DEFJKL]$/.test(box)
            ? ("long" as const)
            : ("unknown" as const),
    covered: row.covered ?? (box ? /^[ADGJ]$/.test(box) : undefined),
  };
}

export function overlapsLot(summary: SummaryRow, lot: LotRow): boolean {
  const scope = summaryScope(summary);
  if (scope.term === "unknown" || scope.covered === undefined) return false;
  const sameText = (a?: string, b?: string) =>
    !a || !b || a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();
  return (
    (!summary.form8949Box || !lot.form8949Box || summary.form8949Box === lot.form8949Box) &&
    lot.source === scope.source &&
    lot.term === scope.term &&
    lot.covered === scope.covered &&
    sameText(summary.accountLast4?.toUpperCase(), lot.accountLast4?.toUpperCase()) &&
    sameText(summary.payerOrEmployerName, lot.payerOrEmployerName)
  );
}

export function pureBrokerDetail(page: NormalizedPage) {
  const lots = page.capitalLots ?? [];
  const summaries = page.form1099BSummaries ?? [];
  return (
    page.legibility === "clear" &&
    (page.pageKind === "tax_form" || page.pageKind === "continuation") &&
    !page.priorYearForm1040 &&
    !!lots.length &&
    lots.every((row) => row.source === "1099-b" && !row.voided) &&
    !summaries.some((row) => row.voided || row.corrected || row.marketDiscountCents || row.fedWithheldCents) &&
    summaries.filter((row) => !row.voided).every((row) => lots.some((lot) => overlapsLot(row, lot))) &&
    RECORD_ARRAY_KEYS.every((key) => key === "capitalLots" || key === "form1099BSummaries" || !page[key]?.length)
  );
}

export function lockPassingLots(original: NormalizedPage, repaired: NormalizedPage): NormalizedPage {
  const rows = original.capitalLots ?? [];
  const passing = rows.filter((row) => {
    const check = verifyLotRowChecksums([row]);
    return check.allRowsChecked && !check.failingIndices.length;
  });
  if (!passing.length) return repaired;
  if (canonical(rows) === canonical(repaired.capitalLots)) return repaired;
  const recovered = repaired.capitalLots ?? [];
  type Lot = (typeof rows)[number];
  function lockAmounts(row: Lot, verified: Lot): Lot {
    const { proceedsCents, basisCents, washSaleCents, marketDiscountCents, gainLossCents } = verified;
    return { ...row, proceedsCents, basisCents, washSaleCents, marketDiscountCents, gainLossCents };
  }
  const paired = matchUniqueRows(
    passing,
    recovered,
    (a, b) =>
      compatibleIdentity(a, b) &&
      a.source === b.source &&
      !b.voided &&
      a.proceedsCents === b.proceedsCents &&
      a.basisCents === b.basisCents &&
      (a.washSaleCents ?? 0) === (b.washSaleCents ?? 0) &&
      (a.marketDiscountCents ?? 0) === (b.marketDiscountCents ?? 0),
  );
  if (!paired) {
    const aligned = alignRows(
      rows,
      recovered,
      (a, b) =>
        compatibleIdentity(a, b) && a.source === b.source && !b.voided && a.description === b.description && a.dateSold === b.dateSold,
    );
    if (!aligned) return { ...original, legibility: "illegible" };
    const differs = aligned.some((row, i) => {
      const verified = rows[i];
      if (!verified || !passing.includes(verified)) return false;
      return (
        row.proceedsCents !== verified.proceedsCents ||
        row.basisCents !== verified.basisCents ||
        (row.washSaleCents ?? 0) !== (verified.washSaleCents ?? 0) ||
        (row.marketDiscountCents ?? 0) !== (verified.marketDiscountCents ?? 0) ||
        row.gainLossCents !== verified.gainLossCents
      );
    });
    return { ...repaired, capitalLots: aligned, legibility: differs && repaired.legibility === "clear" ? "degraded" : repaired.legibility };
  }
  const locked = new Map<Lot, Lot>();
  paired.forEach((row, i) => {
    const verified = passing[i];
    if (verified) locked.set(row, lockAmounts(row, verified));
  });
  return { ...repaired, capitalLots: recovered.map((row) => locked.get(row) ?? row) };
}

export function verifyW2Identities(w2s: NonNullable<NormalizedPage["w2s"]>, taxYear: number) {
  const year = TaxYearSchema.safeParse(taxYear);
  if (!year.success) return [];
  const federal = taxParamsFor(year.data, "single").federal;
  const withholding = (cents: number, rate: number) => mulRateHalfUp(cents, Math.round(rate * 10000), 10000);
  const warnings: { index: number; message: string }[] = [];
  for (const [index, row] of w2s.entries()) {
    if (row.voided) continue;
    const ss =
      row.box3SsWagesCents !== undefined || (row.box7SocialSecurityTipsCents ?? 0) > 0
        ? sumSafeCents([row.box3SsWagesCents ?? 0, row.box7SocialSecurityTipsCents ?? 0])
        : undefined;
    const med = row.box5MedicareWagesCents;
    const uncollected = (codes: readonly string[]) =>
      sumSafeCents((row.box12 ?? []).filter((entry) => codes.includes(entry.code)).map((entry) => entry.amountCents ?? 0));
    const check = (actual: number | undefined, expected: number | undefined, label: string, unpaid: number) => {
      if (expected === undefined) {
        if ((actual ?? 0) > 0) warnings.push({ index, message: `W-2 ${label} withholding was reported, but the wage amount is missing.` });
      } else if (actual !== undefined && Math.abs(sumSafeCents([actual, unpaid, -expected])) > 100) {
        warnings.push({ index, message: `Verify W-2 ${label} withholding against printed wages.` });
      }
    };
    const cap = withholding(federal.oasdiWageBaseCents, federal.employeeOasdiRate);
    const ssActual = row.box4SsWithheldCents;
    const capRounding = ssActual !== undefined && ssActual % 100 === 0 ? 50 : 0;
    if (ss !== undefined && ss > federal.oasdiWageBaseCents)
      warnings.push({ index, message: "W-2 Social Security wages exceed the annual wage base." });
    if (ssActual !== undefined && ssActual > cap + capRounding)
      warnings.push({ index, message: "W-2 Social Security withholding exceeds the annual maximum." });
    else
      check(
        ssActual,
        ss === undefined ? undefined : withholding(Math.min(ss, federal.oasdiWageBaseCents), federal.employeeOasdiRate),
        "Social Security",
        uncollected(["A", "M"]),
      );
    const medExpected =
      med === undefined
        ? undefined
        : sumSafeCents([
            withholding(med, federal.employeeMedicareRate),
            withholding(
              Math.max(0, sumSafeCents([med, -federal.additionalMedicareWithholdingThresholdCents])),
              federal.additionalMedicareRate,
            ),
          ]);
    check(row.box6MedicareWithheldCents, medExpected, "Medicare", uncollected(["B", "N"]));
  }
  return warnings;
}
export { crossfootSales } from "./native-pdf-crossfoot.js";
export { verifyStatementTotals } from "./native-pdf-statement.js";
