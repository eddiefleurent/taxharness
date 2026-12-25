import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { calculateReturn } from "../../src/tax/engine.ts";

function engine(vector, active, paid) {
  const { resident, nonresident, mode, double, explicit } = vector;
  const isWa = nonresident === "WA";
  const source = isWa ? 40_000_000 : 5_500_100;
  const result = calculateReturn({
    taxYear: 2025,
    filingStatus: "single",
    state: resident,
    roundingMode: mode,
    ...(isWa ? { waCapitalGainsConfirmed: true } : {}),
    w2s: [{ id: "w", employer: "Synthetic", owner: "primary", state: resident, box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
    ...(isWa
      ? {
          capitalLots: [
            {
              id: "wa-lt",
              source: "1099-b",
              broker: "Broker",
              description: "WA tangible capital asset",
              term: "long",
              proceedsCents: source,
              costBasisCents: 0,
            },
          ],
        }
      : {}),
    partYearStates: [
      { state: resident, residency: "full_year" },
      {
        state: nonresident,
        residency: "nonresident",
        ...(isWa ? { stateSourceLongTermCapitalGainCents: source } : { stateSourceIncomeCents: source }),
        doubleTaxedIncomeCents: active ? double : 0,
        ...(!active || explicit ? { actualOtherStateTaxPaidCents: paid } : {}),
      },
    ],
  });
  const r = result.stateReturns?.find((row) => row.code === resident);
  const n = result.stateReturns?.find((row) => row.code === nonresident);
  if (r?.status !== "calculated" || n?.status !== "calculated") throw new Error(`Uncalculated OSTC pair: ${JSON.stringify(vector)}`);
  if (isWa && n.ostcEligibleTaxCents !== 0) {
    throw new Error(`WA ostcEligibleTaxCents must be 0, got ${n.ostcEligibleTaxCents}`);
  }
  return { r, n, agi: result.federal.agiCents, source };
}

function facts(vector) {
  const { r, n, agi, source } = engine(vector, false, 0);
  const res = r.apportionedTaxBeforeCreditsCents;
  const nr = n.apportionedTaxBeforeCreditsCents;
  if (r.totalTaxCents !== res || n.totalTaxCents !== nr || !res || !nr) {
    throw new Error(`OSTC neutral baseline liabilities drifted: ${JSON.stringify(vector)}`);
  }
  const paid = vector.explicit ? makeLineMath(vector.mode).line(Math.floor(nr / vector.fraction)) : nr;
  return { ...vector, res, nr, paid, income: agi, taxable: r.taxableIncomeCents, source };
}

const request = await Bun.stdin.json();
if (request.op === "facts") {
  console.log(JSON.stringify(request.vectors.map(facts)));
} else if (request.op === "check") {
  for (const { vector, expected } of request.rows) {
    const base = facts(vector);
    const { r, n } = engine(vector, true, base.paid);
    const item = r.otherStateTaxCredits[0];
    if (
      n.otherStateTaxCredits.length ||
      r.otherStateTaxCredits.length !== (expected.credit > 0 ? 1 : 0) ||
      (item && (item.otherState !== vector.nonresident || item.reverseCredit)) ||
      r.apportionedTaxBeforeCreditsCents !== base.res ||
      n.apportionedTaxBeforeCreditsCents !== base.nr
    ) {
      throw new Error(`OSTC route or pre-credit liability changed: ${JSON.stringify(vector)}`);
    }
    const actual = {
      credit: r.otherStateTaxCreditCents,
      residentNet: r.totalTaxCents,
      nonresidentNet: n.totalTaxCents,
      combined: r.totalTaxCents + n.totalTaxCents,
      residentCap: item?.residentTaxOnOverlapCents,
      otherCap: item?.nonresidentTaxPaidOnOverlapCents,
    };
    for (const [key, value] of Object.entries(expected)) {
      if (actual[key] !== value) throw new Error(`OSTC ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`);
    }
  }
  console.log(request.rows.length);
} else {
  throw new Error("Unknown OSTC replay operation");
}
