import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";

export function expectEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function coreChecksContext() {
  return {
    math: makeLineMath("cents"),
    p2025s: taxParamsFor(2025, "single"),
    p2025mfj: taxParamsFor(2025, "mfj"),
    p2025mfs: taxParamsFor(2025, "mfs"),
    p2025qss: taxParamsFor(2025, "mfj", true),
    p2026s: taxParamsFor(2026, "single"),
    p2026mfj: taxParamsFor(2026, "mfj"),
  };
}
