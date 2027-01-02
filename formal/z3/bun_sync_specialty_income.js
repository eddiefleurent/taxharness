import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { ScheduleAInputSchema } from "../../src/tax/core/schemas.js";
import { calculateScheduleF } from "../../src/tax/farm-schedule.js";
import {
  applyIrc280fPassengerAutoCap,
  applyIrc280fVehiclePreRules,
  expandCostSegregationAssets,
} from "../../src/tax/form-4562-vehicles-costseg.js";
import { calculateForm4684 } from "../../src/tax/form-4684.js";
import { calculateAcceleratedDeathBenefits, calculateScheduleAMedicalAdditions } from "../../src/tax/health-exclusions.js";
import { calculateInvoluntaryConversion } from "../../src/tax/involuntary-conversion.js";
import { calculatePublicSafety402l, evaluateClergyTax } from "../../src/tax/occupation-rules.js";
import { calculateOilGasBreaks } from "../../src/tax/oil-gas-breaks.js";
import { applyOpportunityZones } from "../../src/tax/opportunity-zones.js";

const cases = JSON.parse(await Bun.stdin.text());

function assertEq(idx, kind, key, got, exp) {
  if (got !== exp) {
    throw new RangeError(`specialty income case #${idx} (${kind}) ${key}: got ${got}, expected ${exp}`);
  }
}

