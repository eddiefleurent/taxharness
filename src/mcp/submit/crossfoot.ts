import { type NormalizedPage, verifyW2Identities } from "../../ai/index.js";
import { attachCapitalLotLifecycle } from "../../pipeline/capital-lot-lifecycle.js";
import { crossfootBoxes } from "../../pipeline/crossfoot.js";
import { normalizePersistedAccountLast4 } from "../../pipeline/draft-lifecycle-merge.js";
import { normalizeNativeOwnerHint, normalizeNativeRecipient } from "../../pipeline/ingest-records.js";
import { reconcileNativeBrokerSales } from "../../pipeline/native-pdf/native-1099-b.js";
import { collectNativePageWarnings } from "../../pipeline/native-pdf/native-page-warnings.js";
import { nativeRecordIdentity } from "../../pipeline/native-pdf/native-pdf-records.js";
import type { RecordLifecycles } from "../../pipeline/statement-lifecycle.js";
import type { W2OwnerHints } from "../../pipeline/types.js";
import { Box12EntrySchema, type CapitalLot } from "../../tax/core/schemas.js";
import { printedWashSaleCents } from "../core/wash-sale-helpers.js";
import { statementEvidenceOrder } from "./pages.js";
import { type DocState, type Finding, tagLocalLotId } from "./records.js";

