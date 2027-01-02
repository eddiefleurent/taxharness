import { isInheritedDate } from "../../tax/core/guards.js";
import { sumSafeCents } from "../../tax/core/money.js";
import { type crossfootSales, type IntervalTerm, signedIntervalSumContainsZero } from "./native-pdf-crossfoot.js";
import type { NormalizedPage } from "./native-pdf-money.js";
import {
  createDetailScopeIndex,
  crossfootBucketAggregate,
  emptyAmountsAggregate,
  findSharedDetailRows,
} from "./native-pdf-statement-index.js";
import { payerKey, planBrokerPayers, printedRowOf } from "./native-pdf-statement-payers.js";
import { verifySummaryRollup } from "./native-pdf-statement-rollup.js";

import {
  amountKeys,
  comparableAmounts,
  type Detail,
  type DetailRow,
  dedupeSummaryRows,
  hasAmounts,
  matchesScope,
  preferPrecise,
  reconcileComplementarySummaries,
  type SaleRow,
  type Summary,
  type SummaryRow,
} from "./native-pdf-statement-scopes.js";

function summaryCategory(row: Summary | Detail) {
  const box = row.form8949Box;
  return {
    term: box ? ("ABCGHI".includes(box) ? ("short" as const) : ("long" as const)) : row.term,
    covered: box ? "ADGJ".includes(box) : row.covered,
    reportedOn1099B: box ? !"CFIL".includes(box) : "reportedOn1099B" in row ? row.reportedOn1099B : undefined,
  };
}

function boxSource(box: string | undefined, fallback: Detail["source"] = "1099-b"): Detail["source"] {
  return box ? (/^[G-L]$/.test(box) ? "crypto" : "1099-b") : fallback;
}

function contradictsBox(row: Summary) {
  const { term, covered } = summaryCategory(row);
  return !!row.form8949Box && ((row.term !== "unknown" && row.term !== term) || (row.covered !== undefined && row.covered !== covered));
}

function dateTerm(row: Detail): SaleRow["term"] {
  const acquired = row.dateAcquired;
  if (isInheritedDate(acquired)) return "long";
  const sold = row.dateSold;
  if (!acquired || !sold || !/^\d{4}-\d{2}-\d{2}$/.test(acquired) || !/^\d{4}-\d{2}-\d{2}$/.test(sold)) return "unknown";
  const anniversary = `${Number(acquired.slice(0, 4)) + 1}${acquired.slice(4)}`;
  return sold > anniversary ? "long" : "short";
}

