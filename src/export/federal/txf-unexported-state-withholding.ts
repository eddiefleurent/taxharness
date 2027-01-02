import { hasLotStateWithholding, lotStateWithheldCents } from "../../tax/core/capital-lot-withholding.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import { miscOwner } from "../../tax/core/params.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";

export type TxfUnexportedStateWithholdingItemKey =
  | "form-1099-nec-state-withholding"
  | "form-1099-int-state-withholding"
  | "form-1099-div-state-withholding"
  | "form-1099-g-state-withholding"
  | "form-1099-b-state-withholding"
  | "w2-additional-state-withholding"
  | "form-1099-r-additional-state-withholding"
  | "form-1099-misc-additional-state-withholding";

interface TxfStateWithholdingDescriptor {
  key: TxfUnexportedStateWithholdingItemKey;
  title: string;
  notice: string;
  stepBody: string;
  amountCents: number;
  fedWithheldCents: number;
  stateWithheldCents: number;
  adjustmentDeductionCents: number;
}

interface StateWithholdingCategorySummary {
  count: number;
  stateWithheldCents: number;
}

interface TxfUnexportedStateWithholdingResult {
  items: TxfStateWithholdingDescriptor[];
  form1099NecStateWithholding: StateWithholdingCategorySummary;
  form1099IntStateWithholding: StateWithholdingCategorySummary;
  form1099DivStateWithholding: StateWithholdingCategorySummary;
  form1099GStateWithholding: StateWithholdingCategorySummary;
  form1099BStateWithholding: StateWithholdingCategorySummary;
  w2AdditionalStateWithholding: StateWithholdingCategorySummary;
  form1099RAdditionalStateWithholding: StateWithholdingCategorySummary;
  form1099MiscAdditionalStateWithholding: StateWithholdingCategorySummary;
  totalStateWithheldCents: number;
}

interface AdditionalStateRow {
  withheldCents: number;
}

function additionalStateCents(rows: readonly AdditionalStateRow[] | undefined): number {
  return sumSafeCents((rows ?? []).map((row) => row.withheldCents));
}

function makeStateWithholdingDescriptor(
  key: TxfUnexportedStateWithholdingItemKey,
  title: string,
  notice: string,
  stepBody: string,
  stateWithheldCents: number,
): TxfStateWithholdingDescriptor {
  return {
    key,
    title,
    notice,
    stepBody,
    amountCents: stateWithheldCents,
    fedWithheldCents: 0,
    stateWithheldCents,
    adjustmentDeductionCents: 0,
  };
}

function summarizeFormStateWithholding<T extends { additionalStates?: readonly AdditionalStateRow[] }>(
  forms: readonly T[],
  primaryCents: (form: T) => number,
): StateWithholdingCategorySummary {
  let count = 0;
  const amounts: number[] = [];
  for (const form of forms) {
    const cents = sumSafeCents([primaryCents(form), additionalStateCents(form.additionalStates)]);
    if (cents > 0) {
      count += 1;
      amounts.push(cents);
    }
  }
  return { count, stateWithheldCents: sumSafeCents(amounts) };
}

function summarizeAdditionalStatesOnly<T extends { additionalStates?: readonly AdditionalStateRow[] }>(
  forms: readonly T[],
): StateWithholdingCategorySummary {
  let count = 0;
  const amounts: number[] = [];
  for (const form of forms) {
    const cents = additionalStateCents(form.additionalStates);
    if (cents > 0) {
      count += 1;
      amounts.push(cents);
    }
  }
  return { count, stateWithheldCents: sumSafeCents(amounts) };
}

