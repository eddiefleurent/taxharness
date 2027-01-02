import { type Form1099Div, Form1099DivSchema, type Form1099Int, Form1099IntSchema } from "../tax/core/schemas.js";
import {
  type ConsolidatedDivColumns,
  type ConsolidatedIdentityColumns,
  type ConsolidatedIntColumns,
  cellAt,
  moneyOrZero,
  normalizeState,
  outflowOrZero,
  resolvePayerAt,
} from "./broker-csv-consolidated-cells.js";
import { type ConsolidatedWarningTracker, cappedGainWarning } from "./broker-csv-consolidated-warnings.js";
import { parseAccountIdCell } from "./broker-dialect-values.js";
import { type IncomeIdentities, incomeIdentity } from "./income-identity.js";

function attachTabularIdentity(
  record: Form1099Int | Form1099Div,
  row: readonly string[],
  cols: ConsolidatedIdentityColumns,
  incomeIdentities: IncomeIdentities | undefined,
): void {
  const account = parseAccountIdCell(cellAt(row, cols.account)) ?? "";
  const year = cellAt(row, cols.taxYear).trim();
  if (year && !/^\d{4}$/.test(year)) return;
  const identity = incomeIdentity(account, resolvePayerAt(row, cols, ""), year ? Number(year) : undefined);
  if (identity) incomeIdentities?.set(record, identity);
}

export function parseTabularDivRow(
  row: readonly string[],
  rowIndex: number,
  cols: ConsolidatedDivColumns,
  broker: string,
  label: string,
  activeHeaders: readonly string[],
  activeRawHeaders: readonly string[],
  form1099Divs: Form1099Div[],
  warningTracker: ConsolidatedWarningTracker,
  incomeIdentities: IncomeIdentities | undefined,
  startCol = 1,
): boolean {
  try {
    const box1a = moneyOrZero(cellAt(row, cols.box1a));
    const box1b = moneyOrZero(cellAt(row, cols.box1b));
    const box2a = moneyOrZero(cellAt(row, cols.box2a));
    const box2b = moneyOrZero(cellAt(row, cols.box2b));
    const box2d = moneyOrZero(cellAt(row, cols.box2d));
    const box3 = moneyOrZero(cellAt(row, cols.box3));
    const box4 = outflowOrZero(cellAt(row, cols.box4));
    const sec199a = moneyOrZero(cellAt(row, cols.sec199a));
    const box7 = outflowOrZero(cellAt(row, cols.box7));
    const exempt = moneyOrZero(cellAt(row, cols.exempt));
    const box13 = moneyOrZero(cellAt(row, cols.box13));
    const state = normalizeState(cellAt(row, cols.state));
    const box16 = outflowOrZero(cellAt(row, cols.box16));
    const hasMappedAmount = Boolean(
      box1a || box1b || box2a || box2b || box2d || box3 || box4 || sec199a || box7 || exempt || box13 || box16,
    );
    if (hasMappedAmount) {
      const record = Form1099DivSchema.parse({
        id: `csv-div-${rowIndex + 1}`,
        payer: resolvePayerAt(row, cols, broker),
        box1aOrdinaryDividendsCents: box1a,
        box1bQualifiedDividendsCents: box1b,
        box2aCapitalGainDistCents: box2a,
        ...(box2b ? { box2bUnrecap1250GainCents: box2b } : {}),
        ...(box2d ? { box2dCollectiblesGainCents: box2d } : {}),
        ...(box3 ? { box3NondividendDistributionsCents: box3 } : {}),
        box4FedWithheldCents: box4,
        section199aDividendsCents: sec199a,
        box7ForeignTaxPaidCents: box7,
        exemptInterestDividendsCents: exempt,
        box13SpecifiedPrivateActivityBondInterestCents: box13,
        ...(box16 ? { box16StateWithholdingCents: box16 } : {}),
        ...(state ? { state } : {}),
      });
      form1099Divs.push(record);
      attachTabularIdentity(record, row, cols, incomeIdentities);
      const capped = cappedGainWarning(label, box2a, box2b, box2d);
      if (capped) warningTracker.push(capped);
    }
    warningTracker.warnUnmappedColumns(row, activeHeaders, activeRawHeaders, cols.mappedIndices, "DIV", label, hasMappedAmount, startCol);
    return hasMappedAmount;
  } catch (err) {
    throw new Error(`${label}: ${err instanceof Error ? err.message : "invalid 1099-DIV row"}`, { cause: err });
  }
}

export function parseTabularIntRow(
  row: readonly string[],
  rowIndex: number,
  cols: ConsolidatedIntColumns,
  broker: string,
  label: string,
  activeHeaders: readonly string[],
  activeRawHeaders: readonly string[],
  form1099Ints: Form1099Int[],
  warningTracker: ConsolidatedWarningTracker,
  incomeIdentities: IncomeIdentities | undefined,
  startCol = 1,
): boolean {
  try {
    const box1 = moneyOrZero(cellAt(row, cols.box1));
    const box2 = outflowOrZero(cellAt(row, cols.box2));
    const box3 = moneyOrZero(cellAt(row, cols.box3));
    const box4 = outflowOrZero(cellAt(row, cols.box4));
    const box6 = outflowOrZero(cellAt(row, cols.box6));
    const box8 = moneyOrZero(cellAt(row, cols.box8));
    const box9 = moneyOrZero(cellAt(row, cols.box9));
    const state = normalizeState(cellAt(row, cols.state));
    const box17 = outflowOrZero(cellAt(row, cols.box17));
    const hasMappedAmount = Boolean(box1 || box2 || box3 || box4 || box6 || box8 || box9 || box17);
    if (hasMappedAmount) {
      const record = Form1099IntSchema.parse({
        id: `csv-int-${rowIndex + 1}`,
        payer: resolvePayerAt(row, cols, broker),
        box1InterestCents: box1,
        ...(box2 ? { box2EarlyWithdrawalPenaltyCents: box2 } : {}),
        box3UsTreasuryInterestCents: box3,
        box4FedWithheldCents: box4,
        ...(box6 ? { box6ForeignTaxPaidCents: box6 } : {}),
        box8TaxExemptInterestCents: box8,
        ...(box9 ? { box9PrivateActivityBondInterestCents: box9 } : {}),
        ...(box17 ? { box17StateWithholdingCents: box17 } : {}),
        ...(state ? { state } : {}),
      });
      form1099Ints.push(record);
      attachTabularIdentity(record, row, cols, incomeIdentities);
    }
    warningTracker.warnUnmappedColumns(row, activeHeaders, activeRawHeaders, cols.mappedIndices, "INT", label, hasMappedAmount, startCol);
    return hasMappedAmount;
  } catch (err) {
    throw new Error(`${label}: ${err instanceof Error ? err.message : "invalid 1099-INT row"}`, { cause: err });
  }
}
