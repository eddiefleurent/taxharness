import { sumSafeCents } from "../tax/core/money.js";
import type { Form982Input } from "../tax/core/schemas.js";
import type { AcceleratedDeathBenefitsInput, IllnessStatus } from "../tax/core/schemas-individual-breaks.js";

export interface Native1099Ltc {
  payer: string;
  recipientName?: string | undefined;
  accountLast4?: string | undefined;
  corrected?: boolean;
  documentIndex?: number;
  pageIndex?: number;
  box1GrossLtcBenefitsCents: number;
  box2AcceleratedDeathBenefitsCents: number;
  box3PerDiem: boolean;
  box3ReimbursedAmount: boolean;
  box4QualifiedContract: boolean;
  box5ChronicallyIll: boolean;
  box5TerminallyIll: boolean;
  dateCertified?: string | undefined;
}

export interface Native1099C {
  creditor: string;
  recipientName?: string | undefined;
  accountLast4?: string | undefined;
  corrected?: boolean;
  documentIndex?: number;
  pageIndex?: number;
  box1DateOfIdentifiableEvent?: string | undefined;
  box2AmountOfDebtDischargedCents: number;
  box3InterestIncludedCents: number;
  box4DebtDescription?: string | undefined;
  box5PersonallyLiable: boolean;
  box6IdentifiableEventCode?: string | undefined;
  box7FairMarketValueOfPropertyCents: number;
}

interface SpecialFormAssemblyWarning {
  filename: string;
  message: string;
}

const norm = (value: string | undefined | null): string => (value ?? "").trim().toUpperCase().replace(/\s+/g, " ");

export const form1099LtcKey = (record: Native1099Ltc): string =>
  JSON.stringify([
    norm(record.payer),
    norm(record.recipientName),
    record.accountLast4 ?? null,
    record.corrected === true,
    record.box1GrossLtcBenefitsCents,
    record.box2AcceleratedDeathBenefitsCents,
    record.box3PerDiem,
    record.box3ReimbursedAmount,
    record.box4QualifiedContract,
    record.box5ChronicallyIll,
    record.box5TerminallyIll,
    norm(record.dateCertified),
  ]);

export const form1099CKey = (record: Native1099C): string =>
  JSON.stringify([
    norm(record.creditor),
    norm(record.recipientName),
    record.accountLast4 ?? null,
    record.corrected === true,
    norm(record.box1DateOfIdentifiableEvent),
    record.box2AmountOfDebtDischargedCents,
    record.box3InterestIncludedCents,
    norm(record.box4DebtDescription),
    record.box5PersonallyLiable,
    record.box6IdentifiableEventCode ?? null,
    record.box7FairMarketValueOfPropertyCents,
  ]);

export function dedupeKeyWithDocFallback<
  T extends {
    recipientName?: string | undefined;
    accountLast4?: string | undefined;
    ein?: string;
    documentIndex?: number;
    pageIndex?: number;
  },
>(record: T, keyOf: (record: T) => string, options?: { hasIdentity?: boolean; includePageIndex?: boolean }): string {
  const baseKey = keyOf(record);
  const hasIdentity = options?.hasIdentity ?? Boolean(record.recipientName?.trim() || record.accountLast4?.trim() || record.ein);
  return hasIdentity || record.documentIndex === undefined
    ? baseKey
    : JSON.stringify(
        options?.includePageIndex ? [record.documentIndex, record.pageIndex ?? null, baseKey] : [record.documentIndex, baseKey],
      );
}

export const dedupe1099LtcKey = (record: Native1099Ltc): string => dedupeKeyWithDocFallback(record, form1099LtcKey);
export const dedupe1099CKey = (record: Native1099C): string => dedupeKeyWithDocFallback(record, form1099CKey);

