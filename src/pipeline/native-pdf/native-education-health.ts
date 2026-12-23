import type { NormalizedPage } from "../../ai/index.js";
import type { Form8962Month } from "../../tax/core/form-8962.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { StateCode, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { FilingStatus } from "../../tax/core/schemas-forms.js";
import type { Form8863Input, Form8863Student } from "../../tax/index.js";
import { dedupeKeyWithDocFallback } from "../special-forms-assembly.js";
import type { Native1095A, Native1098T, NativeEducationHealth } from "../types.js";
import { hasPrintedValues, safePayer } from "./native-record-map.js";

export type { Native1095A, Native1098T, NativeEducationHealth };

type Form8962Input = NonNullable<TaxReturnInputDraft["form8962"]>;
type Row1098T = NonNullable<NormalizedPage["form1098Ts"]>[number];
type Row1095A = NonNullable<NormalizedPage["form1095As"]>[number];

interface EducationHealthAssembly {
  form8863?: Form8863Input;
  form8962?: Form8962Input;
  warnings: Array<{ filename: string; message: string }>;
  duplicatesDropped: number;
}

const MAX_STUDENTS = 20;
const norm = (value: string | undefined | null): string => (value ?? "").trim().toUpperCase().replace(/\s+/g, " ");
const nonNegative = (cents: number | undefined | null): number => Math.max(0, cents ?? 0);

function map1098T(row: Row1098T, location?: { documentIndex: number; pageIndex: number }): Native1098T {
  return {
    institution: safePayer(row.payerOrEmployerName, "Unknown institution"),
    studentName: row.recipientName ?? undefined,
    accountLast4: row.accountLast4 ?? undefined,
    ...(row.corrected === true ? { corrected: true } : {}),
    ...(location ? { documentIndex: location.documentIndex, pageIndex: location.pageIndex } : {}),
    box1Cents: nonNegative(row.box1PaymentsReceivedCents),
    box4Cents: nonNegative(row.box4PriorYearAdjustmentsCents),
    box5Cents: nonNegative(row.box5ScholarshipsGrantsCents),
    box6Cents: nonNegative(row.box6PriorYearScholarshipAdjustmentsCents),
    box7: row.box7NextYearAcademicPeriod === true,
    halfTime: row.box8AtLeastHalfTime === true,
    graduate: row.box9GraduateStudent === true,
  };
}

function map1095A(row: Row1095A, location?: { documentIndex: number; pageIndex: number }): Native1095A {
  const byMonth = new Map<number, { month: number } & Form8962Month>();
  for (const entry of row.months ?? []) {
    const printed = [entry.enrollmentPremiumCents, entry.slcspCents, entry.aptcCents].some((cents) => cents !== undefined);
    if (!printed || byMonth.has(entry.month)) continue;
    byMonth.set(entry.month, {
      month: entry.month,
      enrollmentPremiumsCents: nonNegative(entry.enrollmentPremiumCents),
      slcspCents: nonNegative(entry.slcspCents),
      aptcCents: nonNegative(entry.aptcCents),
    });
  }
  const annualPrinted = [row.annualEnrollmentPremiumCents, row.annualSlcspCents, row.annualAptcCents].some((cents) => cents !== undefined);
  return {
    marketplaceIdentifier: row.marketplaceIdentifier ?? undefined,
    policyNumber: row.policyNumber ?? undefined,
    recipientName: row.recipientName ?? undefined,
    accountLast4: row.accountLast4 ?? undefined,
    ...(row.corrected === true ? { corrected: true } : {}),
    ...(location ? { documentIndex: location.documentIndex, pageIndex: location.pageIndex } : {}),
    months: [...byMonth.values()].sort((a, b) => a.month - b.month),
    annual: annualPrinted
      ? {
          enrollmentPremiumsCents: nonNegative(row.annualEnrollmentPremiumCents),
          slcspCents: nonNegative(row.annualSlcspCents),
          aptcCents: nonNegative(row.annualAptcCents),
        }
      : undefined,
  };
}

export function mapNativeEducationHealth(
  page: NormalizedPage,
  location?: { documentIndex: number; pageIndex: number },
): NativeEducationHealth {
  const printed = <T extends object>(rows: readonly T[] | undefined): T[] =>
    (rows ?? []).filter((row) => !("voided" in row && row.voided === true) && hasPrintedValues(row));
  return {
    form1098Ts: printed(page.form1098Ts).map((row) => map1098T(row, location)),
    form1095As: printed(page.form1095As).map((row) => map1095A(row, location)),
  };
}

export function hasEducationHealth(records: NativeEducationHealth): boolean {
  return records.form1098Ts.length > 0 || records.form1095As.length > 0;
}

