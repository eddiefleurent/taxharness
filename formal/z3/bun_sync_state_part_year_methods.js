import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { proratedDeductionApportionment, ratioOfTaxApportionment } from "../../src/tax/states/part-year-methods.ts";

const { rows } = await Bun.stdin.json();

const printedAdditions = { MO: "PTET-ADD 5000, MUNI-ADD 7000", OK: "PTET-ADD 5000, MUNI-ADD 7000", ME: "", KS: "" };
for (const [code, expected] of Object.entries(printedAdditions)) {
  const lines = [["1", 90_000], ["PTET-ADD", 5_000], ["MUNI-ADD", 7_000], ["REFUND-SUB", 2_000]];
  const resident = {
    state: { code, taxableIncomeCents: 100_000, totalTaxCents: 4_000, lines: lines.map(([line, amountCents]) => ({ line, label: line, amountCents })), warnings: [] },
    nc: null,
  };
  const app = ratioOfTaxApportionment(code, "Part-year form", resident, 100_000, makeLineMath("cents"));
  const out = app.calculate({ state: code, residency: "nonresident", stateSourceIncomeCents: 40_000 }, { num: 2n, den: 5n });
  const known = new Set(lines.slice(1).map(([line]) => line));
  const carried = out.lines.filter((row) => known.has(row.line)).map((row) => `${row.line} ${row.amountCents}`).join(", ");
  if (carried !== expected) throw new Error(`Part-year additions for ${code}: got "${carried}", expected "${expected}"`);
}
let checked = 0;

for (const { vector, expected } of rows) {
  const math = makeLineMath(vector.mode);
  const ratio = { num: BigInt(vector.num), den: BigInt(vector.den) };

  if (vector.kind === "ratio") {
    const resident = {
      state: {
        code: vector.code,
        name: vector.code,
        status: "calculated",
        formName: "Resident form",
        taxableIncomeCents: vector.resTaxable,
        totalTaxCents: vector.resTotalTax,
        withholdingCents: 0,
        estimatedPaymentsCents: 0,
        ...(vector.resRefExcess > 0 ? { refundableCreditsCents: vector.resRefExcess } : {}),
        refundCents: 0,
        amountOwedCents: vector.resTotalTax,
        lines: vector.newbornLine > 0 ? [{ line: "4n", label: "Newborn exemption", amountCents: vector.newbornLine }] : [],
        warnings: [],
      },
      nc: null,
      ostcEligibleTaxCents: vector.resOstcBase,
      postApportionmentCreditCents: vector.resPostCredit,
      ...(vector.resAbsorbedRef > 0 ? { absorbedRefundableCreditsCents: vector.resAbsorbedRef } : {}),
    };
    const onSourceFn = vector.hasOnSource ? () => resident : undefined;
    const app = ratioOfTaxApportionment(vector.code, "Part-year form", resident, vector.worldwide, math, [], onSourceFn);
    const out = app.calculate(
      { state: vector.code, residency: "part_year", stateSourceIncomeCents: vector.source },
      ratio,
    );
    const actual = {
      taxableIncomeCents: out.taxableIncomeCents,
      totalTaxCents: out.totalTaxCents,
      ostcEligibleTaxCents: out.ostcEligibleTaxCents ?? 0,
      absorbedRefundableCreditsCents: out.absorbedRefundableCreditsCents ?? 0,
      refundableCreditsCents: out.refundableCreditsCents ?? 0,
      outOfStateLossWarning: out.warnings.some((w) => w.code === "STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW") ? 1 : 0,
      worldwideLineCents: out.lines.find((row) => row.line === "Worldwide")?.amountCents,
      newbornLineCents: out.lines.find((row) => row.line === "4n")?.amountCents ?? 0,
    };
    for (const [key, value] of Object.entries(expected)) {
      if (actual[key] !== value) {
        throw new Error(`Part-year ratio ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`);
      }
    }
  } else {
    const app = proratedDeductionApportionment(
      {
        code: "VA",
        formName: "Form 760PY",
        totalIncomeCents: vector.totalIncome,
        deductionCents: vector.deduction,
        unproratedDeductionCents: vector.unproratedDeduction,
        taxBeforeCredits: (taxableCents) => math.applyRationalRate(taxableCents, BigInt(vector.rateMillionths), 1_000_000n),
        credits: { nonrefundableCents: vector.nonrefOrig, refundableCents: vector.refOrig },
        ...(vector.creditDen === undefined
          ? {}
          : {
              creditShare: () => ({ num: BigInt(vector.creditNum), den: BigInt(vector.creditDen) }),
              creditBasis: "the share of the year as a resident",
            }),
        lines: { income: "L1", deduction: "L2", taxable: "L3", tax: "L4" },
      },
      math,
    );
    const entry = vector.hasExplicitSource
      ? { state: "VA", residency: "part_year", stateSourceIncomeCents: vector.sourceIncome }
      : { state: "VA", residency: "part_year", apportionmentRatio: vector.num / vector.den };
    const out = app.calculate(entry, ratio);
    const incomeLine = out.lines.find((l) => l.line === "L1")?.amountCents ?? 0;
    const deductionLine = out.lines.find((l) => l.line === "L2")?.amountCents ?? 0;
    const creditsLine = out.lines.find((l) => l.line === "Credits")?.amountCents ?? 0;
    const actual = {
      incomeCents: incomeLine,
      deductionCents: deductionLine,
      taxableIncomeCents: out.taxableIncomeCents,
      nonrefundableCents: creditsLine,
      totalTaxCents: out.totalTaxCents,
      ostcEligibleTaxCents: out.ostcEligibleTaxCents ?? 0,
      refundableCreditsCents: out.refundableCreditsCents ?? 0,
      absorbedRefundableCreditsCents: out.absorbedRefundableCreditsCents ?? 0,
      hasCreditWarning: out.warnings.some((w) => w.code === "STATE_PART_YEAR_CREDIT_PRORATION") ? 1 : 0,
    };
    const basis = vector.creditDen === undefined ? "the income ratio" : "the share of the year as a resident";
    if (actual.hasCreditWarning === 1 && !out.warnings.some(({ message }) => message.includes(`prorated by ${basis};`))) {
      throw new Error(`Part-year credit warning does not name ${basis}: ${JSON.stringify(vector)}`);
    }
    for (const [key, value] of Object.entries(expected)) {
      if (actual[key] !== value) {
        throw new Error(`Part-year prorated ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`);
      }
    }
  }
  checked++;
}

console.log(checked);