export function reconcileSubmittedPages(
  states: DocState[],
  lots: object[],
  year: number,
  warnings: Finding[],
  lifecycles?: RecordLifecycles,
  ownerHints?: W2OwnerHints,
) {
  const groups = new Map<string, { pageIndex: number; page: NormalizedPage }[]>();
  const original = new Set(lots);
  const projectedRows = new Map<object, CapitalLot>();
  for (const [pageIndex, state] of states.entries()) {
    const key = state.pathDigest ?? `single:${pageIndex}`;
    const group = groups.get(key) ?? [];
    groups.set(key, group);
    const page = state.page ?? { pageKind: "tax_form", legibility: "clear", taxYear: year };
    const nativeLots = page.capitalLots ?? [];
    const engineLots = state.extracted.filter((record): record is CapitalLot => original.has(record));
    const projected = engineLots.map((lot) => {
      const metadata = state.engineEvidence?.get(lot);
      return {
        source: lot.source,
        term: lot.term,
        covered: metadata?.covered,
        reportedOn1099B: metadata?.reportedOn1099B,
        payerOrEmployerName: metadata?.unnamed ? undefined : lot.broker,
        accountLast4: lot.accountId?.slice(-4),
        proceedsCents: lot.proceedsCents,
        basisCents: lot.costBasisCents,
        washSaleCents: printedWashSaleCents(lot),
        adjustmentCents: lot.adjustmentCents,
        adjustmentCode: lot.adjustmentCode,
        gainLossCents: metadata?.gainLossCents,
        form8949Box: metadata?.form8949Box,
      };
    });
    for (const [index, row] of projected.entries()) {
      const engineLot = engineLots[index];
      if (engineLot !== undefined) projectedRows.set(row, engineLot);
    }
    group.push({ pageIndex, page: { ...page, capitalLots: [...projected, ...nativeLots] } });
  }
  const importedEngineLots = new Set<object>();
  const withheldPages = new Set<number>();
  let groupDocumentIndex = 0;
  for (const group of groups.values()) {
    groupDocumentIndex++;
    const first = group[0];
    if (first === undefined) continue;
    const sales = reconcileNativeBrokerSales(statementEvidenceOrder(group, states), first.pageIndex, true, ownerHints);
    for (const { pageIndex, page } of group) {
      const state = states[pageIndex];
      if (state === undefined) continue;
      for (const warning of collectNativePageWarnings(page, year, {
        roundedRows: sales.roundedRows,
        appliedSummaries: sales.appliedSummaries,
      })) {
        state.findings.push({ code: warning.code, message: warning.message, ...(warning.path ? { path: warning.path } : {}) });
      }
    }
    if (lifecycles) {
      const orderedEntries = sales.kept
        .filter((entry) => states[entry.pageIndex] !== undefined && !(entry.detail && projectedRows.has(entry.detail)))
        .map((entry, order) => ({
          entry,
          order,
          isContinuation: states[entry.pageIndex]?.page?.pageKind === "continuation" ? 1 : 0,
          explicitPage: states[entry.pageIndex]?.explicitPageNumber,
        }))
        .sort((a, b) =>
          a.explicitPage !== undefined && b.explicitPage !== undefined
            ? a.explicitPage - b.explicitPage || a.order - b.order
            : a.isContinuation - b.isContinuation || a.order - b.order,
        );
      for (const { entry } of orderedEntries) {
        const state = states[entry.pageIndex];
        if (state === undefined) continue;
        const native = nativeRecordIdentity(entry.lot);
        const account = native?.accountLast4 ?? entry.detail?.accountLast4 ?? entry.lot.accountId?.replace(/^\*+/, "") ?? null;
        const recipient = normalizeNativeRecipient(native?.recipientName);
        const ownerHint = normalizeNativeOwnerHint(native?.ownerHint);
        const kind = entry.lot.source === "crypto" ? "crypto" : "1099_b";
        const isCorrectedLot = Boolean(native?.corrected || entry.detail?.corrected);
        const meta = attachCapitalLotLifecycle({
          record: entry.lot,
          lifecycles,
          documentIndex: groupDocumentIndex,
          pageIndex: Math.max(0, (state.pageNumber ?? entry.pageIndex + 1) - 1),
          kind,
          broker: entry.lot.broker,
          account,
          recipient,
          ownerHint,
          corrected: isCorrectedLot,
        });
        if (meta.lifecycle === "corrected") entry.lot.corrected = true;
        const accountSuffix = normalizePersistedAccountLast4(meta.account);
        if (accountSuffix && !entry.lot.accountLast4) entry.lot.accountLast4 = accountSuffix;
        if (!entry.lot.ownerHint && (meta.ownerHint === "primary" || meta.ownerHint === "spouse" || meta.ownerHint === "joint")) {
          entry.lot.ownerHint = meta.ownerHint;
        }
      }
    }
    for (const entry of sales.kept) {
      const state = states[entry.pageIndex];
      if (state === undefined) continue;
      const submitted = entry.detail ? projectedRows.get(entry.detail) : undefined;
      if (submitted) {
        importedEngineLots.add(submitted);
        const metadata = state.engineEvidence?.get(submitted);
        if (metadata?.unnamed && entry.lot.broker !== "Unknown broker") submitted.broker = entry.lot.broker;
        if (metadata?.covered === undefined && entry.covered !== undefined) submitted.covered = entry.covered;
        if (metadata?.reportedOn1099B === undefined && entry.lot.reportedOn1099B === false) submitted.reportedOn1099B = false;
        if (!submitted.accountId && entry.lot.accountId) submitted.accountId = entry.lot.accountId;
        continue;
      }
      if (state.pathDigest) entry.lot.id = tagLocalLotId(entry.lot.id, state.pathDigest);
      if (entry.omittedCryptoCoverage) {
        state.legacyCryptoReplayLots ??= new WeakSet();
        state.legacyCryptoReplayLots.add(entry.lot);
      }
      lots.push(entry.lot);
      state.extracted.push(entry.lot);
      state.counts.capitalLots = (state.counts.capitalLots ?? 0) + 1;
      if (entry.needsBasis)
        state.findings.push({
          code: "missing_cost_basis",
          message: "A capital sale has missing cost basis. Verify its basis before filing.",
        });
      if (entry.needsTerm)
        state.findings.push({
          code: "unknown_holding_period",
          message: "A capital sale has an unknown holding period and was imported as short-term. Verify it before filing.",
        });
    }
    for (const { pageIndex } of group) {
      const state = states[pageIndex];
      if (state === undefined) continue;
      const brokerInput = state.page?.form1099BSummaries?.some((row) => !row.voided);
      if (
        brokerInput &&
        state.extracted.length === 0 &&
        !sales.corroborated.has(pageIndex) &&
        !sales.mismatches.has(pageIndex) &&
        !state.findings.some((finding) => finding.code === "empty_read")
      )
        state.findings.push({
          code: "empty_read",
          message: "Broker data on this page has no usable sale amounts. Verify the printed values.",
        });
    }
    const groupHasSummary = group.some(({ page }) => page.form1099BSummaries?.some((row) => !row.voided));
    for (const index of sales.mismatches) {
      const reasonList = [...(sales.reasons.get(index) ?? [])];
      const reason = reasonList.join(", ");
      if (reason.includes("ambiguous broker payer")) withheldPages.add(index);
      const state = states[index];
      if (state === undefined) continue;
      const message =
        reasonList.length === 1 && reasonList[0] === "unresolved Form 8949 category"
          ? "Capital sale has an unresolved Form 8949 category. Specify form8949Box (A-L), covered: true, or covered: false with reportedOn1099B (true for Box B/E, false for Box C/F) and verify this page before filing."
          : !groupHasSummary
            ? `Capital sale data has an issue${reason ? ` (${reason})` : ""}. Re-read this page before filing.`
            : `Broker summary and details disagree${reason ? ` on ${reason}` : ""}. Re-read this page before filing.`;
      state.findings.push({ code: "box_total_mismatch", message });
    }
    for (const index of sales.rounded) {
      const state = states[index];
      if (state === undefined) continue;
      warnings.push({
        code: "crossfoot_rounding",
        message: "Broker totals differ within the declared whole-dollar rounding tolerance.",
        pageNumber: state.pageNumber,
        pathDigest: state.pathDigest,
      });
    }
  }
  let retained = 0;
  for (const lot of lots) if (!original.has(lot) || importedEngineLots.has(lot)) lots[retained++] = lot;
  for (const [pageIndex, state] of states.entries()) {
    if (!withheldPages.has(pageIndex) || !state.extracted.some((row) => original.has(row) && !importedEngineLots.has(row))) continue;
    const finding = state.findings.find((item) => item.message.includes("ambiguous broker payer"));
    if (finding) {
      finding.code = "ambiguous_broker_payer";
      finding.message += " The unassigned sale was not imported.";
    }
  }
  lots.length = retained;
  for (const state of states) {
    for (const item of state.findings) {
      item.pathDigest ??= state.pathDigest;
      item.pageNumber = state.pageNumber;
      if (
        item.code === "box_total_mismatch" ||
        item.code === "w2_identity" ||
        item.code === "empty_read" ||
        item.code === "broker_summary_unapplied" ||
        item.code === "conflicting_page_submission" ||
        item.code === "ambiguous_broker_payer" ||
        item.code === "w2_multi_state" ||
        item.code === "w2_local_withholding" ||
        item.code === "w2_generic_section_125" ||
        item.code === "form_1099_multi_state" ||
        item.code === "unsupported_1099_misc_box" ||
        item.code === "prior_year_missing_tax_year"
      )
        warnings.push(item);
    }
  }
  return states.flatMap((state) => state.findings);
}

export function checkEngineBoxes(key: string, row: Record<string, unknown>, index: number, state: DocState, year: number) {
  if (!["w2s", "form1099Ints", "form1099Divs", "form1099Rs"].includes(key)) return;
  const record = Object.fromEntries(Object.entries(row).filter(([k, v]) => k.endsWith("Cents") && Number.isSafeInteger(v)));
  if (key === "w2s") {
    record.box4SsWithheldCents = record.socialSecurityTaxWithheldCents;
    if (Array.isArray(row.box12))
      record.box12 = row.box12.slice(0, 50).flatMap((item) => {
        const parsed = Box12EntrySchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      });
  }
  if (key === "form1099Divs") {
    record.box2aCapitalGainDistributionsCents = record.box2aCapitalGainDistCents;
    record.box12ExemptInterestDividendsCents = record.exemptInterestDividendsCents;
  }
  const page: Partial<NormalizedPage> = { [key]: [record] };
  for (const issue of crossfootBoxes(page))
    state.findings.push({ code: "box_total_mismatch", message: issue.message, path: `${key}[${index}]` });
  for (const warning of verifyW2Identities(page.w2s ?? [], year))
    state.findings.push({ code: "w2_identity", message: warning.message, path: `${key}[${index}]` });
}