const form1098TBaseKey = (record: Native1098T): string =>
  JSON.stringify([
    norm(record.institution),
    norm(record.studentName),
    record.accountLast4 ?? null,
    record.corrected === true,
    record.box1Cents,
    record.box4Cents,
    record.box5Cents,
    record.box6Cents,
    record.box7,
    record.halfTime,
    record.graduate,
  ]);

const form1098TKey = (record: Native1098T): string =>
  dedupeKeyWithDocFallback(record, form1098TBaseKey, {
    hasIdentity: Boolean(record.studentName?.trim() || record.accountLast4?.trim()),
    includePageIndex: true,
  });

const form1095ABaseKey = (record: Native1095A): string =>
  JSON.stringify([
    norm(record.marketplaceIdentifier),
    norm(record.policyNumber),
    norm(record.recipientName),
    record.accountLast4 ?? null,
    record.corrected === true,
    record.months.map((m) => [m.month, m.enrollmentPremiumsCents, m.slcspCents, m.aptcCents]),
    record.annual ? [record.annual.enrollmentPremiumsCents, record.annual.slcspCents, record.annual.aptcCents] : null,
  ]);

const form1095AKey = (record: Native1095A): string =>
  dedupeKeyWithDocFallback(record, form1095ABaseKey, {
    hasIdentity: Boolean(record.policyNumber?.trim() || record.recipientName?.trim() || record.accountLast4?.trim()),
    includePageIndex: true,
  });

