import {
  form8606SameYearBasisWarnings,
  mergeForm8606Basis,
  resolveAdjustedIncomeFixedPoint,
} from "../../src/tax/federal-adjusted-income-fixed-point.ts";

function worksheet({ base, terms, per, low, high }, amounts) {
  const moved = terms.reduce((total, [source, share]) => total + share * amounts[source], base * per);
  return Math.min(high, Math.max(low, Math.floor(moved / per)));
}

function solve({ lines, claimsIra, hasIraResult, hasSpouse, coupled }) {
  const trail = [];
  const cycle = resolveAdjustedIncomeFixedPoint(claimsIra, (...given) => {
    trail.push(given);
    const [primary, spouse] = lines.map((line) => worksheet(line, given));
    const sameForm = [primary, hasSpouse ? spouse : 0, ...given.slice(2)];
    const [total, primaryAfterTax, spouseAfterTax] = lines.slice(2, 5).map((line) => worksheet(line, sameForm));
    const [special, loss] = lines.slice(5).map((line) => worksheet(line, given));
    const owner = (deductionCents, nondeductibleContributionCents) => ({ deductionCents, nondeductibleContributionCents });
    const qcd = ([age70HalfOrOlder, claimedQcdCents]) => ({ age70HalfOrOlder, claimedQcdCents });
    return {
      given,
      special: { totalAboveLineCents: special },
      nolEval: { schedule1Line8aCents: loss },
      iraEval: hasIraResult
        ? {
            result: {
              basedOn: given,
              deductionCents: total,
              primary: owner(primary, primaryAfterTax),
              ...(hasSpouse && { spouse: owner(spouse, spouseAfterTax) }),
            },
          }
        : undefined,
      qcdEval: coupled
        ? { result: { primary: qcd(coupled[0]), ...(hasSpouse && { spouse: qcd(coupled[1]) }) } }
        : undefined,
    };
  });
  const ira = cycle.iraEval?.result;
  return {
    trail,
    given: cycle.given,
    basedOn: ira?.basedOn ?? null,
    ira: ira
      ? [
          ira.primary.deductionCents,
          ira.spouse?.deductionCents ?? null,
          ira.deductionCents,
          ira.primary.nondeductibleContributionCents,
          ira.spouse?.nondeductibleContributionCents ?? null,
        ]
      : null,
  };
}

const still = { base: 0, terms: [], per: 1, low: 0, high: 0 };
const only = (index, line) => Array.from({ length: 7 }, (_, at) => (at === index ? line : still));

function agreement(c) {
  const { given, ira, basedOn } = solve(c);
  return { given, ira, basedOn };
}

const constant = (c) => ({ ...agreement(c), evaluations: solve(c).trail.length });

function climb({ line, step, ceiling, hasSpouse }) {
  const rising = { base: step, terms: [[line, 1]], per: 1, low: 0, high: ceiling };
  const { ira, ...rest } = agreement({ lines: only(line, rising), claimsIra: true, hasIraResult: true, hasSpouse });
  return { ...rest, ira: ira.map((cents) => cents ?? 0) };
}

const falling = (line, [base, cut, per]) => ({ base, terms: [[line, -cut]], per, low: 0, high: base });

function swing({ line, cents, age70 }) {
  const lines = only(line, falling(line, [cents, 1, 1]));
  const coupled = [
    [age70, 0],
    [age70, 0],
  ];
  return agreement({ lines, claimsIra: true, hasIraResult: true, hasSpouse: true, coupled });
}

function search({ laws }) {
  const lines = Array.from({ length: 7 }, (_, line) => (laws[line] ? falling(line, laws[line]) : still));
  const coupled = laws.map((law) => [law !== null, law === null ? 0 : 1]);
  const { ira, trail } = solve({ lines, claimsIra: true, hasIraResult: true, hasSpouse: true, coupled });
  return { ira: ira.slice(0, 2), trails: laws.map((law, line) => (law ? trail.map((given) => given[line]) : null)) };
}

function basis({ entered, afterTax, hasDistribution }) {
  const base = entered === null ? undefined : { nondeductibleBasisCents: entered };
  const merged = mergeForm8606Basis(base, afterTax, hasDistribution);
  return { exists: merged !== undefined, basisCents: merged?.nondeductibleBasisCents ?? 0 };
}

function warning({ forms, afterTax, joint, claimed, has8606 }) {
  const owner = (cents) => ({ nondeductibleContributionCents: cents });
  const input = {
    ...(has8606.primary && { form8606: {} }),
    ...(has8606.spouse && { spouseForm8606: {} }),
    form1099Rs: forms.map((form) => ({ owner: form.owner, iraSepSimple: form.ira, isRothConversion: form.conversion })),
  };
  const deduction = { primary: owner(afterTax.primary), ...(afterTax.spouse !== null && { spouse: owner(afterTax.spouse) }) };
  const messages = form8606SameYearBasisWarnings(input, { includesSpouseWages: joint }, claimed ? deduction : undefined).map((w) => w.message);
  return {
    primary: messages.some((message) => message.startsWith("Same-year")),
    spouse: messages.some((message) => message.startsWith("Spouse same-year")),
  };
}

const KINDS = { agreement, constant, climb, swing, search, basis, warning };

export function run(c) {
  return KINDS[c.kind](c);
}
