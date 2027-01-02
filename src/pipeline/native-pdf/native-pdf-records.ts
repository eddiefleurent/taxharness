import type { NormalizedPage } from "../../ai/index.js";
import {
  type EngineRecords,
  ExtractedForm1098Schema,
  ExtractedForm1099DivSchema,
  ExtractedForm1099IntSchema,
  ExtractedForm1099MiscSchema,
  ExtractedForm1099NecSchema,
  ExtractedForm1099RSchema,
  ExtractedForm3921Schema,
  ExtractedForm3922Schema,
  FORM_1099_MISC_SE_TAX_REVIEW_WARNING,
  RECORD_ARRAY_KEYS,
  TAX_BEARING_PAGE_KINDS,
  toEngine1098,
  toEngine1099Div,
  toEngine1099Int,
  toEngine1099Misc,
  toEngine1099Nec,
  toEngine1099R,
  toEngine3921,
  toEngine3922,
} from "../../ai/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { FilingStatus } from "../../tax/core/schemas.js";
import { hasExplicitSummaryEvidence } from "../multi-account-summary.js";
import { ownerForRecipient } from "../owner.js";
import type { PageStageResult, W2OwnerHints } from "../types.js";
import { reconcileNativeBrokerSales } from "./native-1099-b.js";
import { hasEducationHealth, mapNativeEducationHealth } from "./native-education-health.js";
import { mapNativeInfoReturns } from "./native-info-return-records.js";
import { collectNativePageWarnings } from "./native-page-warnings.js";
import type { PageWorkItem } from "./native-pdf-pages.js";
import { collectDocumentPriorTaxYears, isNativePriorYear1040Candidate, nativePriorReturnSummary } from "./native-prior-return.js";
import {
  hasPrintedValues,
  mapNativeRecords,
  type NativeIdentity,
  type NativeSummaryIdentity,
  nativeIdentities,
  recordUncertainOwner,
  resolveIndividualOwner,
  type UncertainOwnerNotice,
} from "./native-record-map.js";
import { hasSpecialForms, mapNativeSpecialForms } from "./native-special-forms.js";
import { reportedStates, withStateRows } from "./native-state-rows.js";
import { mapNativeW2s } from "./native-w2-records.js";

export function nativeRecordIdentity(record: object): (NativeIdentity & NativeSummaryIdentity) | undefined {
  return nativeIdentities.get(record);
}

export function nativeRecordIsSummary(record: object): boolean {
  const identity = nativeIdentities.get(record);
  if (!identity) return false;
  return hasExplicitSummaryEvidence(identity.isSummary, identity.copyLabel);
}

export function collectNativeRecordMeta(record: object, owners: WeakMap<object, string>, summaryFlags: WeakMap<object, boolean>): void {
  const ownerHint = nativeIdentities.get(record)?.ownerHint;
  if (ownerHint) owners.set(record, ownerHint.trim().toLowerCase());
  if (nativeRecordIsSummary(record)) summaryFlags.set(record, true);
}

function matchedRecipientOwner(
  row: { recipientName?: string; ownerHint?: string },
  hints: W2OwnerHints | undefined,
): "primary" | "spouse" | "joint" | undefined {
  const ownership = ownerForRecipient(row.recipientName, hints, row.ownerHint);
  if (!ownership.uncertain) return ownership.owner;
  return row.ownerHint === "spouse" || row.ownerHint === "joint" ? row.ownerHint : undefined;
}

export { isNativePriorYear1040Candidate, nativePriorReturnSummary };

function hasVoidedNativeRecords(page: NormalizedPage): boolean {
  return Object.values(page).some(
    (value) =>
      Array.isArray(value) && value.some((row) => row !== null && typeof row === "object" && "voided" in row && row.voided === true),
  );
}

function hasNonVoidedNativeRecords(page: NormalizedPage): boolean {
  return RECORD_ARRAY_KEYS.some((key) =>
    (page[key] ?? []).some((row) => row !== null && typeof row === "object" && !("voided" in row && row.voided === true)),
  );
}