export function collectUnexportedStateWithholding(input: TaxReturnInput, includesSpouse: boolean): TxfUnexportedStateWithholdingResult {
  const byOwner = <T extends { owner?: string }>(forms: readonly T[] | undefined): T[] =>
    includesSpouse ? [...(forms ?? [])] : (forms ?? []).filter((f) => f.owner !== "spouse");

  const items: TxfStateWithholdingDescriptor[] = [];

  const nec = summarizeFormStateWithholding(byOwner(input.form1099Necs), (f) => f.stateWithheldCents ?? 0);
  if (nec.stateWithheldCents > 0) {
    const usd = formatUsd(nec.stateWithheldCents);
    items.push(
      makeStateWithholdingDescriptor(
        "form-1099-nec-state-withholding",
        `1099-NEC state tax withholding (${usd})`,
        `1099-NEC Box 5 state tax withholding (${usd}) is not supported by TXF V042; enter 1099-NEC state withholding manually in desktop tax software.`,
        `Enter 1099-NEC state tax withholding (${usd}) manually on the 1099-NEC / state withholding screen.`,
        nec.stateWithheldCents,
      ),
    );
  }

  const f1099Int = summarizeFormStateWithholding(byOwner(input.form1099Ints), (f) => f.box17StateWithholdingCents ?? 0);
  if (f1099Int.stateWithheldCents > 0) {
    const usd = formatUsd(f1099Int.stateWithheldCents);
    items.push(
      makeStateWithholdingDescriptor(
        "form-1099-int-state-withholding",
        `1099-INT state tax withholding (${usd})`,
        `1099-INT Box 17 state tax withholding (${usd}) is not supported by TXF V042; enter 1099-INT state withholding manually in desktop tax software.`,
        `Enter 1099-INT state tax withholding (${usd}) manually on the 1099-INT / state withholding screen.`,
        f1099Int.stateWithheldCents,
      ),
    );
  }

  const f1099Div = summarizeFormStateWithholding(byOwner(input.form1099Divs), (f) => f.box16StateWithholdingCents ?? 0);
  if (f1099Div.stateWithheldCents > 0) {
    const usd = formatUsd(f1099Div.stateWithheldCents);
    items.push(
      makeStateWithholdingDescriptor(
        "form-1099-div-state-withholding",
        `1099-DIV state tax withholding (${usd})`,
        `1099-DIV Box 16 state tax withholding (${usd}) is not supported by TXF V042; enter 1099-DIV state withholding manually in desktop tax software.`,
        `Enter 1099-DIV state tax withholding (${usd}) manually on the 1099-DIV / state withholding screen.`,
        f1099Div.stateWithheldCents,
      ),
    );
  }

  const f1099G = summarizeFormStateWithholding(byOwner(input.form1099Gs), (f) => f.box11StateWithholdingCents);
  if (f1099G.stateWithheldCents > 0) {
    const usd = formatUsd(f1099G.stateWithheldCents);
    items.push(
      makeStateWithholdingDescriptor(
        "form-1099-g-state-withholding",
        `1099-G state tax withholding (${usd})`,
        `1099-G Box 11 state tax withholding (${usd}) is not supported by TXF V042; enter 1099-G state withholding manually in desktop tax software.`,
        `Enter 1099-G state tax withholding (${usd}) manually on the 1099-G / state withholding screen.`,
        f1099G.stateWithheldCents,
      ),
    );
  }

  const includedLots = byOwner(input.capitalLots);
  const f1099B: StateWithholdingCategorySummary = {
    count: includedLots.filter((lot) => hasLotStateWithholding(lot)).length,
    stateWithheldCents: lotStateWithheldCents(includedLots),
  };
  if (f1099B.stateWithheldCents > 0) {
    const usd = formatUsd(f1099B.stateWithheldCents);
    items.push(
      makeStateWithholdingDescriptor(
        "form-1099-b-state-withholding",
        `1099-B / 1099-DA Box 16 state tax withholding (${usd})`,
        `1099-B / 1099-DA Box 16 state tax withholding (${usd}) is not carried by TXF Form 8949 records; enter Box 16 state withholding manually in desktop tax software.`,
        `Enter 1099-B / 1099-DA Box 16 state tax withholding (${usd}) manually on the brokerage / state withholding screen.`,
        f1099B.stateWithheldCents,
      ),
    );
  }

  const w2Additional = summarizeAdditionalStatesOnly(byOwner(input.w2s));
  if (w2Additional.stateWithheldCents > 0) {
    const usd = formatUsd(w2Additional.stateWithheldCents);
    items.push(
      makeStateWithholdingDescriptor(
        "w2-additional-state-withholding",
        `W-2 additional state tax withholding (${usd})`,
        `W-2 additional state Box 17 withholding (${usd}) is not supported by TXF V042 (only primary W-2 Box 17 state withholding exports on N464/N511); enter additional state rows manually in desktop tax software.`,
        `Enter W-2 additional state tax withholding (${usd}) manually on the W-2 state withholding screen.`,
        w2Additional.stateWithheldCents,
      ),
    );
  }

  const f1099RAdditional = summarizeAdditionalStatesOnly(byOwner(input.form1099Rs));
  if (f1099RAdditional.stateWithheldCents > 0) {
    const usd = formatUsd(f1099RAdditional.stateWithheldCents);
    items.push(
      makeStateWithholdingDescriptor(
        "form-1099-r-additional-state-withholding",
        `1099-R additional state tax withholding (${usd})`,
        `1099-R additional state withholding (${usd}) is not supported by TXF V042 (only primary 1099-R state withholding exports on N530/N533/N626); enter additional state rows manually in desktop tax software.`,
        `Enter 1099-R additional state tax withholding (${usd}) manually on the 1099-R state withholding screen.`,
        f1099RAdditional.stateWithheldCents,
      ),
    );
  }

  const includedMiscs = includesSpouse ? input.form1099Miscs : input.form1099Miscs.filter((f) => miscOwner(f, input) !== "spouse");
  const f1099MiscAdditional = summarizeAdditionalStatesOnly(includedMiscs);
  if (f1099MiscAdditional.stateWithheldCents > 0) {
    const usd = formatUsd(f1099MiscAdditional.stateWithheldCents);
    items.push(
      makeStateWithholdingDescriptor(
        "form-1099-misc-additional-state-withholding",
        `1099-MISC additional state tax withholding (${usd})`,
        `1099-MISC additional state withholding (${usd}) is not supported by TXF V042 (only primary 1099-MISC state withholding exports on N563); enter additional state rows manually in desktop tax software.`,
        `Enter 1099-MISC additional state tax withholding (${usd}) manually on the 1099-MISC state withholding screen.`,
        f1099MiscAdditional.stateWithheldCents,
      ),
    );
  }

  const totalStateWithheldCents = sumSafeCents([
    nec.stateWithheldCents,
    f1099Int.stateWithheldCents,
    f1099Div.stateWithheldCents,
    f1099G.stateWithheldCents,
    f1099B.stateWithheldCents,
    w2Additional.stateWithheldCents,
    f1099RAdditional.stateWithheldCents,
    f1099MiscAdditional.stateWithheldCents,
  ]);

  return {
    items,
    form1099NecStateWithholding: nec,
    form1099IntStateWithholding: f1099Int,
    form1099DivStateWithholding: f1099Div,
    form1099GStateWithholding: f1099G,
    form1099BStateWithholding: f1099B,
    w2AdditionalStateWithholding: w2Additional,
    form1099RAdditionalStateWithholding: f1099RAdditional,
    form1099MiscAdditionalStateWithholding: f1099MiscAdditional,
    totalStateWithheldCents,
  };
}
