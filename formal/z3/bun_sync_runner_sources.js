import { individualBreaksParamsFor } from "../../src/tax/core/individual-breaks-params.ts";

const statuses = ["single", "hoh", "mfj", "mfs"];
const byStatus = (row) => statuses.map((s) => row[s]);
const range = (r) => [r.startCents, r.endCents];
const ranges = (row) => byStatus(row).filter(Boolean).flatMap(range);

export function breakTables({ year }) {
  const p = individualBreaksParamsFor(year);
  const rules = byStatus(p.ira.byStatus);
  const b = p.form4562.bonusDepreciation;
  const e = p.form5695;
  const a = p.adoption;
  const v = p.form4562.irc280f;
  const t = p.seRetirement;
  return {
    caps: [p.educatorExpenseCapCents, p.qcdAnnualCapCents, p.studentLoanInterestMaxCents, p.saversContributionBaseCents],
    loan: ranges(p.studentLoanPhaseout),
    bond: ranges(p.form8815Phaseout),
    saver: byStatus(p.saversCredit).flatMap((r) => [r.fiftyPercentCents, r.twentyPercentCents, r.tenPercentCents]),
    adoption: [a.maxCreditCents, a.phaseoutStartCents, a.phaseoutEndCents, a.refundableCapCents, a.carryforwardYears],
    allowed: byStatus(p.adoptionAllowedByStatus),
    jointOrigin: byStatus(p.adoptionCarryforwardNeedsJointOriginByStatus),
    retirement: [
      t.section415cLimitCents, t.electiveDeferral402gCents, t.catchUp50PlusCents, t.superCatchUp60To63Cents,
      t.simpleIraDeferralCapCents, t.simpleIraCatchUp50PlusCents, t.simpleIraSuperCatchUp60To63Cents,
      t.simpleApplicableIraDeferralCapCents, t.simpleApplicableIraCatchUp50PlusCents, t.simpleApplicableIraSuperCatchUp60To63Cents,
      t.mandatoryRothCatchUpFicaThresholdCents,
    ],
    ira: [p.ira.contributionLimitCents, p.ira.catchUpLimitCents],
    rules: rules.map((r) => [
      ...range(r.coveredPhaseout),
      ...range(r.rothPhaseout),
      r.mfsLivedApartUsesSingleRules,
      r.allowsSpousalIra,
    ]),
    noncovered: rules.map((r) => r.nonCoveredSpouseCoveredPhaseout && range(r.nonCoveredSpouseCoveredPhaseout)),
    expense: byStatus(p.form4562.section179).map((r) => [r.dollarLimitCents, r.phaseoutThresholdCents, r.allocationSharePercent]),
    bonus: [b.defaultRatePercent, b.preJan20RatePercent ?? null],
    vehicle: [
      v.heavySuvSection179CapCents, v.passengerAutoYear1WithBonusCents, v.passengerAutoYear1WithoutBonusCents,
      v.passengerAutoYear2Cents, v.passengerAutoYear3Cents, v.passengerAutoYear4PlusCents,
    ],
    energy: [
      e.partIPropertyActive,
      e.partICarryforwardAllowed,
      e.partIRatePercent,
      e.batteryStorageEligible,
      e.batteryStorageMinKwh,
      e.partIIActive,
      e.partIIRatePercent,
      e.fuelCellCapPerHalfKwCents, e.generalAnnualCapCents, e.exteriorDoorPerDoorCapCents, e.exteriorDoorsMaxCapCents,
      e.windowsAndSkylightsCapCents, e.homeEnergyAuditCapCents, e.residentialEnergyPropertyItemCapCents,
      e.furnaceOrBoilerCapCents, e.heatPumpAndBiomassAnnualCapCents,
    ],
  };
}