export function verifyStatementTotals(
  pages: readonly { pageIndex: number; page: NormalizedPage; statementOrder?: number }[],
  deferredPageIndices: ReadonlySet<number> = new Set(),
  allowAccountInheritance = false,
) {
  const headers = new Map(pages.map(({ pageIndex, page }) => [pageIndex, page.form1099BSummaries ?? []]));
  const raw = [...pages]
    .sort((a, b) => (a.statementOrder ?? a.pageIndex) - (b.statementOrder ?? b.pageIndex))
    .flatMap(({ page, pageIndex }) => [
      ...(deferredPageIndices.has(pageIndex) ? [] : (page.form1099BSummaries ?? []))
        .filter((row) => !row.voided && (hasAmounts(row) || row.rowCount !== undefined))
        .map((summary) => ({ pageIndex, summary })),
      ...(page.capitalLots ?? []).filter((row) => !row.voided && hasAmounts(row)).map((detail) => ({ pageIndex, detail })),
    ]);
  const scopeOf = (row: (typeof raw)[number]) => {
    const value = printedRowOf(row);
    return {
      ...summaryCategory(value),
      account: value.accountLast4?.toUpperCase() ?? "",
      form8949Box: value.form8949Box,
      source:
        "detail" in row
          ? boxSource(value.form8949Box, row.detail.source)
          : value.form8949Box
            ? boxSource(value.form8949Box)
            : row.summary.source,
    };
  };
  const mismatches = new Set<number>();
  const reasons = new Map<number, Set<string>>();
  const addReason = (pageIndex: number, issue: string) => {
    mismatches.add(pageIndex);
    const fields = reasons.get(pageIndex) ?? new Set<string>();
    fields.add(issue);
    reasons.set(pageIndex, fields);
  };
  const payerPlan = planBrokerPayers(raw, scopeOf, addReason);
  const groups = new Map<string, { details: DetailRow[]; summaries: SummaryRow[] }>();
  for (const row of raw) {
    const value = printedRowOf(row);
    const rowPayer = payerPlan.get(row);
    if (rowPayer === null || rowPayer === undefined) continue;
    const scope = scopeOf(row);
    const key = payerKey(rowPayer);
    let group = groups.get(key);
    if (!group) {
      group = { details: [], summaries: [] };
      groups.set(key, group);
    }
    const base = {
      ...value,
      payer: rowPayer,
      account: value.accountLast4?.toUpperCase() ?? "",
      pageIndex: row.pageIndex,
      source: scope.source,
      ...(value.corrected === true ? { corrected: true } : {}),
      ...(value.ownerHint ? { ownerHint: value.ownerHint } : {}),
      ...(value.recipientName ? { recipientName: value.recipientName } : {}),
    };
    if ("detail" in row) {
      const category = summaryCategory(row.detail);
      group.details.push({
        ...base,
        detail: row.detail,
        source: boxSource(row.detail.form8949Box, row.detail.source),
        covered: category.covered,
        reportedOn1099B: category.reportedOn1099B,
        term: category.term === "unknown" ? dateTerm(row.detail) : category.term,
      });
    } else group.summaries.push({ ...base, summary: row.summary, ...summaryCategory(row.summary) });
  }

  const kept: Array<DetailRow | SummaryRow> = [];
  const verified = new Set<Detail>();
  const rounded = new Set<number>();
  const corroborated = new Set<number>();
  const roundedRows = new Set<Detail>();
  const keep = (row: DetailRow | SummaryRow) => {
    if (row.proceedsCents === undefined) addReason(row.pageIndex, "missing sale proceeds");
    kept.push(row);
  };
  for (const [payer, { details, summaries }] of groups) {
    const accounts = new Set(
      summaries
        .filter((row) => !deferredPageIndices.has(row.pageIndex))
        .map((row) => row.account)
        .filter(Boolean),
    );
    const localByPage = new Map<number, Set<string>>();
    for (const row of details) {
      let local = localByPage.get(row.pageIndex);
      if (!local) {
        local = new Set<string>();
        for (const header of headers.get(row.pageIndex) ?? []) {
          if (header.voided || !header.accountLast4) continue;
          if (header.payerOrEmployerName && header.payerOrEmployerName.replace(/\s+/g, " ").trim().toLowerCase() !== payer) continue;
          local.add(header.accountLast4.toUpperCase());
        }
        localByPage.set(row.pageIndex, local);
      }
      if (row.account) {
        if (local.size && !local.has(row.account) && deferredPageIndices.has(row.pageIndex)) mismatches.add(row.pageIndex);
        continue;
      }
      const candidates = local.size ? local : deferredPageIndices.has(row.pageIndex) ? accounts : new Set<string>();
      if (candidates.size === 1) row.account = [...candidates][0] ?? "";
    }
    for (const row of [...details, ...summaries]) {
      if (!contradictsBox("detail" in row ? row.detail : row.summary)) continue;
      mismatches.add(row.pageIndex);
      const fields = reasons.get(row.pageIndex) ?? new Set<string>();
      fields.add("reported term or coverage conflicts with Form 8949 box");
      reasons.set(row.pageIndex, fields);
    }
    for (const row of details) {
      if (row.source === row.detail.source) continue;
      mismatches.add(row.pageIndex);
      const fields = reasons.get(row.pageIndex) ?? new Set<string>();
      fields.add("reported source conflicts with Form 8949 box");
      reasons.set(row.pageIndex, fields);
    }
    details.forEach(keep);
    const detailIndex = createDetailScopeIndex(details);
    const { kept: importable, rollups, roundedDuplicates, duplicatePages, conflictingPages, preciseCopies } = dedupeSummaryRows(summaries);
    const complements = reconcileComplementarySummaries(importable, details, preciseCopies, detailIndex.hasMatch);
    for (const pageIndex of complements.conflicts) addReason(pageIndex, "ambiguous account and Form 8949 summary overlap");
    for (const pageIndex of complements.partitionConflicts) addReason(pageIndex, "account and Form 8949 partitions disagree on totals");
    for (const pageIndex of complements.allocationPages) addReason(pageIndex, "precise subtotal cannot be allocated to rounded buckets");
    for (const pageIndex of complements.corroborated) corroborated.add(pageIndex);
    for (const pageIndex of [...roundedDuplicates, ...complements.rounded]) rounded.add(pageIndex);
    for (const pageIndex of duplicatePages) corroborated.add(pageIndex);
    for (const pageIndex of conflictingPages) addReason(pageIndex, "conflicting summaries for the same sale bucket");
    for (const row of summaries)
      if (row.summary.source && row.source !== row.summary.source) addReason(row.pageIndex, "reported source conflicts with Form 8949 box");
    const sharedRows = findSharedDetailRows(summaries, details);
    const supportedBuckets = new Set<DetailRow>();
    for (const summary of summaries) {
      if ((!summary.form8949Box && !summary.account) || summary.proceedsCents === undefined || summary.basisCents === undefined) continue;
      const evidence = detailIndex.evidenceFor(summary, allowAccountInheritance, sharedRows);
      if (evidence.hasShared || crossfootBucketAggregate(summary.summary, evidence.aggregate).issues.length) continue;
      for (const row of evidence.rows) {
        if (allowAccountInheritance && !row.account && summary.account) row.account = summary.account;
        if (summary.form8949Box) {
          supportedBuckets.add(row);
          if (!row.form8949Box) {
            row.form8949Box = summary.form8949Box;
            row.term = summary.term;
            row.covered = summary.covered;
            row.reportedOn1099B = summary.reportedOn1099B;
          }
        }
        detailIndex.reindex(row);
      }
    }
    for (const row of details) {
      if (
        row.form8949Box ||
        row.covered === true ||
        row.reportedOn1099B === false ||
        (row.covered !== undefined && row.reportedOn1099B !== undefined) ||
        sharedRows.has(row)
      )
        continue;
      addReason(row.pageIndex, "unresolved Form 8949 category");
    }
    for (const summary of summaries) {
      const bucket = detailIndex.overlappingFor(summary, sharedRows);
      const overlapping = bucket.rows;
      const gain = summary.summary.gainLossCents;
      const gainMatches =
        gain === undefined ||
        (summary.proceedsCents !== undefined &&
          summary.basisCents !== undefined &&
          sumSafeCents([
            summary.proceedsCents,
            -summary.basisCents,
            summary.washSaleCents ?? 0,
            -(summary.summary.marketDiscountCents ?? 0),
          ]) === gain);
      const grouped = rollups.get(summary);
      const rollup =
        grouped && overlapping.every((detail) => grouped.some((child) => matchesScope(child, detail)))
          ? verifySummaryRollup(summary, grouped, overlapping, preciseCopies)
          : undefined;
      const check: ReturnType<typeof crossfootSales> = rollup
        ? { issues: [], rounding: [] }
        : crossfootBucketAggregate(summary.summary, hasAmounts(summary) ? bucket.aggregate : emptyAmountsAggregate(overlapping.length));
      if (bucket.hasSourceConflict) {
        check.issues.push("reported source conflicts with Form 8949 box");
      }
      if (rollup && summary.summary.rowCount !== undefined) {
        const counts = rollup.children.flatMap((child) => {
          if (child.summary.rowCount !== undefined) return child.summary.rowCount;
          const rows = overlapping.filter((row) => matchesScope(child, row));
          return comparableAmounts(child, rows) ? rows.length : [];
        });
        if (counts.length !== rollup.children.length || sumSafeCents(counts) !== summary.summary.rowCount) check.issues.push("row count");
      }
      if (rollup) {
        if (!rollup.issues.length) corroborated.add(summary.pageIndex);
        if (!rollup.issues.length && rollup.rounding.length) rounded.add(summary.pageIndex);
        if (rollup.issues.length) {
          for (const row of [summary, ...rollup.children, ...overlapping]) {
            mismatches.add(row.pageIndex);
            const fields = reasons.get(row.pageIndex) ?? new Set<string>();
            for (const issue of rollup.issues) fields.add(`broker subtotal ${issue}`);
            reasons.set(row.pageIndex, fields);
          }
        }
      }
      if (!overlapping.length && summary.summary.rowCount === 0 && amountKeys.some((key) => (summary[key] ?? 0) !== 0))
        check.issues.push("row count");
      if (bucket.hasShared) check.issues.push("ambiguous broker bucket");
      if (hasAmounts(summary) && summary.proceedsCents === undefined && bucket.hasMissingProceeds)
        check.issues.push("missing sale proceeds");
      const gainDetails = rollup ? [] : overlapping;
      if (!gainMatches || (gain !== undefined && summary.summary.wholeDollar === true && gainDetails.length > 0)) {
        const washTerm = (value: number | undefined): IntervalTerm[] =>
          value === undefined ? [] : [{ value, sign: 1, nonnegative: true }];
        const discountTerm = (value: number | undefined): IntervalTerm[] =>
          value === undefined ? [] : [{ value, sign: -1, nonnegative: true }];
        const terms: IntervalTerm[] = [
          { value: gain, sign: -1 },
          ...(gainDetails.length
            ? gainDetails.flatMap((row): IntervalTerm[] =>
                row.detail.gainLossCents !== undefined
                  ? [{ value: row.detail.gainLossCents, sign: 1 }]
                  : [
                      { value: row.proceedsCents ?? 0, sign: 1 },
                      { value: row.basisCents ?? 0, sign: -1 },
                      ...washTerm(row.washSaleCents),
                      ...discountTerm(row.detail.marketDiscountCents),
                    ],
              )
            : ([
                { value: summary.proceedsCents ?? 0, sign: 1 },
                { value: summary.basisCents ?? 0, sign: -1 },
                ...washTerm(summary.washSaleCents),
                ...discountTerm(summary.summary.marketDiscountCents),
              ] satisfies IntervalTerm[])),
        ];
        const roundedGain =
          summary.summary.wholeDollar === true &&
          gain !== undefined &&
          gain % 100 === 0 &&
          (gainDetails.length > 0 || (summary.proceedsCents !== undefined && summary.basisCents !== undefined)) &&
          gainDetails.every(
            (row) => row.detail.gainLossCents !== undefined || (row.proceedsCents !== undefined && row.basisCents !== undefined),
          ) &&
          signedIntervalSumContainsZero(terms);
        if (!roundedGain || !gainMatches) (roundedGain ? check.rounding : check.issues).push("gain/loss");
      }
      if (summary.summary.wholeDollar === true) {
        for (const { detail } of overlapping) {
          const { proceedsCents, basisCents, gainLossCents, washSaleCents, marketDiscountCents } = detail;
          if (proceedsCents === undefined || basisCents === undefined || gainLossCents === undefined) continue;
          const operands = [
            proceedsCents,
            -basisCents,
            -gainLossCents,
            ...(washSaleCents === undefined ? [] : [washSaleCents]),
            ...(marketDiscountCents === undefined ? [] : [-marketDiscountCents]),
          ];
          const terms: IntervalTerm[] = [
            { value: proceedsCents, sign: 1 },
            { value: basisCents, sign: -1 },
            { value: gainLossCents, sign: -1 },
          ];
          if (washSaleCents !== undefined) terms.push({ value: washSaleCents, sign: 1, nonnegative: true });
          if (marketDiscountCents !== undefined) terms.push({ value: marketDiscountCents, sign: -1, nonnegative: true });
          if (sumSafeCents(operands) !== 0 && signedIntervalSumContainsZero(terms)) {
            roundedRows.add(detail);
            rounded.add(summary.pageIndex);
          }
        }
      }
      const conflicts =
        !overlapping.length && (summary.form8949Box || summary.covered !== undefined || summary.term !== "unknown")
          ? detailIndex.conflictRowsFor(summary, supportedBuckets)
          : [];
      const ambiguous = conflicts.length > 0;
      if (ambiguous) check.issues.push("Form 8949 category");
      if (check.rounding.length && (!check.issues.length || (!overlapping.length && !summary.summary.rowCount)))
        rounded.add(summary.pageIndex);
      if (overlapping.length && !check.issues.length) {
        corroborated.add(summary.pageIndex);
        if (rollup || check.rounding.length) continue;
        if (
          summary.proceedsCents !== undefined &&
          summary.basisCents !== undefined &&
          summary.term !== "unknown" &&
          overlapping.every(
            (row) =>
              row.proceedsCents !== undefined &&
              row.basisCents !== undefined &&
              (!summary.account || row.account === summary.account) &&
              summary.term === row.term &&
              (summary.covered === undefined || summary.covered === row.covered),
          )
        )
          for (const row of overlapping) {
            const derived = dateTerm(row.detail);
            if (derived === "unknown" || derived === row.term) verified.add(row.detail);
          }
        continue;
      }
      if (
        ambiguous ||
        overlapping.length ||
        (summary.summary.rowCount ?? 0) > 0 ||
        check.issues.includes("gain/loss") ||
        check.issues.includes("row count")
      ) {
        const affectedPages = ambiguous
          ? [summary.pageIndex, ...conflicts.map((row) => row.pageIndex)]
          : [summary.pageIndex, ...bucket.pageIndices];
        for (const pageIndex of affectedPages) {
          mismatches.add(pageIndex);
          const fields = reasons.get(pageIndex) ?? new Set<string>();
          for (const issue of check.issues) fields.add(issue);
          reasons.set(pageIndex, fields);
        }
      }
      if (importable.has(summary) && !ambiguous && !overlapping.length && hasAmounts(summary)) {
        const keptSummary = complements.mergedScopes.get(summary) ?? preferPrecise(summary, preciseCopies);
        if (!keptSummary.form8949Box && keptSummary.covered === undefined && keptSummary.reportedOn1099B !== false)
          addReason(keptSummary.pageIndex, "unresolved Form 8949 category");
        keep(keptSummary);
      }
    }
  }
  const verifiedPages = new Set(
    pages
      .filter(
        ({ page, pageIndex }) =>
          !mismatches.has(pageIndex) && page.capitalLots?.length && page.capitalLots.every((row) => verified.has(row)),
      )
      .map((row) => row.pageIndex),
  );
  return { kept, mismatches, verifiedPages, rounded, roundedRows, reasons, corroborated };
}
