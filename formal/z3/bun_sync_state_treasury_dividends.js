import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { stateFederalObligationSummary, stateFederalTreasuryIncomeSummary } from "../../src/tax/states/treasury-dividends.ts";

const { rows } = await Bun.stdin.json();
let checked = 0;

for (const { vector, expected } of rows) {
  const math = makeLineMath(vector.mode);
  const input = {
    form1099Ints: vector.form1099Ints,
    form1099Divs: vector.form1099Divs,
  };
  const directTreasuryCents = vector.form1099Ints.reduce((acc, f) => acc + f.box3UsTreasuryInterestCents, 0);
  const res =
    vector.helper === "income"
      ? stateFederalTreasuryIncomeSummary(
          input,
          { usTreasuryInterestCents: directTreasuryCents, usTreasuryDividendCents: vector.fallbackDividendCents },
          vector.state,
          math,
        )
      : stateFederalObligationSummary(input, vector.fallbackDividendCents, vector.state, math);
  const actual = {
    treasuryCents: res.treasuryCents,
    hasDisallowedWarning: res.warnings.some((w) => w.code === "STATE_TREASURY_FUND_THRESHOLD_NOT_MET") ? 1 : 0,
    hasUnverifiedWarning: res.warnings.some((w) => w.code === "STATE_TREASURY_FUND_THRESHOLD_UNVERIFIED") ? 1 : 0,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) {
      throw new Error(`State treasury dividends ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`);
    }
  }
  checked++;
}

console.log(checked);
