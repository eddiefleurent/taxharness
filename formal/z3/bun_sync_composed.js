import { calculateReturn } from "../../src/tax/engine.ts";

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function check(row, index) {
  const label = `Composed parity row ${index}`;
  if (!object(row) || typeof row.name !== "string" || !row.name.trim() || !object(row.input) || !object(row.expected)) {
    throw new Error(`${label}: expected {name, input, expected}`);
  }
  const name = `${label} (${row.name})`;
  const checks = Object.entries(row.expected);
  if (checks.length === 0) throw new Error(`${name}: no comparisons`);

  let result;
  try {
    result = calculateReturn(row.input);
  } catch (error) {
    throw new Error(`${name}: calculateReturn failed`, { cause: error });
  }

  let baseline;
  if (row.baselineInput !== undefined) baseline = calculateReturn(row.baselineInput);

  for (const [path, expected] of checks) {
    if (typeof expected !== "boolean" && !Number.isSafeInteger(expected)) {
      throw new Error(`${name}: ${path} must expect a safe integer or boolean`);
    }
    const keys = path.split(".");
    if (keys.some((key) => key.length === 0)) throw new Error(`${name}: invalid path ${path}`);
    let actual = result;
    for (const key of keys) {
      if (actual === null || typeof actual !== "object" || !Object.hasOwn(actual, key)) {
        throw new Error(`${name}: missing result path ${path}; expected ${expected}`);
      }
      actual = actual[key];
    }
    if (baseline !== undefined) actual -= keys.reduce((node, key) => node[key], baseline);
    if (actual !== expected) throw new Error(`${name}: ${path}: expected ${expected}, got ${String(actual)}`);
  }
}

const rows = await Bun.stdin.json();
if (!Array.isArray(rows) || rows.length === 0) throw new Error("Composed parity expected a nonempty JSON array");
rows.forEach(check);
const marketplaceBase = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
};
const marketplaceMonths = Array.from({ length: 6 }, (_, i) => ({
  month: i + 1,
  enrollmentPremiumsCents: 50_000,
  slcspCents: 45_000,
  aptcCents: 28_000,
}));
check({
  name: "Form 1095-A advances flow through Form 8962 to total tax",
  input: { ...marketplaceBase, form1095As: [{ id: "policy", months: marketplaceMonths }], form8962: { months: [] } },
  baselineInput: marketplaceBase,
  expected: { "federal.excessAptcRepaymentCents": 168_000, "federal.totalTaxCents": 168_000 },
}, rows.length);
const terrSalt = calculateReturn({
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "cents",
  w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 50_000_000, box2FedWithheldCents: 0 }],
  federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: 5_000_000 },
  scheduleA: { stateAndLocalTaxesCents: 4_000_000, mortgageInterestCents: 2_000_000 },
});
if (terrSalt.federal.scheduleA?.saltMagiCents !== 55_000_000 || terrSalt.federal.scheduleA?.saltLimitCents !== 2_500_000) {
  throw new Error(`Composed territory SALT parity failed: ${JSON.stringify(terrSalt.federal.scheduleA)}`);
}
const amtRefund = calculateReturn({
  taxYear: 2025,
  filingStatus: "mfj",
  state: "none",
  roundingMode: "cents",
  isoBargainElementCents: 15_000_000,
  w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 25_000_000, box2FedWithheldCents: 0 }],
  form1099Gs: [{ id: "g", box2StateLocalRefundCents: 400_000 }],
  priorYearStateRefundWorksheet: {
    itemizedDeductions: true,
    saltPaidCents: 900_000,
    itemizedExcessOverStandardCents: 900_000,
    saltCapCents: 1_000_000,
  },
  scheduleA: { stateAndLocalTaxesCents: 500_000, mortgageInterestCents: 4_000_000 },
});
if (
  amtRefund.federal.agiCents !== 25_400_000 ||
  amtRefund.federal.form6251?.amtiCents !== 36_000_000 ||
  amtRefund.federal.form6251?.tentativeMinimumTaxCents !== 5_798_000
) {
  throw new Error(`Composed Form 6251 line 2b refund handoff failed: ${JSON.stringify(amtRefund.federal.form6251)}`);
}
const dcChildless = (earnedIncomeCredit) =>
  calculateReturn({
    taxYear: 2025,
    filingStatus: "single",
    state: "DC",
    primaryAge: 30,
    roundingMode: "wholeDollar",
    w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 2_000_000, box2FedWithheldCents: 0 }],
    ...(earnedIncomeCredit && { earnedIncomeCredit }),
  });
const dcCreditCents = (result) => (result.state.refundableCreditsCents ?? 0) - result.state.totalTaxCents;
const dcGainCents =
  dcCreditCents(
    dcChildless({ qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true }),
  ) - dcCreditCents(dcChildless());