for (let i = 0; i < cases.length; i += 1) {
  const c = cases[i];
  const math = makeLineMath(c.mode);
  const p2025 = taxParamsFor(2025, "single");
  const v = c.values;
  const e = c.expected;

  if (c.kind === "form4684") {
    const [basis, ins, fb, fa, agi, isFed, isQual, bizBasis, bizIns, profitMot] = v;
    const ev = calculateForm4684(
      {
        irc139DisasterReliefCents: 0,
        sectionAEvents: [
          {
            federallyDeclaredDisaster: isFed,
            isQualifiedDisasterLoss: isQual,
            electPriorYear165i: false,
            irc139ReliefCents: 0,
            insuranceIncludesIrc139Relief: false,
            properties: [
              {
                costOrAdjustedBasisCents: basis,
                insuranceOrReimbursementCents: ins,
                fmvBeforeCents: fb,
                fmvAfterCents: fa,
              },
            ],
          },
        ],
        sectionBEvents: [
          {
            holdingPeriod: "short",
            propertyCategory: "business",
            profitMotivated: profitMot,
            isTotalLossOrTheft: true,
            costOrAdjustedBasisCents: bizBasis,
            insuranceOrReimbursementCents: bizIns,
            fmvBeforeCents: bizBasis,
            fmvAfterCents: 0,
          },
        ],
      },
      agi,
      p2025,
      math,
    );
    const r = ev.result;
    assertEq(i, c.kind, "line4GainCents", r.sectionAEvents[0].properties[0].line4GainCents, e.line4GainCents);
    assertEq(i, c.kind, "line9LossCents", r.sectionAEvents[0].properties[0].line9LossCents, e.line9LossCents);
    assertEq(i, c.kind, "line12NetEventLossCents", r.sectionAEvents[0].line12NetEventLossCents, e.line12NetEventLossCents);
    assertEq(i, c.kind, "line15NetPersonalGainCents", r.line15NetPersonalGainCents, e.line15NetPersonalGainCents);
    assertEq(i, c.kind, "netQualifiedDisasterLossCents", r.netQualifiedDisasterLossCents, e.netQualifiedDisasterLossCents);
    assertEq(i, c.kind, "line17AgiFloorCents", r.line17AgiFloorCents, e.line17AgiFloorCents);
    assertEq(i, c.kind, "scheduleALine15CasualtyLossCents", r.scheduleALine15CasualtyLossCents, e.scheduleALine15CasualtyLossCents);
    assertEq(i, c.kind, "sectionBShortTermBusinessLossCents", r.sectionBShortTermBusinessLossCents, e.sectionBShortTermBusinessLossCents);
    assertEq(i, c.kind, "sectionBLine31NetShortTermCents", r.sectionBLine31NetShortTermCents, e.sectionBLine31NetShortTermCents);
  } else if (c.kind === "occupation") {
    const [prem1, tax1, prem2, tax2, allow, exp, fmv, form4361] = v;
    const ps = calculatePublicSafety402l(
      [
        { id: "r1", owner: "primary", iraSepSimple: false, isRothConversion: false, box7DistributionCode: "7", retiredPublicSafetyOfficer: true, publicSafetyHealthInsurancePremiumsCents: prem1 },
        { id: "r2", owner: "primary", iraSepSimple: false, isRothConversion: false, box7DistributionCode: "7", retiredPublicSafetyOfficer: true, publicSafetyHealthInsurancePremiumsCents: prem2 },
      ],
      false,
      math,
      (f) => (f.id === "r1" ? tax1 : tax2),
    );
    const cl = evaluateClergyTax(
      { owner: "primary", housingAllowanceCents: allow, housingExpensesCents: exp, fairRentalValueCents: fmv, form4361Approved: form4361 },
      false,
      math,
    );
    assertEq(i, c.kind, "publicSafetyExcludedCents", ps.result?.totalExcludedCents ?? 0, e.publicSafetyExcludedCents);
    assertEq(i, c.kind, "incomeTaxExcludedHousingCents", cl.result.incomeTaxExcludedHousingCents, e.incomeTaxExcludedHousingCents);
    assertEq(i, c.kind, "taxableExcessHousingAllowanceCents", cl.result.taxableExcessHousingAllowanceCents, e.taxableExcessHousingAllowanceCents);
    assertEq(i, c.kind, "seHousingAllowanceIncludedCents", cl.result.seHousingAllowanceIncludedCents, e.seHousingAllowanceIncludedCents);
  } else if (c.kind === "farm") {
    const [gross, consEntered, priorCons, otherExp, electedFarm, electedCap] = v;
    const sf = calculateScheduleF(
      {
        owner: "primary",
        accountingMethod: "cash",
        materialParticipation: true,
        allInvestmentAtRisk: true,
        livestockResaleSalesCents: 0,
        livestockResaleCostCents: 0,
        raisedProductsSalesCents: gross,
        cooperativeDistributionsCents: 0,
        agProgramPaymentsCents: 0,
        otherFarmIncomeCents: 0,
        conservationExpensesCents: consEntered,
        priorConservationCarryforwardCents: priorCons,
        otherFarmExpensesCents: otherExp,
      },
      false,
      math,
    );
    assertEq(i, c.kind, "conservationCapCents", sf.result.conservationCapCents, e.conservationCapCents);
    assertEq(i, c.kind, "line12ConservationDeductionCents", sf.result.line12ConservationDeductionCents, e.line12ConservationDeductionCents);
    assertEq(i, c.kind, "conservationCarryforwardOutCents", sf.result.conservationCarryforwardOutCents, e.conservationCarryforwardOutCents);
    assertEq(i, c.kind, "line34NetFarmProfitCents", sf.result.line34NetFarmProfitCents, e.line34NetFarmProfitCents);
    const oneThird = math.roundRational(BigInt(math.line(electedFarm)), 3n);
    const oneThirdCap = math.roundRational(BigInt(Math.min(math.line(electedFarm), math.line(electedCap))), 3n);
    assertEq(i, c.kind, "oneThirdElectedCents", oneThird, e.oneThirdElectedCents);
    assertEq(i, c.kind, "oneThirdElectedCapitalGainCents", oneThirdCap, e.oneThirdElectedCapitalGainCents);
  } else if (c.kind === "oilGas") {
    const [g1, o1, i1, c1, amort1, g2, o2, c2, taxBase] = v;
    const og = calculateOilGasBreaks(
      {
        taxableIncomeBeforeDepletionOverrideCents: taxBase,
        properties: [
          {
            propertyName: "P1",
            isWorkingInterest: false,
            limitedLiability: false,
            grossIncomeCents: g1,
            operatingExpensesCents: o1,
            intangibleDrillingCostsCents: i1,
            electIdcAmortization60Months: amort1,
            costDepletionCents: c1,
            isIndependentProducer: true,
            percentageDepletionRatePercent: 15,
            priorDepletionCarryforwardCents: 0,
            adjustedBasisBeforeDepletionCents: 0,
          },
          {
            propertyName: "P2",
            isWorkingInterest: false,
            limitedLiability: false,
            grossIncomeCents: g2,
            operatingExpensesCents: o2,
            intangibleDrillingCostsCents: 0,
            electIdcAmortization60Months: false,
            costDepletionCents: c2,
            isIndependentProducer: true,
            percentageDepletionRatePercent: 15,
            priorDepletionCarryforwardCents: 0,
            adjustedBasisBeforeDepletionCents: 0,
          },
        ],
      },
      [],
      taxBase,
      math,
    );
    const r = og.result;
    assertEq(i, c.kind, "idcDeduction1Cents", r.properties[0].idcDeductionCents, e.idcDeduction1Cents);
    assertEq(i, c.kind, "taxableIncome65PercentCapCents", r.taxableIncome65PercentCapCents, e.taxableIncome65PercentCapCents);
    assertEq(i, c.kind, "allowedPct1Cents", r.properties[0].allowedPercentageDepletionCents, e.allowedPct1Cents);
    assertEq(i, c.kind, "allowedPct2Cents", r.properties[1].allowedPercentageDepletionCents, e.allowedPct2Cents);
    assertEq(i, c.kind, "allowedDepletion1Cents", r.properties[0].allowedDepletionCents, e.allowedDepletion1Cents);
    assertEq(i, c.kind, "allowedDepletion2Cents", r.properties[1].allowedDepletionCents, e.allowedDepletion2Cents);
    assertEq(i, c.kind, "totalAllowedPercentageDepletionCents", r.totalAllowedPercentageDepletionCents, e.totalAllowedPercentageDepletionCents);
    assertEq(i, c.kind, "depletionCarryforwardOutCents", r.depletionCarryforwardOutCents, e.depletionCarryforwardOutCents);
  } else if (c.kind === "vehiclesCostSeg") {
    const [placedYear, bizUsePct, elected179, rawDep, fiveYr, bldgCost, parent179, studyCompleted = true] = v;
    const w = [];
    const capRes = applyIrc280fPassengerAutoCap("passenger_auto", placedYear, 2025, bizUsePct, false, 0, 0, math.line(rawDep), p2025, math, w);
    const pre = applyIrc280fVehiclePreRules(
      { businessUsePercent: bizUsePct, description: "SUV" },
      "heavy_suv",
      math.line(elected179),
      "200DB",
      p2025,
      w,
    );
    const exp = expandCostSegregationAssets(
      [
        {
          description: "Bldg",
          activity: "scheduleC",
          costBasisCents: bldgCost,
          businessUsePercent: 100,
          placedInServiceYear: 2025,
          recoveryPeriodYears: 39,
          section179ElectedCents: parent179,
          priorDepreciationCents: 0,
          priorYearSection179CarryforwardCents: 0,
          bonusEligible: false,
          costSegregation: { fiveYearCents: fiveYr, sevenYearCents: 0, fifteenYearCents: 0, studyCompleted },
        },
      ],
      math,
    );
    const fivePart = exp.expanded.find((x) => x.costSegComponent === "5yr");
    const bldgPart = exp.expanded.find((x) => x.costSegComponent === "building") ?? (studyCompleted ? undefined : exp.expanded[0]);
    assertEq(i, c.kind, "cappedAutoDepCents", capRes.macrsCents, e.cappedAutoDepCents);
    assertEq(i, c.kind, "suvAllowed179Cents", pre.eligible179Cents, e.suvAllowed179Cents);
    assertEq(i, c.kind, "costSegFiveYearCents", fivePart?.asset.costBasisCents ?? 0, e.costSegFiveYearCents);
    assertEq(i, c.kind, "costSegBuildingCents", math.line(bldgPart?.asset.costBasisCents ?? 0), e.costSegBuildingCents);
    assertEq(i, c.kind, "costSegFiveYear179Cents", fivePart?.asset.section179ElectedCents ?? 0, e.costSegFiveYear179Cents);
  } else if (c.kind === "healthExclusions") {
    const [grossAdb, days, costs, reimb, licensed, dp1, dp2, hiCost, hiVal, hiAccess] = v;
    const adb = calculateAcceleratedDeathBenefits(
      {
        grossBenefitsReceivedCents: grossAdb,
        illnessStatus: "chronically_ill",
        qualifiedLongTermCareCostsCents: costs,
        reimbursementsCents: reimb,
        certifiedDays: days,
        isPerDiem: true,
        viaticalSettlementProviderLicensed: licensed,
        form1099LtcReceived: true,
      },
      p2025,
      math,
    );
    const med = calculateScheduleAMedicalAdditions(
      ScheduleAInputSchema.parse({
        longTermCarePremiums: [
          { owner: "dependent", premiumsPaidCents: dp1, insuredAge: 65, qualifiedContract: true },
          { owner: "dependent", premiumsPaidCents: dp2, insuredAge: 65, qualifiedContract: true },
        ],
        medicalHomeImprovements: [{ costCents: hiCost, homeValueIncreaseCents: hiVal, disabilityAccessibility: hiAccess }],
      }),
      p2025,
      math,
    );
    assertEq(i, c.kind, "adbExcludedCents", adb.result.excludedCents, e.adbExcludedCents);
    assertEq(i, c.kind, "adbTaxableExcessCents", adb.result.taxableExcessCents, e.adbTaxableExcessCents);
    assertEq(i, c.kind, "ltcEnteredCents", med.ltcEnteredCents, e.ltcAllowedCents + e.ltcDisallowedCents);
    assertEq(i, c.kind, "ltcAllowedCents", med.ltcAllowedCents, e.ltcAllowedCents);
    assertEq(i, c.kind, "ltcDisallowedCents", med.ltcDisallowedCents, e.ltcDisallowedCents);
    assertEq(i, c.kind, "homeImprovementsAllowedCents", med.homeImprovementsAllowedCents, e.homeImprovementsAllowedCents);
  } else if (c.kind === "involuntaryConversion") {
    const [gross, unsched, expenses, basis, s121Max, replCost, isResDis, electDef] = v;
    const ic = calculateInvoluntaryConversion(
      {
        propertyType: isResDis ? "principal_residence" : "business_or_investment",
        isFederallyDeclaredDisaster: isResDis,
        conversionYear: 2025,
        insuranceOrCondemnationProceedsCents: gross,
        unscheduledContentsProceedsCents: unsched,
        conversionExpensesCents: expenses,
        adjustedBasisCents: basis,
        irc121ExclusionCents: isResDis ? s121Max : undefined,
        replacementPropertyCostCents: replCost,
        electDeferral: electDef,
        term: "long",
      },
      p2025,
      math,
    );
    const r = ic.result;
    assertEq(i, c.kind, "excludedUnscheduledContentsCents", r.excludedUnscheduledContentsCents, e.excludedUnscheduledContentsCents);
    assertEq(i, c.kind, "amountRealizedCents", r.amountRealizedCents, e.amountRealizedCents);
    assertEq(i, c.kind, "realizedGainCents", r.realizedGainCents, e.realizedGainCents);
    assertEq(i, c.kind, "coordinatedSection121ExclusionCents", r.coordinatedSection121ExclusionCents, e.coordinatedSection121ExclusionCents);
    assertEq(i, c.kind, "recognizedGainCents", r.recognizedGainCents, e.recognizedGainCents);
    assertEq(i, c.kind, "deferredGainCents", r.deferredGainCents, e.deferredGainCents);
    assertEq(i, c.kind, "replacementPropertyBasisCents", r.replacementPropertyBasisCents, e.replacementPropertyBasisCents);
  } else if (c.kind === "opportunityZones") {
    const [begLt, lotGain, reqDef, deltaDays, incLt, held7yr] = v;
    const sold = new Date(Date.UTC(2026, 0, 1));
    const inv = new Date(sold.getTime() + deltaDays * 86_400_000).toISOString().slice(0, 10);
    const oz = applyOpportunityZones(
      [
        {
          id: "lot1",
          source: "1099-b",
          broker: "B",
          description: "Stock",
          term: "long",
          covered: true,
          dateSold: "2026-01-01",
          proceedsCents: lotGain,
          costBasisCents: 0,
          washSaleDisallowedCents: 0,
          qofDeferredGainCents: reqDef,
          qofEin: "12-3456789",
          qofInvestmentDate: inv,
        },
      ],
      {
        beginningHoldings: [
          {
            qofEin: "12-3456789",
            dateAcquired: held7yr ? "2019-06-01" : "2022-06-01",
            shortTermDeferredGainCents: 0,
            longTermDeferredGainCents: begLt,
          },
        ],
        currentYearDeferrals: [],
        inclusionEvents:
          incLt > 0
            ? [{ qofEin: "12-3456789", dateAcquired: held7yr ? "2019-06-01" : "2022-06-01", shortTermDeferredGainCents: 0, longTermDeferredGainCents: incLt }]
            : [],
        endingHoldings: [],
      },
      math,
      2026,
    );
    const r = oz.result;
    assertEq(i, c.kind, "totalDeferredLongTermCents", r.totalDeferredLongTermCents, e.totalDeferredLongTermCents);
    assertEq(i, c.kind, "totalEndingLongTermCents", r.totalEndingLongTermCents, e.totalEndingLongTermCents);
    assertEq(i, c.kind, "mandatory2026InclusionLongTermCents", r.mandatory2026InclusionLongTermCents, e.mandatory2026InclusionLongTermCents);
  } else {
    throw new RangeError(`unknown kind ${c.kind}`);
  }
}

console.log(cases.length);
