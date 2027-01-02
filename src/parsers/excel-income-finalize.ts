import { type Form1099Div, Form1099DivSchema, type Form1099Int, Form1099IntSchema } from "../tax/core/schemas.js";
import type { IncomeIdentityCollector, PendingWorkbookIdentity } from "./excel-identity.js";
import type { IncomeBlock } from "./excel-labels.js";
import { resolveStateAndWithholding } from "./excel-state.js";
import { type IncomeIdentities, incomeIdentity, normalizePayer } from "./income-identity.js";

export function buildIncomeRecord(b: IncomeBlock, id: string, payer: string, label: string, warnings: string[]): Form1099Div | Form1099Int {
  const value = (key: string, magnitude = false) => {
    const v = b.boxes.get(key);
    if (v === undefined) return undefined;
    if (!magnitude && v < 0) throw new Error(`${label}: negative 1099-${b.context.toUpperCase()} box`);
    return Math.abs(v);
  };
  const taxExempt = b.context === "int" ? value("taxExempt") : undefined;
  const resolvedState = resolveStateAndWithholding(b.stateEntries, b.withheldEntries, b.context === "int" && (taxExempt ?? 0) > 0);
  if (resolvedState.multipleStates) {
    const secondStateRow = b.stateEntries.find((s) => s.code !== b.stateEntries[0]?.code)?.rowIndex ?? b.title;
    b.unsupported++;
    warnings.push(`${label} row ${secondStateRow + 1}: multiple 1099-${b.context.toUpperCase()} state codes require review`);
  }
  for (const extraRow of resolvedState.extraWithheldRows) {
    b.unsupported++;
    warnings.push(`${label} row ${extraRow + 1}: unsupported 1099-${b.context.toUpperCase()} box requires review`);
  }
  if (resolvedState.usedWithholdingStateWithoutIssuer) {
    b.unsupported++;
    warnings.push(
      `${label} row ${b.title + 1}: 1099-INT Box 15 withholding state was not used as Box 8 bond issuer state; specify bondIssuerState if applicable`,
    );
  }
  const stateFields = {
    ...(resolvedState.state ? { state: resolvedState.state } : {}),
    ...(resolvedState.additionalStates.length > 0 ? { additionalStates: resolvedState.additionalStates } : {}),
  };
  if (b.context === "div") {
    return Form1099DivSchema.parse({
      id,
      payer,
      box1aOrdinaryDividendsCents: value("ordinary") ?? 0,
      box1bQualifiedDividendsCents: value("qualified"),
      box2aCapitalGainDistCents: value("distribution"),
      box2bUnrecap1250GainCents: value("unrecap1250"),
      box2dCollectiblesGainCents: value("collectibles"),
      box3NondividendDistributionsCents: value("nondividend"),
      box4FedWithheldCents: value("withheld", true),
      section199aDividendsCents: value("section199a"),
      box7ForeignTaxPaidCents: value("foreignTax", true),
      exemptInterestDividendsCents: value("exemptInterest"),
      box13SpecifiedPrivateActivityBondInterestCents: value("privateActivityBond"),
      box16StateWithholdingCents: resolvedState.withheldCents,
      ...stateFields,
    });
  }
  const treasury = value("treasury");
  return Form1099IntSchema.parse({
    id,
    payer,
    box1InterestCents: value("interest") ?? 0,
    box2EarlyWithdrawalPenaltyCents: value("penalty", true),
    box3UsTreasuryInterestCents: treasury ?? 0,
    box4FedWithheldCents: value("withheld", true),
    box6ForeignTaxPaidCents: value("foreignTax", true),
    box8TaxExemptInterestCents: taxExempt,
    box9PrivateActivityBondInterestCents: value("privateActivityBond"),
    box17StateWithholdingCents: resolvedState.withheldCents,
    ...stateFields,
  });
}

export function finalizeSheetIncomeBlocks(
  blocks: readonly IncomeBlock[],
  sheetIndex: number,
  label: string,
  explicitBroker: string | undefined,
  defaultBroker: string,
  sheetIdentityCollector: IncomeIdentityCollector,
  incomeIdentities: IncomeIdentities | undefined,
  form1099Divs: Form1099Div[],
  form1099Ints: Form1099Int[],
  pendingWorkbookPayerRecords: Array<Form1099Div | Form1099Int>,
  pendingWorkbookIdentityRecords: PendingWorkbookIdentity[],
  warnings: string[],
): void {
  const sheetPayer = sheetIdentityCollector.resolvePayer();
  const sheetAccount = sheetIdentityCollector.resolveSharedAccount();
  for (const b of blocks) {
    const id = `xls-${b.context}-${sheetIndex + 1}-${b.title + 1}`;
    const payerConflict = b.identity.hasPayerConflict();
    const accountConflict = b.identity.hasAccountConflict();
    const fallback = b.preBannerIdentity;
    const blockPayer = payerConflict ? undefined : b.identity.resolvePayer();
    const blockAccount = accountConflict ? undefined : b.identity.resolveAccount();
    const fallbackPayer = fallback?.resolvePayer();
    const payerCompatible = (candidate: string | undefined) =>
      blockPayer === undefined || candidate === undefined || normalizePayer(blockPayer) === normalizePayer(candidate);
    const resolvedPayer = payerConflict ? undefined : (blockPayer ?? fallbackPayer ?? sheetPayer);
    const resolvedAccount = accountConflict
      ? undefined
      : (blockAccount ??
        (payerCompatible(fallbackPayer) ? fallback?.resolveAccount() : undefined) ??
        (payerCompatible(sheetPayer) ? sheetAccount : undefined));
    const formPayer = explicitBroker ?? resolvedPayer ?? defaultBroker;
    const record = buildIncomeRecord(b, id, formPayer, label, warnings);
    if (b.context === "div" && "box1aOrdinaryDividendsCents" in record) {
      form1099Divs.push(record);
    } else if (b.context === "int" && "box1InterestCents" in record) {
      form1099Ints.push(record);
    }
    if (!explicitBroker && !payerConflict && !resolvedPayer) {
      pendingWorkbookPayerRecords.push(record);
    }
    if (b.unsupported === 0 && incomeIdentities && !payerConflict && !accountConflict) {
      if (resolvedPayer && resolvedAccount) {
        const identity = incomeIdentity(resolvedAccount, resolvedPayer);
        if (identity) incomeIdentities.set(record, identity);
      } else {
        pendingWorkbookIdentityRecords.push({ record, payer: resolvedPayer, account: resolvedAccount });
      }
    }
  }
}

export function finalizeWorkbookIncomeIdentities(
  explicitBroker: string | undefined,
  workbookIdentityCollector: IncomeIdentityCollector,
  incomeIdentities: IncomeIdentities | undefined,
  pendingWorkbookPayerRecords: readonly (Form1099Div | Form1099Int)[],
  pendingWorkbookIdentityRecords: readonly PendingWorkbookIdentity[],
): void {
  const workbookPayer = workbookIdentityCollector.resolvePayer();
  if (!explicitBroker && workbookPayer) {
    for (const record of pendingWorkbookPayerRecords) record.payer = workbookPayer;
  }
  if (incomeIdentities && pendingWorkbookIdentityRecords.length > 0) {
    const workbookAccount = workbookIdentityCollector.resolveSharedAccount();
    for (const pending of pendingWorkbookIdentityRecords) {
      const payer = pending.payer ?? workbookPayer;
      const account = pending.account ?? workbookAccount;
      if (!payer || !account) continue;
      const identity = incomeIdentity(account, payer);
      if (identity) incomeIdentities.set(pending.record, identity);
    }
  }
}
