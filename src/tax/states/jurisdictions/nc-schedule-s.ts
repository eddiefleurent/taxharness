import type { EngineWarning } from "../../core/engine-warning.js";
import type { LineMath } from "../../core/line-math.js";
import { formatUsd, sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import type { StateReturnLine } from "../../core/state-types.js";
import { federalTreasuryIncomeCents } from "../brackets.js";
import { ptetExclusionForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext } from "../types.js";
import { governmentRetirementCents } from "./nc-sc-retirement.js";

export function ncScheduleSDeductionLines(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): StateReturnLine[] {
  const rows: readonly (readonly [string, string, number])[] = [
    ["S17", "State or local income tax refund (Sch S line 17)", math.line(federal.taxableStateTaxRefundCents ?? 0)],
    ["S18", "US obligation interest (Sch S line 18)", federalTreasuryIncomeCents(federal, math)],
    ["S19", "Taxable Social Security (Sch S line 19)", math.line(federal.socialSecurityTaxableCents ?? 0)],
    ["S20", "Bailey settlement retirement benefits (Sch S line 20)", governmentRetirementCents(input, "bailey", math)],
    ["S21", "Uniformed services retirement income (Sch S line 21)", governmentRetirementCents(input, "uniformed_services", math)],
    ["PTET-EXCL", "North Carolina PTET pass-through income exclusion (Sch S)", ptetExclusionForStateCents(input, "NC", math)],
    ["S-OTHER", "Other Schedule S Part B deductions", math.line(input.ncScheduleSDeductionsCents)],
  ];
  return rows.filter(([, , amountCents]) => amountCents > 0).map(([line, label, amountCents]) => ({ line, label, amountCents }));
}

export function ncScheduleSDeductionsCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  return sumSafeCents(ncScheduleSDeductionLines(input, federal, math).map((row) => row.amountCents));
}

export function ncBonusDepreciationWarnings(federal: StateFederalContext, additionsCents: number, math: LineMath): EngineWarning[] {
  const addbackCents = math.applyRationalRate(federal.bonusDepreciationCents ?? 0, 85n, 100n);
  if (addbackCents <= 0 || additionsCents >= addbackCents) return [];
  return [
    {
      code: "NC_BONUS_DEPRECIATION_ADDBACK_REVIEW",
      message: `North Carolina adds back 85% of federal bonus depreciation, ${formatUsd(addbackCents)} here. Enter it in ncScheduleSAdditionsCents (Schedule S line 3), and in each of the next five years deduct 20% of it with ncScheduleSDeductionsCents.`,
    },
  ];
}

export function ncBonusDepreciationDeductionReminder(input: TaxReturnInput, math: LineMath): EngineWarning[] {
  if (input.ncScheduleSDeductionsCents > 0) return [];
  const priorExpensingCents = sumSafeCents(
    (input.form4562?.assets ?? [])
      .filter((asset) => {
        const year = asset.placedInServiceDate
          ? Number(asset.placedInServiceDate.slice(0, 4))
          : (asset.placedInServiceYear ?? input.taxYear);
        return year < input.taxYear && year >= input.taxYear - 5;
      })
      .map((asset) => math.line(asset.priorExpensingCents ?? 0)),
  );
  const yearlyCents = math.applyRationalRate(priorExpensingCents, 17n, 100n);
  if (yearlyCents <= 0) return [];
  return [
    {
      code: "NC_BONUS_DEPRECIATION_DEDUCTION_REMINDER",
      message: `If North Carolina made you add back bonus depreciation on assets from the last five years, deduct 20% of that add-back this year in ncScheduleSDeductionsCents. That is up to ${formatUsd(yearlyCents)} here, if all of the earlier write-off was bonus depreciation taken on a North Carolina return.`,
    },
  ];
}
