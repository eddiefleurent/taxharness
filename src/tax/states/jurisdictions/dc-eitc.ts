import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { provisional2026WarningsIf } from "../provisional-params.js";
import type { StateFederalContext } from "../types.js";

const DC_EITC_WITH_CHILD_PERCENT: Record<TaxYear, bigint> = { 2022: 70n, 2023: 70n, 2024: 70n, 2025: 100n, 2026: 85n };

interface ChildlessWorksheet {
  earnedCents: number;
  maximumCents: number;
  phaseoutStartCents: number;
  incomeLimitCents: number;
}

const worksheet = (earned: number, maximum: number, phaseoutStart: number, incomeLimit: number): ChildlessWorksheet => ({
  earnedCents: d(earned),
  maximumCents: d(maximum),
  phaseoutStartCents: d(phaseoutStart),
  incomeLimitCents: d(incomeLimit),
});

const DC_CHILDLESS_WORKSHEETS: Partial<Record<TaxYear, ChildlessWorksheet>> = {
  2022: worksheet(7_320, 560, 20_532, 27_136),
  2023: worksheet(7_843, 600, 21_888, 28_963),
  2024: worksheet(8_261, 632, 22_566, 30_019),
  2025: worksheet(8_484, 649, 23_288, 30_941),
  2026: worksheet(8_484, 649, 23_288, 30_941),
};

function childlessCreditCents(params: ChildlessWorksheet, earnedCents: number, federalAgiCents: number, math: LineMath): number {
  const incomeCents = Math.max(earnedCents, federalAgiCents);
  if (earnedCents <= 0 || incomeCents > params.incomeLimitCents) return 0;
  const tentativeCents = earnedCents < params.earnedCents ? math.applyRationalRate(earnedCents, 765n, 10_000n) : params.maximumCents;
  const excessCents = Math.max(0, sumSafeCents([incomeCents, -params.phaseoutStartCents]));
  return Math.max(0, sumSafeCents([tentativeCents, -math.applyRationalRate(excessCents, 848n, 10_000n)]));
}

export function dcEarnedIncomeCredit(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
): { cents: number; label: string; warnings: EngineWarning[] } {
  const hasQualifyingChild = (input.earnedIncomeCredit?.qualifyingChildrenCount ?? 0) > 0;
  const childless = DC_CHILDLESS_WORKSHEETS[input.taxYear];
  if (!hasQualifyingChild && childless) {
    const earnedCents = math.line(federal.eicQualifiedEarnedIncomeCents ?? 0);
    const cents = childlessCreditCents(childless, earnedCents, federal.agiCents, math);
    const incomeCents = Math.max(earnedCents, federal.agiCents);
    const nearLimitCents = Math.floor((childless.incomeLimitCents * 105) / 100);
    const needsWarning = cents > 0 || (earnedCents > 0 && incomeCents <= nearLimitCents);
    return {
      cents,
      label: "DC earned income tax credit (no qualifying child)",
      warnings: provisional2026WarningsIf(input.taxYear, needsWarning, "DC_CHILDLESS_EITC_2026_ESTIMATE"),
    };
  }
  const percent = hasQualifyingChild ? DC_EITC_WITH_CHILD_PERCENT[input.taxYear] : 100n;
  return {
    cents: math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, percent, 100n),
    label: `DC earned income tax credit (${percent}%)`,
    warnings: [],
  };
}
