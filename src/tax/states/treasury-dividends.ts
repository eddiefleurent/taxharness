import type { EngineWarning } from "../core/engine-warning.js";
import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import type { Form1099Div, TaxReturnInput } from "../core/schemas.js";
import { federalObligationCents } from "./brackets.js";
import { stateName } from "./registry.js";
import type { FilingStateCode, StateFederalContext } from "./types.js";

const STATE_TREASURY_FUND_MIN_ASSET_PERCENT: Partial<Record<FilingStateCode, number>> = { CA: 50, CT: 50, NJ: 80, NY: 50 };

interface TreasuryDividendInput {
  readonly form1099Divs: ReadonlyArray<Pick<Form1099Div, "usTreasuryDividendCents" | "usTreasuryFundAssetPercent">>;
}

interface StateTreasuryDividendSummary {
  readonly deductibleDividendCents: number;
  readonly warnings: EngineWarning[];
}

export function stateTreasuryDividendSummary(
  input: TreasuryDividendInput,
  state: FilingStateCode,
  fallbackDividendCents?: number,
): StateTreasuryDividendSummary {
  const threshold = STATE_TREASURY_FUND_MIN_ASSET_PERCENT[state];
  const rawTotalCents =
    input.form1099Divs.length > 0
      ? sumSafeCents(input.form1099Divs.map((form) => Math.max(0, form.usTreasuryDividendCents)))
      : Math.max(0, fallbackDividendCents ?? 0);
  if (threshold === undefined || rawTotalCents <= 0) {
    return { deductibleDividendCents: rawTotalCents, warnings: [] };
  }
  const name = stateName(state);
  if (input.form1099Divs.length === 0) {
    return {
      deductibleDividendCents: rawTotalCents,
      warnings: [
        {
          code: "STATE_TREASURY_FUND_THRESHOLD_UNVERIFIED",
          message: `${name} requires a mutual fund to hold at least ${threshold}% of its assets in qualifying U.S. government obligations at each quarter-end to exclude U.S. Treasury dividends; set usTreasuryFundAssetPercent on Form 1099-DIV to confirm eligibility.`,
        },
      ],
    };
  }
  let deductibleDividendCents = 0;
  let hasDisallowed = false;
  let hasUnverified = false;
  for (const form of input.form1099Divs) {
    const amount = Math.max(0, form.usTreasuryDividendCents);
    if (amount <= 0) continue;
    if (form.usTreasuryFundAssetPercent === undefined) {
      deductibleDividendCents = sumSafeCents([deductibleDividendCents, amount]);
      hasUnverified = true;
    } else if (form.usTreasuryFundAssetPercent < threshold) {
      hasDisallowed = true;
    } else {
      deductibleDividendCents = sumSafeCents([deductibleDividendCents, amount]);
    }
  }
  const warnings: EngineWarning[] = [];
  if (hasDisallowed) {
    warnings.push({
      code: "STATE_TREASURY_FUND_THRESHOLD_NOT_MET",
      message: `${name} requires a mutual fund to hold at least ${threshold}% of its assets in qualifying U.S. government obligations at each quarter-end to exclude U.S. Treasury dividends; dividends from funds below ${threshold}% were not subtracted.`,
    });
  }
  if (hasUnverified) {
    warnings.push({
      code: "STATE_TREASURY_FUND_THRESHOLD_UNVERIFIED",
      message: `${name} requires a mutual fund to hold at least ${threshold}% of its assets in qualifying U.S. government obligations at each quarter-end to exclude U.S. Treasury dividends; set usTreasuryFundAssetPercent on Form 1099-DIV to confirm eligibility.`,
    });
  }
  return { deductibleDividendCents, warnings };
}

export function stateFederalObligationSummary(
  input: TaxReturnInput,
  treasuryDividendCents: number,
  state: FilingStateCode,
  math: LineMath,
): { readonly treasuryCents: number; readonly warnings: EngineWarning[] } {
  const summary = stateTreasuryDividendSummary(input, state, treasuryDividendCents);
  return { treasuryCents: federalObligationCents(input, summary.deductibleDividendCents, math), warnings: summary.warnings };
}

export function stateFederalTreasuryIncomeSummary(
  input: TreasuryDividendInput,
  federal: Pick<StateFederalContext, "usTreasuryInterestCents" | "usTreasuryDividendCents">,
  state: FilingStateCode,
  math: LineMath,
): { readonly treasuryCents: number; readonly warnings: EngineWarning[] } {
  const summary = stateTreasuryDividendSummary(input, state, federal.usTreasuryDividendCents);
  return {
    treasuryCents: math.line(sumSafeCents([federal.usTreasuryInterestCents, summary.deductibleDividendCents])),
    warnings: summary.warnings,
  };
}
