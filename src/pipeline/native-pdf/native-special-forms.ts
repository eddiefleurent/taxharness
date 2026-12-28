import type { NormalizedPage } from "../../ai/index.js";
import type { FilingStatus, Form982Input } from "../../tax/core/schemas.js";
import type { AcceleratedDeathBenefitsInput } from "../../tax/core/schemas-individual-breaks.js";
import type { ScheduleK1Detail } from "../../tax/core/schemas-k1.js";
import {
  assemble1099Cs,
  assemble1099Ltcs,
  dedupe1099CKey,
  dedupe1099LtcKey,
  type Native1099C,
  type Native1099Ltc,
} from "../special-forms-assembly.js";
import type { NativeSpecialForms, W2OwnerHints } from "../types.js";
import { hasPrintedValues, safePayer, type UncertainOwnerNotice } from "./native-record-map.js";
import { dedupeScheduleK1s, mapNativeScheduleK1s, type NativeScheduleK1, scheduleK1Details } from "./native-schedule-k1.js";

export type { Native1099C, Native1099Ltc, NativeSpecialForms };

type Row1099Ltc = NonNullable<NormalizedPage["form1099Ltcs"]>[number];
type Row1099C = NonNullable<NormalizedPage["form1099Cs"]>[number];

interface SpecialFormsAssembly {
  acceleratedDeathBenefits?: AcceleratedDeathBenefitsInput;
  form1099Ltcs?: Native1099Ltc[];
  form982?: Form982Input;
  form1099Cs?: Native1099C[];
  scheduleK1s?: ScheduleK1Detail[];
  scheduleK1Origins?: NativeScheduleK1[];
  warnings: Array<{ filename: string; message: string }>;
  duplicatesDropped: number;
}

const nonNegative = (cents: number | undefined | null): number => Math.max(0, cents ?? 0);

function map1099Ltc(row: Row1099Ltc, location?: { documentIndex: number; pageIndex: number }): Native1099Ltc {
  return {
    payer: safePayer(row.payerOrEmployerName, "Unknown payer"),
    recipientName: row.recipientName ?? undefined,
    accountLast4: row.accountLast4 ?? undefined,
    ...(row.corrected === true ? { corrected: true } : {}),
    ...(location ? { documentIndex: location.documentIndex, pageIndex: location.pageIndex } : {}),
    box1GrossLtcBenefitsCents: nonNegative(row.box1GrossLtcBenefitsCents),
    box2AcceleratedDeathBenefitsCents: nonNegative(row.box2AcceleratedDeathBenefitsCents),
    box3PerDiem: row.box3PerDiem === true,
    box3ReimbursedAmount: row.box3ReimbursedAmount === true,
    box4QualifiedContract: row.box4QualifiedContract === true,
    box5ChronicallyIll: row.box5ChronicallyIll === true,
    box5TerminallyIll: row.box5TerminallyIll === true,
    dateCertified: row.dateCertified ?? undefined,
  };
}

function map1099C(row: Row1099C, location?: { documentIndex: number; pageIndex: number }): Native1099C {
  return {
    creditor: safePayer(row.payerOrEmployerName, "Unknown creditor"),
    recipientName: row.recipientName ?? undefined,
    accountLast4: row.accountLast4 ?? undefined,
    ...(row.corrected === true ? { corrected: true } : {}),
    ...(location ? { documentIndex: location.documentIndex, pageIndex: location.pageIndex } : {}),
    box1DateOfIdentifiableEvent: row.box1DateOfIdentifiableEvent ?? undefined,
    box2AmountOfDebtDischargedCents: nonNegative(row.box2AmountOfDebtDischargedCents),
    box3InterestIncludedCents: nonNegative(row.box3InterestIncludedCents),
    box4DebtDescription: row.box4DebtDescription ?? undefined,
    box5PersonallyLiable: row.box5PersonallyLiable === true,
    box6IdentifiableEventCode: row.box6IdentifiableEventCode ?? undefined,
    box7FairMarketValueOfPropertyCents: nonNegative(row.box7FairMarketValueOfPropertyCents),
  };
}

export function mapNativeSpecialForms(
  page: NormalizedPage,
  location?: { documentIndex: number; pageIndex: number },
  hints?: W2OwnerHints,
  filingStatus: FilingStatus = "mfj",
  uncertainOwners?: UncertainOwnerNotice[],
): NativeSpecialForms {
  const printed = <T extends object>(rows: readonly T[] | undefined): T[] =>
    (rows ?? []).filter((row) => !("voided" in row && row.voided === true) && hasPrintedValues(row));
  return {
    form1099Ltcs: printed(page.form1099Ltcs).map((row) => map1099Ltc(row, location)),
    form1099Cs: printed(page.form1099Cs).map((row) => map1099C(row, location)),
    scheduleK1s: mapNativeScheduleK1s(page, location, hints, filingStatus, uncertainOwners),
  };
}

