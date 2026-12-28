import type { NormalizedPage } from "../../ai/index.js";
import type { FilingStatus } from "../../tax/core/schemas.js";
import { type ScheduleK1Detail, ScheduleK1DetailSchema } from "../../tax/core/schemas-k1.js";
import { dedupeKeyWithDocFallback } from "../special-forms-assembly.js";
import type { NativeScheduleK1, W2OwnerHints } from "../types.js";
import {
  hasPrintedValues,
  resolveIndividualOwner,
  safePayer,
  type UncertainOwnerNotice,
  uncertainOwnerWarningMessage,
} from "./native-record-map.js";

export type { NativeScheduleK1 };

type RowK1 = NonNullable<NormalizedPage["scheduleK1s"]>[number];

type NativeK1Amounts = NativeScheduleK1["amounts"];

interface ScheduleK1Import {
  scheduleK1s: ScheduleK1Detail[];
  scheduleK1Origins: NativeScheduleK1[];
  warnings: Array<{ filename: string; message: string }>;
}

const FILENAME = "Schedule K-1";
const norm = (value: string | undefined | null): string => (value ?? "").trim().toUpperCase().replace(/\s+/g, " ");
const optTrim = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

function amountsOf(row: RowK1): NativeK1Amounts {
  return {
    ordinaryBusinessCents: row.k1OrdinaryBusinessCents ?? 0,
    netRentalRealEstateCents: row.k1NetRentalRealEstateCents ?? 0,
    otherNetRentalCents: row.k1OtherNetRentalCents ?? 0,
    guaranteedPaymentsCents: row.k1GuaranteedPaymentsCents ?? 0,
    interestCents: row.k1InterestCents ?? 0,
    ordinaryDividendsCents: row.k1OrdinaryDividendsCents ?? 0,
    qualifiedDividendsCents: row.k1QualifiedDividendsCents ?? 0,
    royaltiesCents: row.k1RoyaltiesCents ?? 0,
    netShortTermCapitalGainCents: row.k1NetShortTermCapitalGainCents ?? 0,
    netLongTermCapitalGainCents: row.k1NetLongTermCapitalGainCents ?? 0,
    netSection1231GainCents: row.k1NetSection1231GainCents ?? 0,
    otherIncomeLossCents: row.k1OtherIncomeLossCents ?? 0,
    section179Cents: row.k1Section179Cents ?? 0,
    otherDeductionsCents: row.k1OtherDeductionsCents ?? 0,
    selfEmploymentEarningsCents: row.k1SelfEmploymentEarningsCents ?? 0,
    foreignTaxesPaidCents: row.k1ForeignTaxesPaidCents ?? 0,
    amtAdjustmentCents: row.k1AmtAdjustmentCents ?? 0,
    taxExemptIncomeCents: row.k1TaxExemptIncomeCents ?? 0,
    nondeductibleExpensesCents: row.k1NondeductibleExpensesCents ?? 0,
    distributionsCents: row.k1DistributionsCents ?? 0,
    qbiIncomeCents: row.k1QbiIncomeCents ?? 0,
    qbiW2WagesCents: row.k1QbiW2WagesCents ?? 0,
    qbiUbiaCents: row.k1QbiUbiaCents ?? 0,
  };
}

function mapRow(
  row: RowK1,
  location?: { documentIndex: number; pageIndex: number },
  hints?: W2OwnerHints,
  filingStatus: FilingStatus = "mfj",
): NativeScheduleK1 {
  const resolved = resolveIndividualOwner(row, hints, filingStatus);
  return {
    owner: resolved.uncertain ? undefined : resolved.owner,
    ...(resolved.uncertain ? { ownerUncertain: true } : {}),
    entityName: safePayer(row.payerOrEmployerName ?? undefined, "Unknown entity"),
    form: row.k1Form ?? undefined,
    ...(row.ein ? { ein: row.ein } : {}),
    recipientName: row.recipientName ?? undefined,
    accountLast4: row.accountLast4 ?? undefined,
    ...(row.corrected === true ? { corrected: true } : {}),
    ...(location ? { documentIndex: location.documentIndex, pageIndex: location.pageIndex } : {}),
    finalK1: row.k1FinalK1 === true,
    amounts: amountsOf(row),
  };
}

