import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import * as stateMath from "../../src/tax/states/brackets.ts";
import {
  applyMillionths,
  computeBracketTaxCents,
  computeFlatTaxCents,
  computeScheduledTaxCents,
  federalSaltCapCents,
  scaledBrackets,
} from "../../src/tax/states/brackets.ts";

function payment(row, math) {
  const { paid, tax, credit, estimated, local, added, applied, eligible, absorbed, ptet, named } = row;
  const input = TaxReturnInputSchema.parse({ state: "OR", filingStatus: "single", taxYear: 2025, roundingMode: row.mode });
  input.stateEstimatedPaymentsCents = { OR: estimated };
  input.w2s = paid ? [{ state: "OR", box17StateWithheldCents: paid }, { state: "CA", box17StateWithheldCents: 100 }] : [];
  const { state, nc, ...rest } = stateMath.buildCalculatedStateResult(input, math, {
    code: "OR", formName: "OR-40", taxableIncomeCents: 10000, totalTaxCents: tax, lines: [],
    localTaxCents: local, localWithholdingCents: local, additionalWithholdingCents: added,
    appliedCreditsCents: applied, ostcEligibleTaxCents: eligible, absorbedRefundableCreditsCents: absorbed,
    ptetCreditEligibleTaxCents: ptet, refundableCreditsCents: credit || undefined,
    stateNamedPaymentLines: named ? { withholding: "W", owed: "D", refund: "R" } : undefined,
    warnings: named ? [{ code: "STATE_PTET_REVIEW", message: "Review" }] : undefined,
  });
  const { code, name, status, formName, taxableIncomeCents, lines, warnings, ...values } = state;
  return { ...rest, state: { ...values, lines: lines.map((l) => [l.line, l.label, l.amountCents]), warnings: warnings.map((w) => w.code) } };
}

function facts(row, math) {
  const input = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: row.status, roundingMode: row.mode });
  const family = { ...input, primaryAge: row.age, federalDependentCredits: row.status === "mfj" ?
    { dependents: [true, false, false].map((qualifyingChildUnder17) => ({ qualifyingChildUnder17 })) } : undefined };
  const schedule = stateMath.taxSchedule([1], [10, 20], [1]);
  return {
    treasury: stateMath.treasuryInterestCents({ form1099Ints: [{ box1InterestCents: 49, box3UsTreasuryInterestCents: 111 }] }, math),
    gain: stateMath.positiveNetLongTermGainCents({ netLongTermGainLossCents: row.gain, combinedCapitalGainLossCents: row.combined }),
    basic: stateMath.federalBasicStandardDeductionCents({ taxYear: 2025 }),
    standard: stateMath.federalStandardDeductionCents({ ...input, filingStatus: row.status === "mfs" ? "mfs" : "single", spouseItemizes: true }, { eicEarnedIncomeCents: 0 }),
    seniors: stateMath.seniorCount(family), filers: stateMath.filerCount(family), children: stateMath.qualifyingChildUnder17Count(family),
    dependents: stateMath.dependentCount(family), exemptions: stateMath.exemptionCount(family),
    taxable: stateMath.taxableAfter(row.tax, row.credit), split: stateMath.splitRefundableCredits(row.tax, row.credit),
    bases: schedule.map((b) => b.baseTaxCents), edge: schedule[0].upToCents,
    salt: federalSaltCapCents({ ...input, filingStatus: "single" }, 1000000, math),
  };
}

function fica(row, math) {
  const w2s = [
    { owner: "primary", box1WagesCents: 5000000, box3SsWagesCents: row.box3, box5MedicareWagesCents: row.box5 ?? undefined,
      socialSecurityTaxWithheldCents: row.ss, box6MedicareWithheldCents: row.med },
    { owner: "spouse", box1WagesCents: 1000000, box3SsWagesCents: 0, socialSecurityTaxWithheldCents: 0, box6MedicareWithheldCents: 0 },
  ];
  return { fica: stateMath.stateFicaDeductionCents({ taxYear: 2025, filingStatus: "mfj", w2s }, math, { perAdultCapCents: row.cap ?? undefined }) };
}

export function evalStateBracketsRow(vector) {
  if (vector.kind === "payment") return payment(vector, makeLineMath(vector.mode));
  if (vector.kind === "facts") return facts(vector, makeLineMath(vector.mode));
  if (vector.kind === "fica") return fica(vector, makeLineMath(vector.mode));
  const brackets = [
    { upToCents: vector.e1, rateMillionths: vector.r1 },
    { upToCents: vector.e2, rateMillionths: vector.r2 },
    { upToCents: Number.POSITIVE_INFINITY, rateMillionths: vector.r3 },
  ];
  const bands = [
    { upToCents: vector.e1, rateMillionths: vector.r1, baseTaxCents: vector.b1 },
    { upToCents: vector.e2, rateMillionths: vector.r2, baseTaxCents: vector.b2 },
    { upToCents: Number.POSITIVE_INFINITY, rateMillionths: vector.r3, baseTaxCents: vector.b3 },
  ];
  const scaled = scaledBrackets(brackets, vector.scaleNum, vector.scaleDen);
  const actual = {
    bracketTaxCents: computeBracketTaxCents(vector.income, brackets, vector.mode),
    scheduledTaxCents: computeScheduledTaxCents(vector.income, bands),
    scaledEdge1: scaled[0]?.upToCents,
    scaledEdge2: scaled[1]?.upToCents,
  };
  if (vector.mode === "cents" || vector.mode === "wholeDollar") {
    actual.flatTaxCents = computeFlatTaxCents(vector.income, vector.r1, vector.mode);
    actual.appliedMillionths = applyMillionths(vector.income, vector.r1, makeLineMath(vector.mode));
  }
  return { ...actual, unbounded: Number(scaled[2]?.upToCents === Number.POSITIVE_INFINITY) };
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  const actualRows = rows.map(({ vector }) => evalStateBracketsRow(vector));
  const saltCapParsed = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: 5_000_000 },
    scheduleA: { stateAndLocalTaxesCents: 4_000_000 },
  });
  const saltCapActual = federalSaltCapCents(saltCapParsed, 50_000_000, makeLineMath("cents"));
  console.log(JSON.stringify({ rows: actualRows, saltCapActual }));
}