export function hasSpecialForms(records: NativeSpecialForms): boolean {
  return records.form1099Ltcs.length > 0 || records.form1099Cs.length > 0 || (records.scheduleK1s?.length ?? 0) > 0;
}

function uniqueBy<T>(records: readonly T[], keyOf: (record: T) => string): T[] {
  const seen = new Set<string>();
  return records.filter((record) => {
    const key = keyOf(record);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function dedupeSpecialForms(
  collected: readonly NativeSpecialForms[],
): NativeSpecialForms & { duplicatesDropped: number; k1DuplicatesDropped: number; warnings: Array<{ filename: string; message: string }> } {
  const allLtcs = collected.flatMap((c) => c.form1099Ltcs);
  const allCs = collected.flatMap((c) => c.form1099Cs);
  const form1099Ltcs = uniqueBy(allLtcs, dedupe1099LtcKey);
  const form1099Cs = uniqueBy(allCs, dedupe1099CKey);
  const allK1s = collected.flatMap((c) => c.scheduleK1s ?? []);
  const scheduleK1s = dedupeScheduleK1s(allK1s);
  const ltcDuplicatesDropped = allLtcs.length - form1099Ltcs.length;
  const cDuplicatesDropped = allCs.length - form1099Cs.length;
  const k1DuplicatesDropped = allK1s.length - scheduleK1s.length;
  const dropped = ltcDuplicatesDropped + cDuplicatesDropped + k1DuplicatesDropped;
  const warnings: Array<{ filename: string; message: string }> = [];
  if (ltcDuplicatesDropped > 0) {
    warnings.push({
      filename: "Form 1099-LTC",
      message: `Dropped ${ltcDuplicatesDropped} duplicate Form 1099-LTC record(s) with matching payer, recipient, account, and amounts. Verify totals if multiple distinct Form 1099-LTCs share identical values.`,
    });
  }
  if (cDuplicatesDropped > 0) {
    warnings.push({
      filename: "Form 1099-C",
      message: `Dropped ${cDuplicatesDropped} duplicate Form 1099-C record(s) with matching creditor, recipient, account, and amounts. Verify totals if multiple distinct Form 1099-Cs share identical values.`,
    });
  }
  if (k1DuplicatesDropped > 0) {
    warnings.push({
      filename: "Schedule K-1",
      message: `Dropped ${k1DuplicatesDropped} duplicate Schedule K-1 record(s) with matching entity, recipient, account, and amounts. Verify totals if multiple distinct K-1s share identical values.`,
    });
  }
  return { form1099Ltcs, form1099Cs, scheduleK1s, duplicatesDropped: dropped, k1DuplicatesDropped, warnings };
}

export function assembleSpecialForms(collected: readonly NativeSpecialForms[]): SpecialFormsAssembly {
  const { form1099Ltcs, form1099Cs, scheduleK1s, duplicatesDropped, warnings: dedupeWarnings } = dedupeSpecialForms(collected);
  const warnings: SpecialFormsAssembly["warnings"] = [...dedupeWarnings];
  const result: SpecialFormsAssembly = { warnings, duplicatesDropped };
  if (scheduleK1s && scheduleK1s.length > 0) {
    const k1Import = scheduleK1Details(scheduleK1s);
    warnings.push(...k1Import.warnings);
    if (k1Import.scheduleK1s.length > 0) {
      result.scheduleK1s = k1Import.scheduleK1s;
      result.scheduleK1Origins = k1Import.scheduleK1Origins;
    }
  }
  if (form1099Ltcs.length > 0) {
    const assembled = assemble1099Ltcs(form1099Ltcs);
    if (assembled.acceleratedDeathBenefits) result.acceleratedDeathBenefits = assembled.acceleratedDeathBenefits;
    result.form1099Ltcs = form1099Ltcs;
    warnings.push(...assembled.warnings);
  }
  if (form1099Cs.length > 0) {
    const assembled = assemble1099Cs(form1099Cs);
    if (assembled.form982) result.form982 = assembled.form982;
    result.form1099Cs = form1099Cs;
    warnings.push(...assembled.warnings);
  }
  return result;
}
