import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { evaluateSection501c18d } from "../../src/tax/core/section-501c18d.ts";

export function evalSection501c18dRow(c) {
  const fullMath = makeLineMath(c.mode);
  const math = c.omitLine ? { applyRationalRate: fullMath.applyRationalRate } : fullMath;
  const w2s = c.w2s.map((w, idx) => ({
    id: `w2-${idx}`,
    employer: w.employer,
    owner: w.owner,
    box1WagesCents: w.wages,
    box2FedWithheldCents: 0,
    box12: w.box12,
  }));
  return evaluateSection501c18d(w2s, c.includesSpouse, math, c.excess ?? undefined) ?? null;
}

if (import.meta.main) {
  const rows = JSON.parse(await Bun.stdin.text());
  for (let i = 0; i < rows.length; i += 1) {
    const { case: c, expected } = rows[i];
    const actual = evalSection501c18dRow(c);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new RangeError(
        `section-501c18d case #${i} (${c.mode}): got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
      );
    }
  }
  console.log(rows.length);
}