function uniqueBy<T>(records: readonly T[], keyOf: (record: T) => string): T[] {
  const seen = new Set<string>();
  return records.filter((record) => {
    const key = keyOf(record);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function dedupeEducationHealth(
  collected: readonly NativeEducationHealth[],
): NativeEducationHealth & { duplicatesDropped: number; warnings: Array<{ filename: string; message: string }> } {
  const all1098Ts = collected.flatMap((c) => c.form1098Ts);
  const all1095As = collected.flatMap((c) => c.form1095As);
  const form1098Ts = uniqueBy(all1098Ts, form1098TKey);
  const form1095As = uniqueBy(all1095As, form1095AKey);
  const tDuplicatesDropped = all1098Ts.length - form1098Ts.length;
  const aDuplicatesDropped = all1095As.length - form1095As.length;
  const warnings: Array<{ filename: string; message: string }> = [];
  if (tDuplicatesDropped > 0) {
    warnings.push({
      filename: "Form 1098-T",
      message: `Dropped ${tDuplicatesDropped} duplicate Form 1098-T record(s) with matching institution, student, account, and amounts. Verify totals if multiple distinct Form 1098-Ts share identical values.`,
    });
  }
  if (aDuplicatesDropped > 0) {
    warnings.push({
      filename: "Form 1095-A",
      message: `Dropped ${aDuplicatesDropped} duplicate Form 1095-A record(s) with matching marketplace, policy, recipient, account, and amounts. Verify totals if multiple distinct Form 1095-As share identical values.`,
    });
  }
  return { form1098Ts, form1095As, duplicatesDropped: tDuplicatesDropped + aDuplicatesDropped, warnings };
}

function studentFor(record: Native1098T, index: number): Form8863Student {
  const aotcPath = record.halfTime && !record.graduate;
  return {
    id: `1098t-${index}`,
    creditType: aotcPath ? "aotc" : "llc",
    qualifiedExpensesCents: Math.max(0, sumSafeCents([record.box1Cents, -record.box5Cents])),
    meetsAotcEligibility: aotcPath,
    details: {
      ...(record.studentName ? { name: record.studentName } : {}),
      institution: record.institution,
      received1098T: true,
      halfTime: record.halfTime,
    },
  };
}

function familySizeFor(filingStatus: FilingStatus): number {
  return filingStatus === "mfj" || filingStatus === "hoh" ? 2 : 1;
}

function assemble8962(forms: readonly Native1095A[], filingStatus: FilingStatus, warnings: EducationHealthAssembly["warnings"]) {
  const monthly = forms.filter((form) => form.months.length > 0);
  const annualOnly = forms.filter((form) => form.months.length === 0 && form.annual);
  const label = "Form 1095-A";
  for (const form of monthly) {
    const annual = form.annual;
    if (!annual) continue;
    const sums = {
      enrollmentPremiumsCents: sumSafeCents(form.months.map((m) => m.enrollmentPremiumsCents)),
      slcspCents: sumSafeCents(form.months.map((m) => m.slcspCents)),
      aptcCents: sumSafeCents(form.months.map((m) => m.aptcCents)),
    };
    if (
      sums.enrollmentPremiumsCents !== annual.enrollmentPremiumsCents ||
      sums.slcspCents !== annual.slcspCents ||
      sums.aptcCents !== annual.aptcCents
    ) {
      warnings.push({
        filename: label,
        message:
          "A Form 1095-A monthly rows do not add up to its printed Annual Totals row. The monthly rows were used; verify each month against the form before filing.",
      });
    }
  }
  const warn = (message: string) => warnings.push({ filename: label, message });
  warn(
    `Imported ${forms.length} Form 1095-A record(s) into Form 8962. Family size was set to ${familySizeFor(filingStatus)} from your filing status; confirm family size, household income, and any shared-policy allocation before filing.`,
  );
  if (monthly.length > 0) {
    const months = new Map<number, Form8962Month[]>();
    for (const form of monthly) {
      for (const { month, ...amounts } of form.months) months.set(month, [...(months.get(month) ?? []), amounts]);
    }
    if (annualOnly.length > 0)
      warn(
        "Some Form 1095-A records printed only annual totals and were not added because other records have monthly rows. Enter those amounts by month.",
      );
    let hasOverlappingMonths = false;
    const calendarMonths: Form8962Month[] = [];
    for (let month = 1; month <= 12; month += 1) {
      const rows = months.get(month) ?? [];
      if (rows.length > 1) hasOverlappingMonths = true;
      calendarMonths.push({
        enrollmentPremiumsCents: sumSafeCents(rows.map((r) => r.enrollmentPremiumsCents)),
        slcspCents: rows.find((r) => r.slcspCents > 0)?.slcspCents ?? 0,
        aptcCents: sumSafeCents(rows.map((r) => r.aptcCents)),
      });
    }
    if (hasOverlappingMonths)
      warn(
        "Multiple Form 1095-A policies overlapped in at least one month. One Column B (SLCSP) amount was used per month. Verify the benchmark for different states or marriage per IRS Form 8962 instructions before filing.",
      );
    return { months: calendarMonths };
  }
  const annuals = annualOnly.flatMap((form) => (form.annual ? [form.annual] : []));
  if (annuals.length > 1)
    warn("Used one annual Column B (SLCSP) amount. Verify coverage months and the applicable benchmark before filing.");
  return {
    annual: {
      enrollmentPremiumsCents: sumSafeCents(annuals.map((a) => a.enrollmentPremiumsCents)),
      slcspCents: annuals.find((a) => a.slcspCents > 0)?.slcspCents ?? 0,
      aptcCents: sumSafeCents(annuals.map((a) => a.aptcCents)),
    },
  };
}

export function assembleEducationHealth(
  collected: readonly NativeEducationHealth[],
  filingStatus: FilingStatus,
  state?: StateCode,
): EducationHealthAssembly {
  const { form1098Ts, form1095As, duplicatesDropped, warnings: dedupeWarnings } = dedupeEducationHealth(collected);
  const warnings: EducationHealthAssembly["warnings"] = [...dedupeWarnings];
  const result: EducationHealthAssembly = { warnings, duplicatesDropped };
  if (form1098Ts.length > 0) {
    const students = form1098Ts.slice(0, MAX_STUDENTS).map(studentFor);
    result.form8863 = { students, underAge24KiddieTaxIneligible: false };
    warnings.push({
      filename: "Form 1098-T",
      message:
        "Imported Form 1098-T into Form 8863 using Box 1 minus Box 5. Confirm out-of-pocket qualified expenses not on the form (books, supplies, required equipment), and confirm each student's American Opportunity versus Lifetime Learning eligibility (first four years, half-time, no felony drug conviction, prior credit years).",
    });
    if (form1098Ts.length > MAX_STUDENTS)
      warnings.push({
        filename: "Form 1098-T",
        message: `Only the first ${MAX_STUDENTS} Form 1098-T records were imported into Form 8863.`,
      });
    if (form1098Ts.some((r) => r.box4Cents > 0 || r.box6Cents > 0))
      warnings.push({
        filename: "Form 1098-T",
        message:
          "A Form 1098-T reports prior-year adjustments (Box 4 or Box 6). Review whether a prior-year credit must be recaptured; it was not calculated automatically.",
      });
  }
  if (form1095As.length > 0) {
    const coverage = assemble8962(form1095As, filingStatus, warnings);
    if (state === undefined || state === "none")
      warnings.push({
        filename: "Form 1095-A",
        message:
          "No home state was set, so Form 8962 used the federal poverty line for the 48 contiguous states and D.C. Change the region if the household lived in Alaska or Hawaii.",
      });
    result.form8962 = {
      familySize: familySizeFor(filingStatus),
      region: state === "AK" ? "alaska" : state === "HI" ? "hawaii" : "contiguous",
      dependentModifiedAgiCents: 0,
      mfsDomesticAbuseOrAbandonmentException: false,
      ...coverage,
    };
  }
  return result;
}
