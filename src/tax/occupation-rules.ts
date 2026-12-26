import type { EngineWarning } from "./core/engine-warning.js";
import { isIraDistribution } from "./core/form-1099r-helpers.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ClergyTaxInput, Form1099R } from "./core/schemas.js";

export const IRC_402L_ANNUAL_CAP_CENTS = 300_000;

export interface PublicSafety402lResult {
  primaryExcludedCents: number;
  spouseExcludedCents: number;
  totalExcludedCents: number;
  excludedByFormId: Record<string, number>;
}

export interface ClergyTaxResult {
  owner: "primary" | "spouse";
  housingAllowanceCents: number;
  incomeTaxExcludedHousingCents: number;
  taxableExcessHousingAllowanceCents: number;
  seHousingAllowanceIncludedCents: number;
  form4361Approved: boolean;
  seExempt: boolean;
}

export function calculatePublicSafety402l(
  forms: readonly Form1099R[],
  includesSpouseWages: boolean,
  math: LineMath,
  baseTaxableOf: (form: Form1099R) => number,
): { result?: PublicSafety402lResult; warnings: EngineWarning[] } {
  const remaining: Record<"primary" | "spouse", number> = { primary: IRC_402L_ANNUAL_CAP_CENTS, spouse: IRC_402L_ANNUAL_CAP_CENTS };
  const excludedByFormId: Record<string, number> = {};
  let primaryExcludedCents = 0;
  let spouseExcludedCents = 0;
  let ineligibleIraPremiumsCents = 0;

  for (const form of forms) {
    const owner: "primary" | "spouse" = form.owner === "spouse" ? "spouse" : "primary";
    if (owner === "spouse" && !includesSpouseWages) continue;
    if (form.retiredPublicSafetyOfficer !== true) continue;
    const premiumsCents = math.line(form.publicSafetyHealthInsurancePremiumsCents ?? 0);
    if (premiumsCents <= 0) continue;
    if (isIraDistribution(form)) {
      ineligibleIraPremiumsCents = sumSafeCents([ineligibleIraPremiumsCents, premiumsCents]);
      continue;
    }
    const baseTaxableCents = math.line(baseTaxableOf(form));
    const excludedCents = Math.min(remaining[owner], premiumsCents, baseTaxableCents);
    if (excludedCents <= 0) continue;
    remaining[owner] = sumSafeCents([remaining[owner], -excludedCents]);
    excludedByFormId[form.id] = sumSafeCents([excludedByFormId[form.id] ?? 0, excludedCents]);
    if (owner === "spouse") {
      spouseExcludedCents = sumSafeCents([spouseExcludedCents, excludedCents]);
    } else {
      primaryExcludedCents = sumSafeCents([primaryExcludedCents, excludedCents]);
    }
  }

  const totalExcludedCents = sumSafeCents([primaryExcludedCents, spouseExcludedCents]);
  const ineligible: EngineWarning[] =
    ineligibleIraPremiumsCents > 0
      ? [
          {
            code: "IRC_402L_IRA_NOT_ELIGIBLE",
            message: `Did not exclude ${formatUsd(ineligibleIraPremiumsCents)} of retired public safety officer premiums entered on IRA, SEP or SIMPLE distributions. IRC 402(l) covers only governmental retirement plans, so enter the premiums on the plan's own Form 1099-R.`,
          },
        ]
      : [];
  if (totalExcludedCents <= 0) return { warnings: ineligible };

  return {
    result: { primaryExcludedCents, spouseExcludedCents, totalExcludedCents, excludedByFormId },
    warnings: [
      {
        code: "IRC_402L_PUBLIC_SAFETY_EXCLUDED",
        message: `Excluded ${formatUsd(totalExcludedCents)} of retired public safety officer health or long-term care insurance premiums from Form 1099-R taxable distributions under IRC 402(l) (up to $3,000 per eligible officer).`,
      },
      ...ineligible,
    ],
  };
}

export function evaluateClergyTax(
  input: ClergyTaxInput | undefined,
  includesSpouseWages: boolean,
  math: LineMath,
): { result: ClergyTaxResult; warnings: EngineWarning[] } | undefined {
  if (!input) return undefined;
  const owner: "primary" | "spouse" = input.owner === "spouse" && includesSpouseWages ? "spouse" : "primary";
  const housingAllowanceCents = math.line(input.housingAllowanceCents);
  const form4361Approved = input.form4361Approved === true;
  if (housingAllowanceCents === 0 && !form4361Approved) return undefined;

  const actualCapCents = input.housingExpensesCents !== undefined ? math.line(input.housingExpensesCents) : housingAllowanceCents;
  const fmvCapCents = input.fairRentalValueCents !== undefined ? math.line(input.fairRentalValueCents) : housingAllowanceCents;
  const incomeTaxExcludedHousingCents = Math.min(housingAllowanceCents, actualCapCents, fmvCapCents);
  const taxableExcessHousingAllowanceCents = Math.max(0, sumSafeCents([housingAllowanceCents, -incomeTaxExcludedHousingCents]));
  const seHousingAllowanceIncludedCents = form4361Approved ? 0 : housingAllowanceCents;
  const warnings: EngineWarning[] = [];

  if (form4361Approved) {
    warnings.push({
      code: "CLERGY_FORM_4361_SE_EXEMPT",
      message:
        "Approved Form 4361 exemption under IRC 1402(e) applied: ministerial self-employment earnings and housing allowance are exempt from Schedule SE tax.",
    });
  } else if (housingAllowanceCents > 0) {
    warnings.push({
      code: "CLERGY_HOUSING_ALLOWANCE_SE_INCLUDED",
      message: `Clergy housing allowance (${formatUsd(housingAllowanceCents)}) remains excluded from federal income tax under IRC 107 and is included in Schedule SE net earnings.`,
    });
  }

  return {
    result: {
      owner,
      housingAllowanceCents,
      incomeTaxExcludedHousingCents,
      taxableExcessHousingAllowanceCents,
      seHousingAllowanceIncludedCents,
      form4361Approved,
      seExempt: form4361Approved,
    },
    warnings,
  };
}