export function unionRecords<T>(
  existing: readonly T[],
  incoming: readonly T[],
  keyOf: (record: T) => string,
  batchKeyOf: (record: T) => string,
): { merged: T[]; addedRecords: T[]; added: number; skipped: number } {
  const available = new Map<string, number>();
  for (const record of existing) available.set(keyOf(record), (available.get(keyOf(record)) ?? 0) + 1);
  const seenInBatch = new Set<string>();
  const addedRecords: T[] = [];
  let skipped = 0;
  for (const record of incoming) {
    const key = keyOf(record);
    const batchKey = batchKeyOf(record);
    const remaining = available.get(key) ?? 0;
    if (remaining > 0 || seenInBatch.has(batchKey)) {
      available.set(key, remaining - 1);
      skipped += 1;
      continue;
    }
    seenInBatch.add(batchKey);
    addedRecords.push(record);
  }
  return {
    merged: [...existing, ...addedRecords].sort((a, b) => keyOf(a).localeCompare(keyOf(b))),
    addedRecords,
    added: addedRecords.length,
    skipped,
  };
}

export function assemble1099Ltcs(form1099Ltcs: readonly Native1099Ltc[]): {
  acceleratedDeathBenefits?: AcceleratedDeathBenefitsInput;
  warnings: SpecialFormAssemblyWarning[];
} {
  const warnings: SpecialFormAssemblyWarning[] = [];
  if (form1099Ltcs.length === 0) return { warnings };
  const grossLtcPaymentsCents = sumSafeCents(form1099Ltcs.map((r) => r.box1GrossLtcBenefitsCents));
  const qualifiedLtcPaymentsCents = sumSafeCents(
    form1099Ltcs.filter((r) => r.box4QualifiedContract).map((r) => r.box1GrossLtcBenefitsCents),
  );
  const acceleratedDeathBenefitsCents = sumSafeCents(form1099Ltcs.map((r) => r.box2AcceleratedDeathBenefitsCents));
  const grossBenefitsReceivedCents = sumSafeCents([grossLtcPaymentsCents, acceleratedDeathBenefitsCents]);
  if (form1099Ltcs.some((r) => r.box1GrossLtcBenefitsCents > 0 && !r.box4QualifiedContract)) {
    warnings.push({
      filename: "Form 1099-LTC",
      message:
        "Submitted Form 1099-LTC record(s) report Box 1 long-term care benefits without Box 4 (qualified contract) checked; non-qualified LTC payments are excluded from Form 8853 line 18 and require manual review.",
    });
  }
  const hasTerminal = form1099Ltcs.some((r) => r.box5TerminallyIll);
  const hasChronic = form1099Ltcs.some((r) => r.box5ChronicallyIll);
  const allTerminalOnly = form1099Ltcs.every((r) => r.box5TerminallyIll && !r.box5ChronicallyIll);
  const allChronicOnly = form1099Ltcs.every((r) => r.box5ChronicallyIll && !r.box5TerminallyIll);
  let illnessStatus: IllnessStatus = "none";
  if (allTerminalOnly) {
    illnessStatus = "terminally_ill";
  } else if (allChronicOnly) {
    illnessStatus = "chronically_ill";
  } else if (hasTerminal || hasChronic) {
    warnings.push({
      filename: "Form 1099-LTC",
      message:
        "Submitted Form 1099-LTC records report mixed or conflicting Box 5 illness checkboxes; illnessStatus was left as none for manual review.",
    });
  }
  const hasPerDiem = form1099Ltcs.some((r) => r.box3PerDiem);
  const hasReimbursed = form1099Ltcs.some((r) => r.box3ReimbursedAmount);
  if (hasPerDiem && hasReimbursed) {
    warnings.push({
      filename: "Form 1099-LTC",
      message: "Submitted Form 1099-LTC records mark both per diem and reimbursed amount; verify Box 3 before filing.",
    });
  }
  const isPerDiem = hasPerDiem && !hasReimbursed;
  warnings.push({
    filename: "Form 1099-LTC",
    message: `Imported ${form1099Ltcs.length} Form 1099-LTC record(s) into acceleratedDeathBenefits. Confirm Box 3 payment type, certified days, qualified LTC costs, and reimbursements. No accelerated death benefit exclusion is applied until viaticalSettlementProviderLicensed is set to true; set it only if the payer is the insurer or a licensed viatical settlement provider.`,
  });
  return {
    acceleratedDeathBenefits: {
      grossBenefitsReceivedCents,
      grossLtcPaymentsCents,
      qualifiedLtcPaymentsCents,
      acceleratedDeathBenefitsCents,
      illnessStatus,
      qualifiedLongTermCareCostsCents: 0,
      reimbursementsCents: 0,
      certifiedDays: 0,
      isPerDiem,
      viaticalSettlementProviderLicensed: false,
      form1099LtcReceived: true,
    },
    warnings,
  };
}