export function mapNativeScheduleK1s(
  page: NormalizedPage,
  location?: { documentIndex: number; pageIndex: number },
  hints?: W2OwnerHints,
  filingStatus: FilingStatus = "mfj",
  uncertainOwners?: UncertainOwnerNotice[],
): NativeScheduleK1[] {
  return (page.scheduleK1s ?? [])
    .filter((row) => row.voided !== true && hasPrintedValues(row))
    .map((row, index) => {
      const mapped = mapRow(row, location, hints, filingStatus);
      if (mapped.ownerUncertain) {
        uncertainOwners?.push({
          formLabel: "Schedule K-1",
          path: `scheduleK1s[${index}]`,
          message: uncertainOwnerWarningMessage("Schedule K-1"),
        });
      }
      return mapped;
    });
}

const scheduleK1Key = (record: NativeScheduleK1): string =>
  JSON.stringify([
    norm(record.entityName),
    record.ein ?? null,
    norm(record.recipientName),
    record.accountLast4 ?? null,
    record.corrected === true,
    record.form ?? null,
    record.finalK1,
    Object.entries(record.amounts).sort(([a], [b]) => a.localeCompare(b)),
  ]);

function ownerDistinctCopies(copies: readonly NativeScheduleK1[]): NativeScheduleK1[] {
  const spouse = copies.find((copy) => copy.owner === "spouse");
  const primary = copies.find((copy) => copy.owner === "primary");
  if (spouse && primary && !norm(spouse.recipientName)) return [primary, spouse];
  const preferred = spouse ?? primary;
  return preferred ? [preferred] : copies.slice(0, 1);
}

export function dedupeScheduleK1s(records: readonly NativeScheduleK1[]): NativeScheduleK1[] {
  const groups = new Map<string, NativeScheduleK1[]>();
  for (const record of records) {
    const key = dedupeKeyWithDocFallback(record, scheduleK1Key);
    const group = groups.get(key);
    if (group) group.push(record);
    else groups.set(key, [record]);
  }
  return [...groups.values()].flatMap(ownerDistinctCopies);
}

export function scheduleK1Details(records: readonly NativeScheduleK1[]): ScheduleK1Import {
  const warnings: ScheduleK1Import["warnings"] = [];
  const scheduleK1s: ScheduleK1Detail[] = [];
  const scheduleK1Origins: NativeScheduleK1[] = [];
  for (const record of records) {
    const recipientName = optTrim(record.recipientName);
    const accountLast4 = optTrim(record.accountLast4);
    const parsed = ScheduleK1DetailSchema.safeParse({
      id: `native-k1-${scheduleK1s.length + 1}`,
      owner: record.owner ?? "primary",
      entityName: record.entityName,
      ...(record.ein ? { ein: record.ein } : {}),
      form: record.form,
      ...(recipientName ? { recipientName } : {}),
      ...(accountLast4 ? { accountLast4 } : {}),
      ...(record.corrected === true ? { corrected: true } : {}),
      ...(record.finalK1 ? { finalK1: true } : {}),
      ...record.amounts,
    });
    if (parsed.success) {
      scheduleK1s.push(parsed.data);
      scheduleK1Origins.push(record);
    } else
      warnings.push({
        filename: FILENAME,
        message:
          "A Schedule K-1 was not imported because its form type was not printed or its amounts are inconsistent (for example qualified dividends above ordinary dividends). Enter it manually.",
      });
  }
  if (records.some((record) => record.finalK1))
    warnings.push({
      filename: FILENAME,
      message:
        "A Schedule K-1 is marked Final K-1. Confirm whether the entire interest was disposed of so suspended passive losses are released.",
    });
  if (scheduleK1s.length > 0)
    warnings.push({
      filename: FILENAME,
      message: `Imported ${scheduleK1s.length} Schedule K-1 record(s) into scheduleK1s. Confirm material participation, prior-year suspended passive losses, and basis and at-risk records before filing; codes outside the transcribed boxes were not imported.`,
    });
  return { scheduleK1s, scheduleK1Origins, warnings };
}
