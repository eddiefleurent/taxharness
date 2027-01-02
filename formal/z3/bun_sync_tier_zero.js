import { makeLineMath } from "../../src/tax/core/line-math.js";
import { emptyNcD400, specialTaxStateOutput, uncalculatedStateResult } from "../../src/tax/states/tier-zero.js";

export function evalTierZeroRow({ kind, input, params, mode }) {
  if (kind === "emptyNc") return emptyNcD400();
  const math = mode === "wholeDollar" ? makeLineMath(mode) : undefined;
  if (kind === "placeholder") return uncalculatedStateResult(input, {}, math);
  return specialTaxStateOutput({ ...params, warnings: [...params.warnings], line: math?.line ?? ((cents) => cents) });
}

if (import.meta.main) console.log(JSON.stringify(JSON.parse(await Bun.stdin.text()).map(evalTierZeroRow)));
