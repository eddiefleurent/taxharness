import type { NormalizedPage } from "../../ai/index.js";
import { toEngineW2 } from "../../ai/index.js";
import { isGenericSection125Box14Code, isNyTaxableBox14Code } from "../../tax/core/box14-ny.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { W2 } from "../../tax/core/schemas.js";
import { ownerForRecipient } from "../owner.js";
import type { W2OwnerHints } from "../types.js";
import { mapNativeRecords, nativeIdentities } from "./native-record-map.js";

type W2Row = NonNullable<NormalizedPage["w2s"]>[number];

function normalizeLocality(name: string | undefined): string {
  return (name ?? "").trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

const nycNames = ["new york city", "nyc", "new york"];
const yonkersNames = ["yonkers", "yon"];
const nyLocalNames = [...nycNames, ...yonkersNames];

export function otherLocal(row: W2Row): number {
  return sumSafeCents(
    (row.locals ?? [])
      .filter((l) => !nyLocalNames.includes(normalizeLocality(l.box20LocalityName)))
      .map((l) => l.box19LocalWithheldCents ?? 0),
  );
}

function isGenericSection125Code(code: string): boolean {
  return isGenericSection125Box14Code(code);
}

export function pageHasGenericSection125Box14(page: NormalizedPage): boolean {
  return (page.w2s ?? []).some(
    (row) =>
      !row.voided &&
      (row.box14Items ?? []).some((item) => item.code != null && item.amountCents != null && isGenericSection125Code(item.code)),
  );
}

function localWithheldCents(row: W2Row, localities: readonly string[]): number | undefined {
  const amounts = (row.locals ?? [])
    .filter((local) => localities.includes(normalizeLocality(local.box20LocalityName)) && local.box19LocalWithheldCents != null)
    .map((local) => local.box19LocalWithheldCents ?? 0);
  return amounts.length > 0 ? sumSafeCents(amounts) : undefined;
}

export function mapNativeW2s(
  page: NormalizedPage,
  id: string,
  hints: W2OwnerHints | undefined,
  filingStatus: string,
  failures?: string[],
): W2[] {
  const fallbackIds = new Set<string>();
  const records = mapNativeRecords(
    page.w2s,
    `${id}-w2`,
    (row, recordId, employer) => {
      const ownership = ownerForRecipient(row.employeeName, hints, row.ownerHint);
      if (filingStatus !== "mfj" && ownership.uncertain && row.ownerHint !== "primary" && row.ownerHint !== "spouse") {
        fallbackIds.add(recordId);
      }
      const [state, ...rest] = row.states ?? [];
      const box12 = (row.box12 ?? []).flatMap(({ code, amountCents }) => (amountCents == null ? [] : [{ code, amountCents }]));
      const box14Items = (row.box14Items ?? []).flatMap(({ code, amountCents }) =>
        amountCents == null || !code ? [] : [{ code, amountCents }],
      );
      const pretaxAmounts = box14Items.filter((item) => isNyTaxableBox14Code(item.code)).map((item) => item.amountCents);
      const nyc = localWithheldCents(row, nycNames);
      const yonkers = localWithheldCents(row, yonkersNames);
      const other = otherLocal(row);
      const otherLocals = (row.locals ?? []).filter((local) => !nyLocalNames.includes(normalizeLocality(local.box20LocalityName)));
      const localWithholdingRows = otherLocals.flatMap((local) => {
        const locality = normalizeLocality(local.box20LocalityName);
        if (!local.box19LocalWithheldCents) return [];
        return [
          {
            state: state?.box15State ?? "",
            locality,
            withheldCents: local.box19LocalWithheldCents,
            wagesCents: local.box18LocalWagesCents,
          },
        ];
      });
      const primaryLocal =
        other > 0
          ? otherLocals.length === 1
            ? otherLocals[0]
            : undefined
          : (row.locals ?? []).find((local) => local.box20LocalityName || local.box18LocalWagesCents != null);
      return {
        ...toEngineW2({
          id: recordId,
          employer,
          owner: ownership.owner,
          box1WagesCents: row.box1WagesCents ?? null,
          box2FedWithheldCents: row.box2FedWithheldCents ?? null,
          box3SsWagesCents: row.box3SsWagesCents ?? null,
          box4SsWithheldCents: row.box4SsWithheldCents ?? null,
          box5MedicareWagesCents: row.box5MedicareWagesCents ?? null,
          box6MedicareWithheldCents: row.box6MedicareWithheldCents ?? null,
          box10DependentCareBenefitsCents: row.box10DependentCareCents ?? null,
          state: state?.box15State ?? "",
          box16StateWagesCents: state?.box16StateWagesCents ?? null,
          box17StateWithheldCents: state?.box17StateWithheldCents ?? null,
          box18LocalWagesCents: primaryLocal?.box18LocalWagesCents ?? null,
          box19NycWithheldCents: nyc ?? null,
          box19YonkersWithheldCents: yonkers ?? null,
          box20LocalityName: primaryLocal?.box20LocalityName?.trim() || undefined,
          box14NyPretaxCents: pretaxAmounts.length > 0 ? sumSafeCents(pretaxAmounts) : box14Items.length > 0 ? 0 : null,
          box14Items,
          box12,
          box13: row.box13,
        }),
        ...(rest.length
          ? {
              additionalStates: rest.map((r) => ({
                state: r.box15State ?? "",
                incomeCents: r.box16StateWagesCents,
                withheldCents: r.box17StateWithheldCents ?? 0,
              })),
            }
          : {}),
        ...(other && !rest.length ? { localWithholdingRows } : {}),
        ...(other ? { [rest.length ? "unallocatedLocalWithheldCents" : "box19LocalWithheldCents"]: other } : {}),
        box7SocialSecurityTipsCents: row.box7SocialSecurityTipsCents ?? 0,
        ownerUncertain: fallbackIds.has(recordId) ? undefined : filingStatus === "mfj" && ownership.uncertain,
        ...(fallbackIds.has(recordId) ? { ownerFallback: true as const } : {}),
      };
    },
    failures,
  );
  for (const record of records) {
    if (!fallbackIds.has(record.id)) continue;
    const identity = nativeIdentities.get(record);
    if (identity) nativeIdentities.set(record, { ...identity, ownerFallback: true });
  }
  return records;
}