const SKIP_VALUE_CHECK = new Set(
  "capitalLots form1099BSummaries form1098Ts form1095As form1099Ltcs form1099Cs scheduleK1s formTypes".split(" "),
);

function hasValueLessTaxRow(page: NormalizedPage): boolean {
  return Object.entries(page).some(
    ([k, v]) =>
      !SKIP_VALUE_CHECK.has(k) &&
      Array.isArray(v) &&
      v.some((r) => r !== null && typeof r === "object" && !("voided" in r && r.voided) && !hasPrintedValues(r)),
  );
}

export function nativePageRecords(
  page: NormalizedPage,
  id: string,
  hints?: W2OwnerHints,
  filingStatus: FilingStatus = "mfj",
  failures?: string[],
  warnings?: string[],
  uncertainOwners?: UncertainOwnerNotice[],
): EngineRecords[] {
  const shares = (v: string | undefined) => (v === undefined ? undefined : Number(v));
  const map = <R extends NativeIdentity & NativeSummaryIdentity, O extends object>(
    rows: readonly R[] | undefined,
    suffix: string,
    fn: (row: R, recId: string, payer: string, index: number) => O | undefined,
  ) => mapNativeRecords(rows, `${id}-${suffix}`, fn, failures);
  const mapStated = <R extends NativeIdentity & NativeSummaryIdentity & Parameters<typeof withStateRows>[0], P, O extends object>(
    rows: readonly R[] | undefined,
    suffix: string,
    schema: { parse: (v: unknown) => P },
    toEngine: (p: P, reviewWarnings?: string[]) => O,
    fields: (row: R, st: ReturnType<typeof reportedStates>[number] | undefined) => Record<string, unknown>,
    owned?: { formKey: string; formLabel: string },
  ) =>
    map(rows, suffix, (row, recId, payer, index) => {
      const st = reportedStates(row)[0];
      const resolved = owned ? resolveIndividualOwner(row, hints, filingStatus) : undefined;
      const mapped = withStateRows(
        row,
        toEngine(schema.parse({ ...row, id: recId, payer, ...fields(row, st), ...(resolved ? { owner: resolved.owner } : {}) }), warnings),
      );
      if (owned) recordUncertainOwner(uncertainOwners, Boolean(resolved?.uncertain), owned.formKey, owned.formLabel, index);
      return mapped;
    });
  const ints = map(page.form1099Ints, "int", (row, recId, payer) => {
    const st = reportedStates(row)[0];
    const parsed = ExtractedForm1099IntSchema.parse({
      ...row,
      id: recId,
      payer,
      owner: matchedRecipientOwner(row, hints),
      state: st?.state ?? null,
      box17StateWithholdingCents: st?.stateTaxWithheldCents ?? null,
    });
    const pab = row.box9PrivateActivityBondInterestCents;
    return withStateRows(row, { ...toEngine1099Int(parsed), ...(pab === undefined ? {} : { box9PrivateActivityBondInterestCents: pab }) });
  });
  const divs = mapStated(page.form1099Divs, "div", ExtractedForm1099DivSchema, toEngine1099Div, (row, st) => ({
    box2aCapitalGainDistCents: row.box2aCapitalGainDistributionsCents,
    section199aDividendsCents: row.box5Section199aDividendsCents,
    exemptInterestDividendsCents: row.box12ExemptInterestDividendsCents,
    owner: matchedRecipientOwner(row, hints),
    state: st?.state ?? null,
    box16StateWithholdingCents: st?.stateTaxWithheldCents ?? null,
  }));
  const rs = mapStated(
    page.form1099Rs,
    "r",
    ExtractedForm1099RSchema,
    toEngine1099R,
    (row, st) => ({
      box2bTaxableAmountNotDetermined: row.box2bTaxableNotDetermined,
      iraSepSimple: row.box7IraSepSimple,
      state: st?.state,
      box14StateWithheldCents: st?.stateTaxWithheldCents,
    }),
    { formKey: "form1099Rs", formLabel: "Form 1099-R" },
  );
  const necs = mapStated(
    page.form1099Necs,
    "nec",
    ExtractedForm1099NecSchema,
    toEngine1099Nec,
    (row, st) => ({
      box1NonemployeeCompensationCents: row.box1NonemployeeCompCents,
      state: st?.state,
      box5StateWithheldCents: st?.stateTaxWithheldCents,
    }),
    { formKey: "form1099Necs", formLabel: "Form 1099-NEC" },
  );
  const miscs = mapStated(
    page.form1099Miscs,
    "misc",
    ExtractedForm1099MiscSchema,
    toEngine1099Misc,
    (_row, st) => ({ state: st?.state, box16StateWithheldCents: st?.stateTaxWithheldCents }),
    { formKey: "form1099Miscs", formLabel: "Form 1099-MISC" },
  );
  const mortgages = map(page.form1098s, "1098", (row, recId, lender) =>
    toEngine1098(ExtractedForm1098Schema.parse({ ...row, id: recId, lender, box10PropertyTaxesCents: row.propertyTaxCents })),
  );
  const options = map(page.form3921s, "3921", (row, recId, corporation) =>
    toEngine3921(ExtractedForm3921Schema.parse({ ...row, id: recId, corporation, sharesTransferred: shares(row.sharesTransferred) })),
  );
  const purchases = map(page.form3922s, "3922", (row, recId, corporation) =>
    toEngine3922(ExtractedForm3922Schema.parse({ ...row, id: recId, corporation, sharesTransferred: shares(row.sharesTransferred) })),
  );
  const batches: EngineRecords[] = [
    ...mapNativeInfoReturns(page, id, hints, failures, warnings, filingStatus, uncertainOwners),
    { kind: "w2", records: mapNativeW2s(page, id, hints, filingStatus, failures) },
    { kind: "1099_int", records: ints },
    { kind: "1099_div", records: divs },
    { kind: "1099_r", records: rs },
    { kind: "1099_nec", records: necs },
    { kind: "1099_misc", records: miscs },
    { kind: "form_1098", records: mortgages },
    { kind: "form_3921", records: options },
    { kind: "form_3922", records: purchases },
  ];
  return batches.filter((batch) => batch.records.length > 0);
}

