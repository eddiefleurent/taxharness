import { catchUpLimitForAge, evaluateElectiveDeferrals, ownerW2ElectiveDeferralsCents } from "../../src/tax/core/elective-deferrals.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";

const TAGS = {
  simple: "§408(p)(2)(E)",
  suppressed: "line 1h add-back is suppressed",
  fifteenYear: "15-year 403(b)",
  allocation: "This estimate allocates excess",
  sepOrSimple: "Check for Roth SEP or SIMPLE amounts",
};

function projectWarning({ code, message, target }) {
  return {
    code,
    owner: message.split(" ")[0],
    index: target.index,
    cents: [...message.matchAll(/\$([\d,]+)\.(\d\d)/g)].map(([, dollars, cents]) => Number(`${dollars.replaceAll(",", "")}${cents}`)),
    years: [...message.matchAll(/\b20\d\d\b/g)].map(([year]) => Number(year)),
    tags: Object.keys(TAGS).filter((tag) => message.includes(TAGS[tag])),
  };
}

export function run(c) {
  if (c.kind === "catchUp") return { cents: catchUpLimitForAge(c.age, c.regular, c.enhanced) };
  const w2s = c.w2s.map(({ box12, ...w2 }) => ({ ...w2, ...(box12 && { box12: box12.map(([code, amountCents]) => ({ code, amountCents })) }) }));
  const { result, warnings } = evaluateElectiveDeferrals(
    { w2s, primaryAge: c.primaryAge, spouseAge: c.spouseAge },
    taxParamsFor(c.year, c.status, c.survivingSpouse),
    c.mode ? makeLineMath(c.mode) : undefined,
  );
  return {
    result: result ?? null,
    reported: { primary: ownerW2ElectiveDeferralsCents(w2s, "primary"), spouse: ownerW2ElectiveDeferralsCents(w2s, "spouse") },
    warnings: warnings.map(projectWarning),
  };
}
