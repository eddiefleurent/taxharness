import { lotStateWithheldCents } from "./core/capital-lot-withholding.js";
import { sumSafeCents } from "./core/money.js";
import { miscOwner } from "./core/params.js";
import type { FilingStatus, TaxReturnInputDraft } from "./core/schemas.js";
import { includesSpouseWagesFromStatusContext } from "./core/w2-box12-evidence.js";

export interface ScheduleAStateWithholdingSources {
  w2s: readonly NonNullable<TaxReturnInputDraft["w2s"]>[number][];
  form1099Rs: readonly NonNullable<TaxReturnInputDraft["form1099Rs"]>[number][];
  form1099Necs: readonly NonNullable<TaxReturnInputDraft["form1099Necs"]>[number][];
  form1099Miscs: readonly NonNullable<TaxReturnInputDraft["form1099Miscs"]>[number][];
  form1099Ints: readonly NonNullable<TaxReturnInputDraft["form1099Ints"]>[number][];
  form1099Divs: readonly NonNullable<TaxReturnInputDraft["form1099Divs"]>[number][];
  form1099Gs: readonly NonNullable<TaxReturnInputDraft["form1099Gs"]>[number][];
  form1099Ks: readonly NonNullable<TaxReturnInputDraft["form1099Ks"]>[number][];
  formW2Gs: readonly NonNullable<TaxReturnInputDraft["formW2Gs"]>[number][];
  capitalLots: readonly NonNullable<TaxReturnInputDraft["capitalLots"]>[number][];
}

const NYC_LOCALITY = /^(?:nyc|new york(?: city)?)$/;
const YONKERS_LOCALITY = /^(?:yonkers|yon)$/;

function localWithholdingAmounts(w2: ScheduleAStateWithholdingSources["w2s"][number]): number[] {
  const nyc = w2.box19NycWithheldCents ?? 0;
  const yonkers = w2.box19YonkersWithheldCents ?? 0;
  if (!w2.localWithholdingRows?.length) return [w2.box19LocalWithheldCents ?? 0, nyc, yonkers];
  const otherRows = w2.localWithholdingRows.filter((row) => {
    if (row.state.trim().toUpperCase() !== "NY") return true;
    const locality = row.locality
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, " ");
    return !(nyc > 0 && NYC_LOCALITY.test(locality)) && !(yonkers > 0 && YONKERS_LOCALITY.test(locality));
  });
  return [...otherRows.map((row) => row.withheldCents), nyc, yonkers];
}

export function stateWithholdingCentsForScheduleA(
  sources: ScheduleAStateWithholdingSources,
  filingStatus: FilingStatus,
  scheduleCOwner: "primary" | "spouse" = "primary",
): number {
  const included = (owner?: string) => includesSpouseWagesFromStatusContext(filingStatus) || owner !== "spouse";
  const amounts: number[] = [];
  for (const w2 of sources.w2s) {
    if (!included(w2.owner)) continue;
    amounts.push(
      w2.unallocatedLocalWithheldCents ?? 0,
      ...(w2.additionalStates ?? []).map((r) => r.withheldCents),
      w2.box17StateWithheldCents ?? 0,
      ...localWithholdingAmounts(w2),
    );
  }
  for (const row of sources.form1099Rs)
    if (included(row.owner)) amounts.push(...(row.additionalStates ?? []).map((r) => r.withheldCents), row.stateWithheldCents ?? 0);
  for (const row of sources.form1099Necs)
    if (included(row.owner)) amounts.push(...(row.additionalStates ?? []).map((r) => r.withheldCents), row.stateWithheldCents ?? 0);
  for (const row of sources.form1099Miscs)
    if (included(miscOwner({ owner: row.owner, subjectToSeTax: row.subjectToSeTax ?? false }, { scheduleCOwner })))
      amounts.push(...(row.additionalStates ?? []).map((r) => r.withheldCents), row.stateWithheldCents ?? 0);
  for (const row of sources.form1099Ints)
    if (included(row.owner)) amounts.push(...(row.additionalStates ?? []).map((r) => r.withheldCents), row.box17StateWithholdingCents ?? 0);
  for (const row of sources.form1099Divs)
    if (included(row.owner)) amounts.push(...(row.additionalStates ?? []).map((r) => r.withheldCents), row.box16StateWithholdingCents ?? 0);
  for (const row of sources.form1099Gs)
    if (included(row.owner)) amounts.push(...(row.additionalStates ?? []).map((r) => r.withheldCents), row.box11StateWithholdingCents ?? 0);
  for (const row of sources.form1099Ks)
    if (included(row.owner)) amounts.push(...(row.additionalStates ?? []).map((r) => r.withheldCents), row.box8StateWithholdingCents ?? 0);
  for (const row of sources.formW2Gs)
    if (included(row.owner)) amounts.push(...(row.additionalStates ?? []).map((r) => r.withheldCents), row.box15StateWithholdingCents ?? 0);
  amounts.push(lotStateWithheldCents(sources.capitalLots.filter((lot) => included(lot.owner))));
  return sumSafeCents(amounts);
}
