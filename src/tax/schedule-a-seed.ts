import { lotStateWithheldCents } from "./core/capital-lot-withholding.js";
import { w2LocalWithholdingAmounts } from "./core/index.js";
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

type WithholdingInput = Partial<Pick<TaxReturnInputDraft, keyof ScheduleAStateWithholdingSources | "filingStatus" | "scheduleCOwner">>;

export function scheduleAWithholdingSources(input: WithholdingInput): ScheduleAStateWithholdingSources {
  return {
    w2s: input.w2s ?? [],
    form1099Rs: input.form1099Rs ?? [],
    form1099Necs: input.form1099Necs ?? [],
    form1099Miscs: input.form1099Miscs ?? [],
    form1099Ints: input.form1099Ints ?? [],
    form1099Divs: input.form1099Divs ?? [],
    form1099Gs: input.form1099Gs ?? [],
    form1099Ks: input.form1099Ks ?? [],
    formW2Gs: input.formW2Gs ?? [],
    capitalLots: input.capitalLots ?? [],
  };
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
      ...w2LocalWithholdingAmounts(w2),
    );
  }
  for (const row of sources.form1099Rs)
    if (included(row.owner)) amounts.push(...(row.additionalStates ?? []).map((r) => r.withheldCents), row.stateWithheldCents ?? 0);
  for (const row of sources.form1099Necs)
    if (included(row.owner)) amounts.push(...(row.additionalStates ?? []).map((r) => r.withheldCents), row.stateWithheldCents ?? 0);
  for (const row of sources.form1099Miscs)
    if (included(miscOwner(row, { scheduleCOwner })))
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
