import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateForm461, mergeExcessBusinessLossIntoNolCarryforward } from "../../src/tax/form-461.ts";
import { calculateForm8396CurrentYear } from "../../src/tax/form-8396.ts";
import { individualBreakAmounts } from "../../src/tax/individual-breaks.ts";
import { coordinateSchedule8812WorksheetB } from "../../src/tax/schedule-8812-worksheet-b.ts";

function paramsFor(year, status) {
  return status === "qss" ? taxParamsFor(year, "mfj", true) : taxParamsFor(year, status);
}

export function runForm461(row) {
  const [schedC, schedF, schedEBus, schedETot, cap, busCap, mtm, f4797, preNol, postNol] = row.values;
  const params = paramsFor(row.year, row.status);
  const math = makeLineMath(row.mode);
  const evaluation = calculateForm461(
    { k1s: (row.k1s ?? []).map((k1) => ({ nonpassiveIncomeCents: 0, nonpassiveLossCents: 0, section179Cents: 0, ...k1 })) },
    params,
    {
      scheduleCNetProfitCents: schedC,
      scheduleFNetProfitCents: schedF,
      ...(row.omitScheduleEBusiness ? {} : { scheduleEBusinessNetCents: schedEBus }),
      ...(row.omitScheduleE ? {} : { scheduleECents: schedETot }),
      ...(row.omitCapital ? {} : { capitalCents: cap }),
      ...(row.omitBusinessCapital ? {} : { businessCapitalGainCents: busCap }),
      section475fTraderMtmOrdinaryCents: mtm,
      form4797OrdinaryCents: f4797,
    },
    math,
  );
  const r = evaluation.result;
  const baseCarryforward = row.omitCarryforward
    ? undefined
    : {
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
  const merged = mergeExcessBusinessLossIntoNolCarryforward(baseCarryforward, r.excessBusinessLossCents);
  return {
    line2Cents: r.worksheet.line2Cents,
    line3Cents: r.worksheet.line3Cents,
    line4Cents: r.worksheet.line4Cents,
    line5Cents: r.worksheet.line5Cents,
    line6Cents: r.worksheet.line6Cents,
    line8Cents: r.worksheet.line8Cents,
    line9Cents: r.worksheet.line9Cents,
    line10Cents: r.worksheet.line10Cents,
    line11Cents: r.worksheet.line11Cents,
    line12Cents: r.worksheet.line12Cents,
    line13Cents: r.worksheet.line13Cents,
    line14Cents: r.worksheet.line14Cents,
    line15Cents: r.worksheet.line15Cents,
    line16Cents: r.worksheet.line16Cents,
    thresholdCents: r.thresholdCents,
    scheduleCNetProfitCents: r.scheduleCNetProfitCents,
    scheduleFNetProfitCents: r.scheduleFNetProfitCents,
    scheduleENonpassiveK1Cents: r.scheduleENonpassiveK1Cents,
    scheduleERentalAndPassiveCents: r.scheduleERentalAndPassiveCents,
    scheduleEBusinessNetCents: r.scheduleEBusinessNetCents,
    section475fTraderMtmOrdinaryCents: r.section475fTraderMtmOrdinaryCents,
    traderMtmOrdinaryCents: r.traderMtmOrdinaryCents,
    form4797OrdinaryCents: r.form4797OrdinaryCents,
    form4797OtherOrdinaryCents: r.form4797OtherOrdinaryCents,
    netBusinessIncomeCents: r.netBusinessIncomeCents,
    netBusinessLossCents: r.netBusinessLossCents,
    excessBusinessLossCents: r.excessBusinessLossCents,
    addBackCents: r.addBackCents,
    schedule1Line8pCents: r.schedule1Line8pCents,
    nolCarryforwardCents: r.nolCarryforwardCents,
    carryforwardOutCents: r.carryforwardOutCents,
    required: r.required ? 1 : 0,
    mergedPost2017CarryforwardOutCents: merged?.post2017CarryforwardOutCents ?? null,
    mergedCarryforwardOutCents: merged?.carryforwardOutCents ?? null,
    merged: merged ?? null,
    warningCodes: evaluation.warnings.map((warning) => warning.code),
  };
}

const FORM_5695_FIELDS = {
  solarElectric: "solarElectricCostCents",
  solarWaterHeating: "solarWaterHeatingCostCents",
  smallWind: "smallWindEnergyCostCents",
  geothermalHeatPump: "geothermalHeatPumpCostCents",
  batteryStorage: "batteryStorageCostCents",
  fuelCell: "fuelCellCostCents",
  priorYearCarryforward: "priorYearCarryforwardCents",
};

function worksheetBInput(row) {
  const source = Array.isArray(row)
    ? {
        year: row[0], status: row[1], mode: row[2], children: row[3], others: row[4], wages: row[5],
        taxAvail: row[6], mPaid: row[7], mRate: row[8], adoptCf: row[9], solarCost: row[10],
      }
    : row;
  const { year, status, mode, children, others, wages, taxAvail, mPaid, mRate, adoptCf, solarCost } = source;
  const filingStatus = status === "qss" ? "mfj" : status;
  const childDep = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" };
  const otherDep = { qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" };
  const adoptChildren = Array.from({ length: source.adoptChildren ?? 0 }, (_, index) => ({
    id: `adopt-child-${index}`,
    specialNeedsFinalized: false,
    qualifiedExpensesCents: source.adoptChildExpensesCents ?? 0,
    priorYearExpensesCents: 0,
  }));
  const adoptCarryforwards = adoptCf > 0
    ? [{ originYear: year - 1, amountCents: adoptCf, fromPriorJointReturn: filingStatus === "mfj" }]
    : [];
  const adoptionCredit = source.adoptionEmpty
    ? { children: [], carryforwards: [] }
    : adoptChildren.length > 0 || adoptCarryforwards.length > 0
      ? { children: adoptChildren, carryforwards: adoptCarryforwards }
      : undefined;
  let form5695;
  if (source.form5695Zero) form5695 = {};
  else if (source.form5695Field) {
    const field = FORM_5695_FIELDS[source.form5695Field];
    if (!field) throw new RangeError(`unknown Form 5695 field ${source.form5695Field}`);
    form5695 = { [field]: source.form5695Amount ?? solarCost ?? 0 };
    if (source.form5695Field === "batteryStorage") form5695.batteryStorageAtLeast3Kwh = source.batteryEligible ?? true;
    if (source.form5695Field === "fuelCell") {
      form5695.fuelCellCapacityKw = source.fuelCellCapacityKw ?? 1000;
      form5695.fuelCellMainHomeInUs = true;
    }
  } else if ((solarCost ?? 0) > 0) {
    form5695 = { solarElectricCostCents: solarCost };
  }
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
    ...(mPaid > 0 && { form8396: { mortgageInterestPaidCents: mPaid, certificateCreditRatePercent: mRate, carryforwards: [] } }),
    ...(adoptionCredit !== undefined && { adoptionCredit }),
    ...(form5695 !== undefined && { form5695 }),
  });
  return { input, wages, taxAvail };
}

export function runWorksheetB(row) {
  const { input, wages, taxAvail } = worksheetBInput(row);
  const params = paramsFor(input.taxYear, input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse ? "qss" : input.filingStatus);
  const math = makeLineMath(input.roundingMode);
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
      ficaAdditionalMedicareWithheldCents: 0,
    },
    { form8396CurrentYear, section911MagiCents: wages, taxAfterForm5695PartIICents: taxAvail },
  );
  const { adoptionNonrefundableCreditCents } = individualBreakAmounts({ adoptionCredit });
  return {
    mortgageInterestCreditCents: form8396Eval?.result.creditCents ?? 0,
    adoptionTaxLimitCents: adoptionCredit?.taxLimitCents ?? null,
    adoptionNonrefundableCreditCents,
    form5695PartICreditCents: form5695PartIEval?.result.creditCents ?? 0,
    childTaxCreditAndOdcCents: dependentCredits.childTaxCreditAndOdcCents,
    additionalChildTaxCreditCents: dependentCredits.additionalChildTaxCreditCents,
  };
}
