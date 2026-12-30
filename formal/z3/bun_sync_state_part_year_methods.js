import { makeLineMath } from "../../src/tax/core/line-math.ts";
import {
  proratedDeductionApportionment,
  ratioOfTaxApportionment,
  withRatioOfTaxApportionment,
} from "../../src/tax/states/part-year-methods.ts";

const METHOD_WARNING = { code: "SYNTHETIC_METHOD_NOTE", message: "Synthetic method note." };
const PLAN_WARNING = { code: "SYNTHETIC_PLAN_NOTE", message: "Synthetic plan note." };
const PART_YEAR_WARNING = { code: "SYNTHETIC_PART_YEAR_NOTE", message: "Synthetic part-year note." };

function residentOutput(c, spec, status = "calculated") {
  return {
    state: {
      code: c.code,
      name: c.code,
      status,
      formName: "Resident form",
      taxableIncomeCents: spec.taxable,
      totalTaxCents: spec.totalTax,
      withholdingCents: 0,
      estimatedPaymentsCents: 0,
      ...(spec.refundable !== undefined ? { refundableCreditsCents: spec.refundable } : {}),
      refundCents: 0,
      amountOwedCents: spec.totalTax,
      lines: (spec.lines ?? []).map(([line, amountCents]) => ({ line, label: line, amountCents })),
      warnings: [],
    },
    nc: null,
    ...(spec.ostc !== undefined ? { ostcEligibleTaxCents: spec.ostc } : {}),
    ...(spec.post !== undefined ? { postApportionmentCreditCents: spec.post } : {}),
    ...(spec.ptet !== undefined ? { ptetCreditEligibleTaxCents: spec.ptet } : {}),
    ...(spec.absorbed !== undefined ? { absorbedRefundableCreditsCents: spec.absorbed } : {}),
    ...(spec.applied !== undefined ? { appliedCreditsCents: spec.applied } : {}),
  };
}

function residencyEntry(c) {
  return {
    state: c.code,
    residency: c.residency,
    ...(c.source !== undefined && c.source !== null ? { stateSourceIncomeCents: c.source } : {}),
    ...(c.explicitRatio ? { apportionmentRatio: c.num / c.den } : {}),
  };
}

function run(c, apportionment) {
  return {
    worldwideIncomeCents: apportionment.worldwideIncomeCents(),
    ...(apportionment.ratioScale !== undefined ? { ratioScale: String(apportionment.ratioScale) } : {}),
    ...apportionment.calculate(residencyEntry(c), { num: BigInt(c.num), den: BigInt(c.den) }),
  };
}

function ratioRow(c, math) {
  const onSource = c.onSource ? (cents) => residentOutput(c, { ...c.onSource, taxable: cents }) : undefined;
  const warnings = c.methodWarnings ? [METHOD_WARNING] : undefined;
  return run(c, ratioOfTaxApportionment(c.code, "Part-year form", residentOutput(c, c.resident), c.worldwide, math, warnings, onSource));
}

function wrapRow(c, math) {
  const preset = { worldwideIncomeCents: () => 7, calculate: () => ({ formName: "Preset form" }) };
  const resident = { ...residentOutput(c, c.resident, c.status), ...(c.preset ? { apportionment: preset } : {}) };
  const wrapped = withRatioOfTaxApportionment(
    { code: c.code, calculate: () => resident },
    "Part-year form",
    c.resolved === undefined ? undefined : () => c.resolved,
    c.methodWarnings ? () => [METHOD_WARNING] : undefined,
  );
  const result = wrapped.calculate({}, { agiCents: c.agi }, math);
  return { apportionment: result.apportionment ? run(c, result.apportionment) : null };
}

function proratedRow(c, math) {
  const credits = { nonrefundableCents: c.nonref, refundableCents: c.ref };
  const share = ([num, den]) => () => ({ num: BigInt(num), den: BigInt(den) });
  return run(
    c,
    proratedDeductionApportionment(
      {
        code: c.code,
        formName: "Prorated form",
        totalIncomeCents: c.totalIncome,
        deductionCents: c.deduction,
        ...(c.unprorated !== undefined ? { unproratedDeductionCents: c.unprorated } : {}),
        ...(c.ratioScale !== undefined ? { ratioScale: BigInt(c.ratioScale) } : {}),
        ...(c.deductionShare ? { deductionShare: share(c.deductionShare) } : {}),
        ...(c.creditShare ? { creditShare: share(c.creditShare) } : {}),
        ...(c.creditBasis !== undefined ? { creditBasis: c.creditBasis } : {}),
        ...(c.paymentLines ? { paymentLines: c.paymentLines } : {}),
        ...(c.planWarnings ? { warnings: [PLAN_WARNING] } : {}),
        ...(c.partYearWarnings ? { partYearWarnings: [PART_YEAR_WARNING] } : {}),
        taxBeforeCredits: (taxableCents) => math.applyRationalRate(taxableCents, BigInt(c.rateMillionths), 1_000_000n),
        credits: c.creditsCallback ? () => credits : credits,
        lines: { income: "L1", deduction: "L2", taxable: "L3", tax: "L4" },
      },
      math,
    ),
  );
}

const ROWS = { ratio: ratioRow, wrap: wrapRow, prorated: proratedRow };

export function evalStatePartYearMethodsRow(c) {
  return ROWS[c.kind](c, makeLineMath(c.mode));
}

if (import.meta.main) {
  const rows = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(evalStatePartYearMethodsRow)));
}