if (dcGainCents !== 64_900) {
  throw new Error(`Composed federal earned income handoff to the DC childless credit failed: ${dcGainCents}`);
}
const lossEvent = (isQualifiedDisasterLoss, basisCents) => ({
  isQualifiedDisasterLoss,
  properties: [{ costOrAdjustedBasisCents: basisCents, fmvBeforeCents: 50_000_000 }],
});
const casualty = calculateReturn({
  taxYear: 2025,
  filingStatus: "single",
  state: "GA",
  primaryAge: 45,
  roundingMode: "wholeDollar",
  w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 }],
  form4684: {
    sectionAEvents: [lossEvent(true, 550_000), lossEvent(false, 2_610_000)],
    sectionBEvents: [{ costOrAdjustedBasisCents: 400_000 }],
  },
});
const { qualifiedDisasterLossCents, casualtyLossBeforeFloorCents, casualtyAndTheftLossCents } = casualty.federal.stateScheduleA ?? {};
if (
  casualty.federal.deductionCents !== 2_700_000 ||
  qualifiedDisasterLossCents !== 500_000 ||
  casualtyLossBeforeFloorCents !== 2_600_000 ||
  casualtyAndTheftLossCents !== 2_700_000 ||
  casualty.state.taxableIncomeCents !== 5_300_000
) {
  throw new Error(`Composed casualty loss handoff to state itemized deductions failed: ${JSON.stringify(casualty.federal.stateScheduleA)}`);
}
const neKiddieCap = calculateReturn({
  taxYear: 2025,
  filingStatus: "single",
  state: "NE",
  primaryAge: 16,
  primaryClaimable: true,
  roundingMode: "cents",
  form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 1_500_000 }],
  form8615: { parentFilingStatus: "single", parentTaxableIncomeCents: 30_000_000 },
});
if (neKiddieCap.federal.incomeTaxCents <= 0 || neKiddieCap.state.totalTaxCents > neKiddieCap.federal.incomeTaxCents) {
  throw new Error(`Composed Form 8615 Line 16 handoff to NE failed: ${neKiddieCap.federal.incomeTaxCents} vs ${neKiddieCap.state.totalTaxCents}`);
}
const neRothExcessCap = calculateReturn({
  taxYear: 2025,
  filingStatus: "single",
  state: "NE",
  primaryAge: 42,
  roundingMode: "cents",
  w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 1_570_000, box2FedWithheldCents: 0 }],
  form5329: { primaryRothIraExcess: { currentYearExcessOverrideCents: 50_000, yearEndRothIraValueCents: 500_000 } },
});
if (neRothExcessCap.federal.incomeTaxCents !== 0 || neRothExcessCap.state.totalTaxCents !== 3_000) {
  throw new Error(`Composed Form 5329 Part IV handoff to NE failed: ${neRothExcessCap.state.totalTaxCents}`);
}
const niitAnnuity = calculateReturn({
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "cents",
  w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 30_000_000, box2FedWithheldCents: 0 }],
  form1099Rs: [{ id: "r", payer: "Annuity", owner: "primary", box1GrossDistributionCents: 5_000_000, box2aTaxableAmountCents: 5_000_000, box7DistributionCode: "D", iraSepSimple: false }],
});
if (niitAnnuity.federal.niitCents !== 190_000) {
  throw new Error(`Composed Form 8960 Line 3 annuity handoff failed: ${niitAnnuity.federal.niitCents}`);
}
const niitForm4797 = calculateReturn({
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "cents",
  w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 30_000_000, box2FedWithheldCents: 0 }],
  form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 10_000_000 }],
  form4797Section1231GainCents: -5_000_000,
});
if (
  niitForm4797.federal.niitCents !== 190_000 ||
  !niitForm4797.warnings.some((w) => w.code === "NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW") ||
  niitForm4797.invariants.length !== 0
) {
  throw new Error(`Composed Form 8960 Line 5a Form 4797 handoff failed: ${niitForm4797.federal.niitCents}`);
}
const q1099Base = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  primaryAge: 55,
  roundingMode: "cents",
  form1099Qs: [{ id: "q", box1GrossDistributionCents: 800_000, box2EarningsCents: 300_000, box3BasisCents: 500_000, rothRolloverCents: 800_000 }],
};
const q1099CatchUp = calculateReturn({
  ...q1099Base,
  w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
});
const q1099NoComp = calculateReturn(q1099Base);
if (
  q1099CatchUp.federal.agiCents !== 5_000_000 ||
  q1099CatchUp.federal.form1099Q?.totalTaxableEarningsCents !== 0 ||
  q1099CatchUp.federal.form1099Q?.totalAdditionalTaxCents !== 0 ||
  q1099CatchUp.federal.otherTaxesCents !== 0 ||
  q1099NoComp.federal.agiCents !== 300_000 ||
  q1099NoComp.federal.form1099Q?.totalTaxableEarningsCents !== 300_000 ||
  q1099NoComp.federal.form1099Q?.totalAdditionalTaxCents !== 30_000 ||
  q1099NoComp.federal.otherTaxesCents !== 30_000 ||
  !q1099NoComp.warnings.some((w) => w.code === "FORM_1099Q_ROTH_ROLLOVER_CAPPED")
) {
  throw new Error(
    `Composed Form 1099-Q Schedule 1/2 rollover cap reuse failed: ${JSON.stringify([q1099CatchUp.federal.form1099Q, q1099NoComp.federal.form1099Q])}`,
  );
}
console.log(rows.length);