export function reconcileNativePdfDocuments(
  work: readonly PageWorkItem[],
  results: PageStageResult[],
  hints: W2OwnerHints | undefined,
  filingStatus: FilingStatus | undefined,
  filingTaxYear?: number,
): void {
  type Entry = { pageIndex: number; page: NormalizedPage; result: PageStageResult };
  const documents = new Map<number, Entry[]>();
  for (const [index, { documentIndex, pageIndex }] of work.entries()) {
    const result = results[index];
    if (!result) continue;
    const page = result.nativePage;
    if (!page) continue;
    const failures: string[] = [];
    const reviewWarnings: string[] = [];
    const uncertainOwners: UncertainOwnerNotice[] = [];
    result.nativeRecords = nativePageRecords(
      page,
      `native-${documentIndex}-${pageIndex}`,
      hints,
      filingStatus,
      failures,
      reviewWarnings,
      uncertainOwners,
    );
    for (const message of new Set(reviewWarnings))
      result.importWarnings.push({
        filename:
          message === FORM_1099_MISC_SE_TAX_REVIEW_WARNING || message.startsWith("Form 1099-MISC") ? "Form 1099-MISC" : "Form 1099-Q",
        message,
      });
    const educationHealth = mapNativeEducationHealth(page, { documentIndex, pageIndex });
    if (hasEducationHealth(educationHealth)) result.educationHealth = educationHealth;
    const specialForms = mapNativeSpecialForms(page, { documentIndex, pageIndex }, hints, filingStatus, uncertainOwners);
    if (hasSpecialForms(specialForms)) result.specialForms = specialForms;
    if (uncertainOwners.length > 0) {
      result.pagesNeedingReview = 1;
      for (const message of new Set(uncertainOwners.map((notice) => notice.message)))
        result.importWarnings.push({ filename: `Document ${documentIndex}`, message: `Page ${pageIndex + 1}: ${message}` });
      result.audit = { ...result.audit, needsHumanReview: true };
    }
    if (failures.length > 0) {
      result.extractionFailure = "schema_validation";
      result.pagesNeedingReview = 1;
      result.importWarnings.push({
        filename: `Document ${documentIndex}`,
        message: `Page ${pageIndex + 1}: A record on this page failed schema validation and was not imported. Review this page before filing.`,
      });
      result.audit = { ...result.audit, needsHumanReview: true, extractionFailure: "schema_validation" };
    }
    const entries = documents.get(documentIndex);
    if (entries) entries.push({ pageIndex, page, result });
    else documents.set(documentIndex, [{ pageIndex, page, result }]);
  }
  for (const [documentIndex, entries] of documents) {
    const byPage = new Map(entries.map(({ pageIndex, result }) => [pageIndex, result]));
    const { kept, mismatches, reasons, rounded, roundedRows, corroborated, appliedSummaries } = reconcileNativeBrokerSales(
      entries,
      documentIndex,
      true,
      hints,
    );
    const warn = (pageIndex: number, message: string) => {
      const result = byPage.get(pageIndex);
      if (!result) return;
      result.importWarnings.push({ filename: `Document ${documentIndex}`, message: `Page ${pageIndex + 1}: ${message}` });
      result.pagesNeedingReview = 1;
      result.audit.needsHumanReview = true;
    };
    for (const { pageIndex, lot, needsBasis, needsTerm } of kept) {
      const result = byPage.get(pageIndex);
      if (!result) continue;

      const kind = lot.source === "crypto" ? "crypto" : "1099_b";
      const batch = (result.nativeRecords ?? []).find((batch) => batch.kind === kind);
      if (batch?.kind === "crypto" || batch?.kind === "1099_b") batch.records.push(lot);
      else result.nativeRecords?.push({ kind, records: [lot] });
      if (needsBasis && !result.importWarnings.some((warning) => warning.message.includes("missing cost basis")))
        warn(pageIndex, "A capital sale has missing cost basis. Verify its basis before filing.");
      if (needsTerm && !result.importWarnings.some((warning) => warning.message.includes("unknown holding period")))
        warn(pageIndex, "A capital sale has an unknown holding period and was imported as short-term. Verify it before filing.");
    }
    const hasSummary = entries.some(({ page }) => page.form1099BSummaries?.some((row) => !row.voided));
    const hasDetails = entries.some(({ page }) => page.capitalLots?.some((row) => !row.voided));
    for (const pageIndex of mismatches) {
      const reasonList = [...(reasons.get(pageIndex) ?? [])];
      const fields = reasonList.join(", ");
      const message =
        reasonList.length === 1 && reasonList[0] === "unresolved Form 8949 category"
          ? "Capital sale has an unresolved Form 8949 category. Specify form8949Box (A-L), covered: true, or covered: false with reportedOn1099B (true for Box B/E, false for Box C/F) and verify this page before filing."
          : !hasSummary || !hasDetails
            ? `Capital sale data has an issue${fields ? ` (${fields})` : ""}. Verify before filing.`
            : `The broker summary and overlapping sale details disagree. Verify ${fields || "totals"} before filing.`;
      warn(pageIndex, message);
    }
    for (const pageIndex of rounded) {
      const result = byPage.get(pageIndex);
      result?.importWarnings.push({
        filename: `Document ${documentIndex}`,
        message: `Page ${pageIndex + 1}: Broker totals differ within whole-dollar rounding tolerance.`,
      });
    }
    const priorTaxYears = filingTaxYear !== undefined ? collectDocumentPriorTaxYears(entries, filingTaxYear) : new Set<number>();
    const [onlyPriorTaxYear] = priorTaxYears;
    const fallbackPriorTaxYear = priorTaxYears.size === 1 ? onlyPriorTaxYear : undefined;
    for (const { pageIndex, page, result } of entries) {
      for (const warning of collectNativePageWarnings(page, filingTaxYear ?? page.taxYear ?? 0, { roundedRows, appliedSummaries }))
        warn(pageIndex, warning.message);
      if (page.legibility === "degraded")
        warn(
          pageIndex,
          "This page has degraded scan legibility (cropped, faint, or skewed). Verify all extracted boxes and totals before filing.",
        );
      else if (page.uncertainFields?.length)
        warn(pageIndex, "The transcription marked individual fields as uncertain. Verify them against the source page.");
      const priorReturnSummary =
        filingTaxYear !== undefined ? nativePriorReturnSummary(page, filingTaxYear, fallbackPriorTaxYear) : undefined;
      if (priorReturnSummary) result.priorReturnSummary = priorReturnSummary;
      else if (filingTaxYear !== undefined && page.taxYear == null && isNativePriorYear1040Candidate(page, filingTaxYear)) {
        const yearsList = [...priorTaxYears].sort((a, b) => a - b).join(", ");
        warn(
          pageIndex,
          priorTaxYears.size > 1
            ? `This prior-year Form 1040 page has no printed tax year and the document contains multiple prior tax years (${yearsList}). Review before filing.`
            : "This prior-year Form 1040 page has no printed tax year and could not be matched to a prior tax year. Review before filing.",
        );
      }
      const count =
        sumSafeCents((result.nativeRecords ?? []).map((batch) => batch.records.length)) +
        (result.educationHealth ? result.educationHealth.form1098Ts.length + result.educationHealth.form1095As.length : 0) +
        (result.specialForms
          ? result.specialForms.form1099Ltcs.length + result.specialForms.form1099Cs.length + (result.specialForms.scheduleK1s?.length ?? 0)
          : 0);
      if (count > 0 && hasValueLessTaxRow(page))
        warn(
          pageIndex,
          "A detected tax form record on this page had no printed dollar amounts and was not imported. Check for cropped or missing boxes before filing.",
        );
      const voidStatement =
        count === 0 && hasVoidedNativeRecords(page) && !hasNonVoidedNativeRecords(page) && result.extractionFailure === undefined;
      if (voidStatement)
        result.importWarnings.push({
          filename: `Document ${documentIndex}`,
          message: `Page ${pageIndex + 1} was skipped (void statement).`,
        });
      const emptyTaxRead =
        count === 0 &&
        !voidStatement &&
        (!corroborated.has(pageIndex) || mismatches.has(pageIndex)) &&
        !priorReturnSummary &&
        TAX_BEARING_PAGE_KINDS.has(page.pageKind) &&
        result.unsupportedForms.length === 0 &&
        result.extractionFailure === undefined;
      if (emptyTaxRead) {
        result.extractionFailure = "empty_read";
        result.pagesNeedingReview = 1;
        result.importWarnings.push({
          filename: `Document ${documentIndex}`,
          message: `Page ${pageIndex + 1}: This page looks like a tax form, continuation, or summary but no records were extracted. Check it before filing.`,
        });
      }
      result.audit = {
        ...result.audit,
        skippedAsNoise: false,
        recordsExtracted: count,
        outcome:
          result.extractionFailure || result.audit.outcome === "unresolved"
            ? "unresolved"
            : count > 0
              ? "records_extracted"
              : result.pagesNeedingReview
                ? "unresolved"
                : "nothing_to_import",
        ...(emptyTaxRead ? { needsHumanReview: true, extractionFailure: "empty_read" as const } : {}),
        ...(result.extractionFailure ? { needsHumanReview: true, extractionFailure: result.extractionFailure } : {}),
        ...(priorReturnSummary ? { skipReason: "prior_year_1040" as const } : {}),
        ...(voidStatement ? { skipReason: "void_statement" as const } : {}),
      };
      delete result.nativePage;
    }
  }
}