export function assemble1099Cs(form1099Cs: readonly Native1099C[]): { form982?: Form982Input; warnings: SpecialFormAssemblyWarning[] } {
  const warnings: SpecialFormAssemblyWarning[] = [];
  if (form1099Cs.length === 0) return { warnings };
  const isNonrecourseProperty = (r: Native1099C): boolean => !r.box5PersonallyLiable && r.box7FairMarketValueOfPropertyCents > 0;
  const hasNonrecourseProperty = form1099Cs.some(isNonrecourseProperty);
  const hasRecourseProperty = form1099Cs.some((r) => r.box5PersonallyLiable && r.box7FairMarketValueOfPropertyCents > 0);
  const codRecords = form1099Cs.filter((r) => !isNonrecourseProperty(r));
  const canceledDebtCents = sumSafeCents(codRecords.map((r) => r.box2AmountOfDebtDischargedCents));
  const hasBankruptcy = codRecords.some((r) => r.box6IdentifiableEventCode === "A");
  const allBankruptcy = codRecords.length > 0 && codRecords.every((r) => r.box6IdentifiableEventCode === "A");
  const title11Bankruptcy = allBankruptcy;
  if (hasNonrecourseProperty) {
    warnings.push({
      filename: "Form 1099-C",
      message:
        "Submitted Form 1099-C record(s) report a nonrecourse property disposition (Box 5 unchecked with Box 7 FMV populated); excluded from ordinary canceled-debt income under Treas. Reg. section 1.1001-2 and must be reported on Form 8949, Schedule D, or Form 4797 using adjusted basis.",
    });
  }
  if (hasRecourseProperty) {
    warnings.push({
      filename: "Form 1099-C",
      message:
        "Submitted Form 1099-C record(s) report a recourse property disposition (Box 5 checked with Box 7 FMV populated); bifurcate ordinary canceled-debt income from deemed sale gain or loss on Form 8949, Schedule D, or Form 4797 using Box 7 FMV and adjusted basis.",
    });
  }
  if (codRecords.some((r) => r.box3InterestIncludedCents > 0)) {
    warnings.push({
      filename: "Form 1099-C",
      message:
        "Submitted Form 1099-C record(s) include canceled interest in Box 3; confirm whether Box 3 interest was nondeductible personal interest or exclude deductible interest under IRC section 108(e)(2) via form982.canceledDebtCents.",
    });
  }
  if (hasBankruptcy && !allBankruptcy) {
    warnings.push({
      filename: "Form 1099-C",
      message:
        "Submitted Form 1099-C records mix Title 11 bankruptcy (Box 6 code A) with non-bankruptcy discharges; title11Bankruptcy was left false so non-bankruptcy debt is not silently excluded.",
    });
  }
  warnings.push({
    filename: "Form 1099-C",
    message: `Imported ${form1099Cs.length} Form 1099-C record(s) into form982. If the taxpayer was insolvent, set insolvency to true and enter liabilities and assets immediately before the discharge. Confirm applicable IRC section 108 exclusions, and required tax attribute reductions before filing.`,
  });
  return {
    form982: {
      canceledDebtCents,
      liabilitiesBeforeDischargeCents: 0,
      assetsFmvBeforeDischargeCents: 0,
      title11Bankruptcy,
      insolvency: false,
      qualifiedFarmIndebtedness: false,
      qualifiedRealPropertyBusiness: false,
      qualifiedPrincipalResidence: false,
      studentLoanDeathOrDisability: false,
      electBasisReductionFirst: false,
      nolReductionCents: 0,
      generalBusinessCreditReductionCents: 0,
      minimumTaxCreditReductionCents: 0,
      capitalLossCarryoverReductionCents: 0,
      basisReductionCents: 0,
      principalResidenceBasisReductionCents: 0,
      passiveActivityLossReductionCents: 0,
      foreignTaxCreditReductionCents: 0,
    },
    warnings,
  };
}
