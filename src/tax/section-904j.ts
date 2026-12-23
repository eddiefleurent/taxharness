import type { EngineWarning } from "./core/engine-warning.js";
import { formatUsd, sumSafeCents } from "./core/money.js";

interface Section904jComparison {
  directCreditCents: number;
  directForfeitedCents: number;
  form1116CreditCents: number;
  form1116CarryoverCents: number;
}

function directCredit(foreignTaxPaidCents: number, regularTaxCents: number) {
  const paidCents = Math.max(0, foreignTaxPaidCents);
  const directCreditCents = Math.min(paidCents, Math.max(0, regularTaxCents));
  return { directCreditCents, directForfeitedCents: sumSafeCents([paidCents, -directCreditCents]) };
}

export function section904jComparison(
  foreignTaxPaidCents: number,
  regularTaxCents: number,
  form1116CreditCents: number,
  form1116CarryoverCents: number,
): Section904jComparison {
  return { ...directCredit(foreignTaxPaidCents, regularTaxCents), form1116CreditCents, form1116CarryoverCents };
}

const TARGET = { section: "review-section-advanced-forms-form1116" } as const;

export function section904jDirectWarnings(foreignTaxPaidCents: number, regularTaxCents: number, eligible: boolean): EngineWarning[] {
  const comparison = directCredit(foreignTaxPaidCents, regularTaxCents);
  if (!eligible || comparison.directForfeitedCents <= 0) return [];
  return [
    {
      code: "FTC_904J_CARRYOVER_FORFEITED",
      message: `The direct foreign tax credit (no Form 1116, IRC section 904(j)) allows ${formatUsd(comparison.directCreditCents)} this year. The other ${formatUsd(comparison.directForfeitedCents)} of foreign tax cannot be carried back or forward under that election. Enter the foreign-source passive income to compute Form 1116, which carries unused tax back 1 year and forward 10 years.`,
      target: TARGET,
    },
  ];
}

export function section904jForm1116Warnings(
  foreignTaxPaidCents: number,
  regularTaxCents: number,
  capCents: number,
  priorCarryforwardCents: number,
  form1116CreditCents: number,
  form1116CarryoverCents: number,
): EngineWarning[] {
  const eligible = foreignTaxPaidCents <= capCents && priorCarryforwardCents <= 0;
  const comparison = section904jComparison(foreignTaxPaidCents, regularTaxCents, form1116CreditCents, form1116CarryoverCents);
  if (!eligible || comparison.directCreditCents <= comparison.form1116CreditCents) return [];
  return [
    {
      code: "FTC_904J_ELECTION_AVAILABLE",
      message: `Form 1116 allows ${formatUsd(comparison.form1116CreditCents)} this year and carries ${formatUsd(comparison.form1116CarryoverCents)} to other years. If all foreign income is qualified passive income reported on payee statements, electing out of Form 1116 under IRC section 904(j) (cap ${formatUsd(capCents)}) allows ${formatUsd(comparison.directCreditCents)} this year and gives up any carryback or carryforward of the remaining ${formatUsd(comparison.directForfeitedCents)}.`,
      target: TARGET,
    },
  ];
}
