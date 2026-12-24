import { individualBreaksParamsFor } from "../../src/tax/core/individual-breaks-params.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { FORM_1099Q_ROTH_LIFETIME_CAP_CENTS } from "../../src/tax/form-1099q.ts";

const YEARS = [2022, 2023, 2024, 2025, 2026];
const FILING_STATUSES = ["single", "mfj", "hoh", "mfs"];

const manifest = {};

for (const year of YEARS) {
  const breaks = individualBreaksParamsFor(year);
  const yearEntry = {};
  for (const status of FILING_STATUSES) {
    const params = taxParamsFor(year, status);
    const iraRaw = breaks.ira.byStatus[status];
    const iraSingle = breaks.ira.byStatus.single;
    const f8815 = breaks.form8815Phaseout[status];
    const sl = breaks.studentLoanPhaseout[status];
    yearEntry[status] = {
      taxYear: year,
      filingStatus: status,
      includesSpouseWages: params.includesSpouseWages,
      oasdiWageBaseCents: params.federal.oasdiWageBaseCents,
      form8396HighRateCapCents: params.federal.form8396HighRateCapCents,
      homeSale: {
        maxCents: params.federal.homeSaleExclusionMaxCents,
        singleCapCents: params.federal.homeSaleExclusionSingleCapCents,
        jointCapCents: params.federal.homeSaleExclusionJointCapCents,
        survivingSpouseEligible: params.federal.homeSaleExclusionSurvivingSpouseEligible,
      },
      scheduleR: {
        initialCents: params.federal.scheduleR.initialCents,
        bothInitialCents: params.federal.scheduleR.bothInitialCents,
        agiLimitCents: params.federal.scheduleR.agiLimitCents,
        requiresLivingApart: params.federal.scheduleR.requiresLivingApart,
      },
      form5695: {
        partIPropertyActive: breaks.form5695.partIPropertyActive,
        partICarryforwardAllowed: breaks.form5695.partICarryforwardAllowed,
        partIRatePercent: breaks.form5695.partIRatePercent,
        batteryStorageEligible: breaks.form5695.batteryStorageEligible,
        fuelCellCapPerHalfKwCents: breaks.form5695.fuelCellCapPerHalfKwCents,
        partIIActive: breaks.form5695.partIIActive,
        partIIRegime: breaks.form5695.partIIRegime,
        partIIRatePercent: breaks.form5695.partIIRatePercent,
        generalAnnualCapCents: breaks.form5695.generalAnnualCapCents,
        exteriorDoorPerDoorCapCents: breaks.form5695.exteriorDoorPerDoorCapCents,
        exteriorDoorsMaxCapCents: breaks.form5695.exteriorDoorsMaxCapCents,
        windowsAndSkylightsCapCents: breaks.form5695.windowsAndSkylightsCapCents,
        heatPumpAndBiomassAnnualCapCents: breaks.form5695.heatPumpAndBiomassAnnualCapCents,
      },
      ira: {
        contributionLimitCents: breaks.ira.contributionLimitCents,
        catchUpLimitCents: breaks.ira.catchUpLimitCents,
        coveredStartCents: iraRaw.coveredPhaseout.startCents,
        coveredEndCents: iraRaw.coveredPhaseout.endCents,
        nonCoveredStartCents: iraRaw.nonCoveredSpouseCoveredPhaseout?.startCents ?? null,
        nonCoveredEndCents: iraRaw.nonCoveredSpouseCoveredPhaseout?.endCents ?? null,
        singleCoveredStartCents: iraSingle.coveredPhaseout.startCents,
        singleCoveredEndCents: iraSingle.coveredPhaseout.endCents,
        mfsLivedApartUsesSingleRules: iraRaw.mfsLivedApartUsesSingleRules,
        allowsSpousalIra: iraRaw.allowsSpousalIra && params.includesSpouseWages,
      },
      seRetirement: {
        section415cLimitCents: breaks.seRetirement.section415cLimitCents,
        electiveDeferral402gCents: breaks.seRetirement.electiveDeferral402gCents,
        catchUp50PlusCents: breaks.seRetirement.catchUp50PlusCents,
        superCatchUp60To63Cents: breaks.seRetirement.superCatchUp60To63Cents,
      },
      qcdAnnualCapCents: breaks.qcdAnnualCapCents,
      form8815: {
        eligible: f8815 !== null,
        startCents: f8815?.startCents ?? 0,
        endCents: f8815?.endCents ?? 0,
      },
      educatorExpenseCapCents: breaks.educatorExpenseCapCents,
      studentLoan: {
        interestMaxCents: breaks.studentLoanInterestMaxCents,
        eligible: sl !== null,
        startCents: sl?.startCents ?? 0,
        endCents: sl?.endCents ?? 0,
      },
      saltDefaultCapCents: year <= 2025 ? (status === "mfs" ? 500_000 : 1_000_000) : null,
      form1099q: {
        rothAnnualCapCents: breaks.ira.contributionLimitCents,
        rothLifetimeCapCents: FORM_1099Q_ROTH_LIFETIME_CAP_CENTS,
        rothRolloverYearEligible: year >= 2024,
      },
      qsbs: {
        preObbbaDollarCapCents: status === "mfs" ? 500_000_000 : 1_000_000_000,
        postObbbaDollarCapCents: status === "mfs" ? 750_000_000 : 1_500_000_000,
      },
    };
  }
  manifest[String(year)] = yearEntry;
}

console.log(JSON.stringify(manifest));
