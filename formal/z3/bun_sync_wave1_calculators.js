import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateForm461, mergeExcessBusinessLossIntoNolCarryforward } from "../../src/tax/form-461.ts";
import { calculateForm8396CurrentYear } from "../../src/tax/form-8396.ts";
import { individualBreakAmounts } from "../../src/tax/individual-breaks.ts";
import { allocateCentsByBigIntWeights } from "../../src/tax/qbi-shared-deductions.ts";
import { coordinateSchedule8812WorksheetB } from "../../src/tax/schedule-8812-worksheet-b.ts";

function paramsFor(year, status) {
  return status === "qss" ? taxParamsFor(year, "mfj", true) : taxParamsFor(year, status);
}

function runForm461({ year, status, mode, values }) {
  const [schedC, schedF, schedEBus, schedETot, cap, busCap, mtm, f4797, preNol, postNol] = values;
  const params = paramsFor(year, status);
  const math = makeLineMath(mode);
  const evaluation = calculateForm461(
    { k1s: [] },
    params,
    {
      scheduleCNetProfitCents: schedC,
      scheduleFNetProfitCents: schedF,
      scheduleEBusinessNetCents: schedEBus,
      scheduleECents: schedETot,
      capitalCents: cap,
      businessCapitalGainCents: busCap,
      section475fTraderMtmOrdinaryCents: mtm,
      form4797OrdinaryCents: f4797,
    },
    math,
  );
  const baseCarryforward = {
    pre2018CarryforwardInCents: preNol,
    post2017CarryforwardInCents: postNol,
    totalCarryforwardInCents: preNol + postNol,
    taxableIncomeBeforeNolCents: 0,
    post2017LimitCents: 0,
    pre2018AllowedCents: 0,
    post2017AllowedCents: 0,
    allowedDeductionCents: 0,
    schedule1Line8aCents: 0,
    pre2018CarryforwardOutCents: preNol,
    post2017CarryforwardOutCents: postNol,
    carryforwardOutCents: preNol + postNol,
  };
  const merged = mergeExcessBusinessLossIntoNolCarryforward(baseCarryforward, evaluation.result.excessBusinessLossCents);
  const r = evaluation.result;
  return {
    line9Cents: r.worksheet.line9Cents,
    line12Cents: r.worksheet.line12Cents,
    line13Cents: r.worksheet.line13Cents,
    line14Cents: r.worksheet.line14Cents,
    line15Cents: r.worksheet.line15Cents,
    line16Cents: r.worksheet.line16Cents,
    netBusinessIncomeCents: r.netBusinessIncomeCents,
    netBusinessLossCents: r.netBusinessLossCents,
    excessBusinessLossCents: r.excessBusinessLossCents,
    required: r.required ? 1 : 0,
    mergedPost2017CarryforwardOutCents: merged.post2017CarryforwardOutCents,
    mergedCarryforwardOutCents: merged.carryforwardOutCents,
  };
}

function runWorksheetB({ params: row }) {
  const [year, status, mode, children, others, wages, taxAvail, mPaid, mRate, adoptCf, solarCost] = row;
  const params = paramsFor(year, status);
  const math = makeLineMath(mode);
  const filingStatus = status === "qss" ? "mfj" : status;
  const childDep = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" };
  const otherDep = { qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" };
  const input = TaxReturnInputSchema.parse({
    taxYear: year,
    filingStatus,
    ...(status === "qss" && { qualifyingSurvivingSpouse: true }),
    roundingMode: mode,
    state: "none",
    federalDependentCredits: {
      primaryTin: "work_ssn",
      spouseTin: "work_ssn",
      specialSituations: false,
      dependents: [...Array(children).fill(childDep), ...Array(others).fill(otherDep)],
    },
    ...(mPaid > 0 && {
      form8396: { mortgageInterestPaidCents: mPaid, certificateCreditRatePercent: mRate, carryforwards: [] },
    }),
    ...(adoptCf > 0 && {
      adoptionCredit: {
        children: [],
        carryforwards: [{ originYear: year - 1, amountCents: adoptCf, fromPriorJointReturn: filingStatus === "mfj" }],
      },
    }),
    ...(solarCost > 0 && { form5695: { solarElectricCostCents: solarCost } }),
  });
  const form8396CurrentYear = calculateForm8396CurrentYear(input.form8396, params, math);
  const { dependentCredits, form8396Eval, adoptionCredit, form5695PartIEval } = coordinateSchedule8812WorksheetB(
    input,
    params,
    math,
    {
      agiCents: wages,
      taxAfterForeignCreditCents: taxAvail,
      foreignTaxCreditRequiresForm1116: false,
      wagesCents: wages,
      scheduleCNetProfitCents: 0,
      deductibleHalfSeTaxCents: 0,
      earnedIncomeCreditCents: 0,
      excessSocialSecurityCreditCents: 0,
      additionalMedicareWageTaxCents: 0,
      additionalMedicareSeTaxCents: 0,
      additionalMedicareWithheldCents: 0,
    },
    { form8396CurrentYear, section911MagiCents: wages, taxAfterForm5695PartIICents: taxAvail },
  );
  const { adoptionNonrefundableCreditCents } = individualBreakAmounts({ adoptionCredit });
  return {
    mortgageInterestCreditCents: form8396Eval?.result.creditCents ?? 0,
    adoptionNonrefundableCreditCents,
    form5695PartICreditCents: form5695PartIEval?.result.creditCents ?? 0,
    childTaxCreditAndOdcCents: dependentCredits.childTaxCreditAndOdcCents,
    additionalChildTaxCreditCents: dependentCredits.additionalChildTaxCreditCents,
  };
}

const cases = await Bun.stdin.json();
for (const row of cases) {
  if (row.kind === "qbi_hamilton") {
    const got = allocateCentsByBigIntWeights(row.total, row.weights, row.unit);
    if (JSON.stringify(got) !== JSON.stringify(row.expected.shares)) {
      throw new Error(`qbi_hamilton ${JSON.stringify(row)}: got ${JSON.stringify(got)}`);
    }
    continue;
  }
  const actual = row.kind === "form461" ? runForm461(row) : runWorksheetB(row);
  for (const [key, expected] of Object.entries(row.expected)) {
    if (actual[key] !== expected) {
      throw new Error(`${row.kind} ${JSON.stringify(row)}: ${key} got ${actual[key]} expected ${expected}`);
    }
  }
}
console.log(cases.length);
