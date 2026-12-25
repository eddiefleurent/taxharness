import { calculateCapitalLossSpecial } from "../../src/tax/capital-loss-special.ts";
import { calculateSpecializedCharitableGifts } from "../../src/tax/core/charitable-gifts.ts";
import { evaluateElectiveDeferrals } from "../../src/tax/core/elective-deferrals.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { ScheduleAInputSchema, ScheduleCBusinessSchema, ScheduleEPropertyInputSchema } from "../../src/tax/core/schemas.ts";
import { applyRevProc200514Coordination } from "../../src/tax/form-8824-section121.ts";
import { evaluateIrc1341 } from "../../src/tax/irc-1341.ts";
import { evaluateSmallLandlordSafeHarbor, isShortTermRentalNonPassive } from "../../src/tax/rental-safe-harbors.ts";
import { calculateSection195StartupCosts, effectiveScheduleCCarAndTruckCents, effectiveScheduleCMealsCents } from "../../src/tax/schedule-c-breaks.ts";
import { evaluateScheduleCSafeHarbors } from "../../src/tax/schedule-c-safe-harbors.ts";
import { applySection1045ToLots } from "../../src/tax/section-1045.ts";
import { equityCompShortfallWarnings, section83iW2Warnings } from "../../src/tax/section-83i.ts";
import {
  calculateEducatorExcessItemizedCents,
  calculateForm2106,
  calculateForm3903,
  calculateLegalFeeAdjustments,
  evaluateSpecialAdjustmentsForIncome,
} from "../../src/tax/special-adjustments.ts";
import { evaluateStatutoryExclusions } from "../../src/tax/statutory-exclusions.ts";
import { evaluateTraderMtm } from "../../src/tax/trader-mtm.ts";

function assertEq(idx, kind, key, got, exp) {
  if (got !== exp) {
    throw new RangeError(`deduction election case #${idx} (${kind}) ${key}: got ${got}, expected ${exp}`);
  }
}

const p2025 = taxParamsFor(2025, "single");
const p2026 = taxParamsFor(2026, "single");

export function runDeductionElectionCases(cases) {
for (let i = 0; i < cases.length; i++) {
  const c = cases[i];
  const math = makeLineMath(c.mode);
  const v = c.values;
  const e = c.expected;

  if (c.kind === "charitableGifts") {
    const [miles, cgaFmv, cgaPv, cgaBasis, cgaLt, artFmv, artBasis, artRelLt, lifeFmv, lifeBasis, lifeOwner, ceFmv, ceCarry] = v;
    const schedA = ScheduleAInputSchema.parse({
      charitableVolunteerMiles: miles,
      charitableGiftAnnuity: {
        propertyType: "appreciated_property",
        transferFmvCents: cgaFmv,
        annuityPresentValueCents: cgaPv,
        adjustedBasisCents: cgaBasis,
        longTermCapitalGainProperty: cgaLt,
      },
      museumArtGift: {
        fairMarketValueCents: artFmv,
        adjustedBasisCents: artBasis,
        relatedUseCertified: artRelLt,
        heldLongTerm: artRelLt,
      },
      lifeInsuranceGift: {
        fairMarketValueCents: lifeFmv,
        costBasisCents: lifeBasis,
        charityIsOwnerAndBeneficiary: lifeOwner,
      },
      conservationEasement: {
        fairMarketValueCents: ceFmv,
        priorYearCarryforwardCents: ceCarry,
        qualifiedFarmerOrRancher: false,
      },
    });
    const r = calculateSpecializedCharitableGifts(schedA, p2025, math);
    for (const k of Object.keys(e)) assertEq(i, c.kind, k, r[k], e[k]);
  } else if (c.kind === "capitalLossSpecial") {
    const [stBasis, ltBasis, bdBasis] = v;
    const ev = calculateCapitalLossSpecial(
      [
        ...(stBasis > 0 ? [{ description: "ST", dateAcquired: "2025-06-01", costBasisCents: stBasis }] : []),
        ...(ltBasis > 0 ? [{ description: "LT", dateAcquired: "2023-01-01", costBasisCents: ltBasis }] : []),
      ],
      bdBasis > 0 ? [{ debtorName: "Debtor", description: "Loan", basisCents: bdBasis }] : [],
      2025,
      math,
    );
    for (const k of Object.keys(e)) assertEq(i, c.kind, k, ev.result[k], e[k]);
  } else if (c.kind === "section1045") {
    const [proceeds, basis, replCost, isQsbs, held6mo, deltaDays] = v;
    const soldDate = "2025-07-01";
    const acqDate = held6mo ? "2024-01-01" : "2025-03-01";
    const replDate = new Date(Date.UTC(2025, 6, 1 + deltaDays)).toISOString().slice(0, 10);
    const ev = applySection1045ToLots([
      {
        id: "lot-1",
        description: "QSBS",
        dateAcquired: acqDate,
        dateSold: soldDate,
        proceedsCents: proceeds,
        costBasisCents: basis,
        isQsbs,
        section1045RolloverCostCents: replCost,
        section1045ReplacementDate: replDate,
      },
    ]);
    const lotRes = ev.summary.lots[0];
    for (const k of Object.keys(e)) assertEq(i, c.kind, k, lotRes[k], e[k]);
  } else if (c.kind === "section83i") {
    const [gg, hh, hasFact, sf83, sfr, hasElec = false, elecDelta = 0] = v;
    const acqDate = "2021-04-01";
    const elecDate = new Date(Date.UTC(2021, 3, 1 + elecDelta)).toISOString().slice(0, 10);
    const fact = { id: "f1", lotId: "lot-1", plan: "83i", acquiredDate: acqDate, ...(hasElec ? { section83iElectionDate: elecDate } : {}) };
    const w2w = section83iW2Warnings(gg, hh, hasFact ? [fact] : []);
    const sfw = equityCompShortfallWarnings({ rsu: sfr, espp: 0, iso: 0, nso: 0, "83i": sf83 });
    assertEq(i, c.kind, "hhWarningCount", w2w.filter((w) => w.code === "SECTION_83I_DEFERRED_INCOME_TRACKING").length, e.hhWarningCount);
    assertEq(i, c.kind, "ggWarningCount", w2w.filter((w) => w.code === "SECTION_83I_BOX12_GG_INCLUDED").length, e.ggWarningCount);
    assertEq(i, c.kind, "shortfallWarningCount", sfw.length, e.shortfallWarningCount);
    assertEq(i, c.kind, "electionWindowWarningCount", w2w.filter((w) => w.code === "SECTION_83I_ELECTION_WINDOW_EXCEEDED").length, e.electionWindowWarningCount);
  } else if (c.kind === "traderMtm") {
    const [mp, mb, ap, ab] = v;
    const ev = evaluateTraderMtm(
      [{ id: "m1", description: "SPY", proceedsCents: mp, costBasisCents: mb, isMarkToMarket: true }],
      { hasSection475Election: true, adjustments: [{ description: "Year-end", proceedsCents: ap, costBasisCents: ab }] },
      math,
    );
    for (const k of Object.keys(e)) assertEq(i, c.kind, k, ev.result[k], e[k]);
  } else if (c.kind === "irc1341") {
    const [repaid, priorRed, baseTax, dedTax] = v;
    const ev = evaluateIrc1341({ repaidAmountCents: repaid, priorYearTaxReductionCents: priorRed }, baseTax, dedTax, math);
    for (const k of Object.keys(e)) assertEq(i, c.kind, k, ev.result[k], e[k]);
  } else if (c.kind === "scheduleCBreaks") {
    const [miles, grossMeals, isDot, startupCost, placedMonth] = v;
    const biz = ScheduleCBusinessSchema.parse({
      owner: "primary",
      vehicleMethod: "standard_mileage",
      businessMiles: miles,
      grossMealsCents: grossMeals,
      dotHoursOfServiceMeals: isDot,
    });
    const carAndTruckCents = effectiveScheduleCCarAndTruckCents(biz, 2025, math);
    const deductibleMealsCents = effectiveScheduleCMealsCents(biz, 2025, math);
    const mm = String(placedMonth).padStart(2, "0");
    const startup = calculateSection195StartupCosts(
      { totalCostCents: startupCost, placedInServiceDate: `2025-${mm}-01`, priorAmortizationCents: 0 },
      2025,
      math,
    );
    assertEq(i, c.kind, "carAndTruckCents", carAndTruckCents, e.carAndTruckCents);
    assertEq(i, c.kind, "deductibleMealsCents", deductibleMealsCents, e.deductibleMealsCents);
    assertEq(i, c.kind, "startupImmediateCents", startup.immediateDeductionCents, e.startupImmediateCents);
    assertEq(i, c.kind, "startupAmortizableBasisCents", startup.amortizableBasisCents, e.startupAmortizableBasisCents);
    assertEq(i, c.kind, "startupCurrentYearAmortizationCents", startup.currentYearAmortizationCents, e.startupCurrentYearAmortizationCents);
  } else if (c.kind === "statutoryExclusions") {
    const [inj, pun, va, fos, trv, rew, bnk, rep] = v;
    const ev = evaluateStatutoryExclusions(
      {
        personalInjurySettlementCents: inj,
        personalInjuryPunitiveOrInterestCents: pun,
        vaDisabilityPayCents: va,
        fosterCarePaymentsCents: fos,
        accountablePlanTravelStipendsCents: trv,
        cardRewardsAndMilesCents: rew,
        nonPurchaseBankOrReferralBonusCents: bnk,
        reportedInTaxableIncome: rep,
      },
      math,
    );
    for (const k of Object.keys(e)) assertEq(i, c.kind, k, ev.result[k], e[k]);
  } else if (c.kind === "form8824Section121") {
    const [rg, nb, isReal, recap, u1250, cap, rb, bp, la, ee, cb, lr] = v;
    const r = applyRevProc200514Coordination({
      realizedGainOrLossCents: rg,
      netBootReceivedCents: nb,
      isRealProperty: isReal,
      requestedRecaptureCents: recap,
      totalUnrecaptured1250Cents: u1250,
      applicableSection121CapCents: cap,
      relinquishedBasisCents: rb,
      bootPaidCents: bp,
      liabilitiesAssumedCents: la,
      exchangeExpensesCents: ee,
      cashBootReceivedCents: cb,
      liabilitiesRelievedCents: lr,
    });
    for (const k of Object.keys(e)) assertEq(i, c.kind, k, r[k], e[k]);
  } else if (c.kind === "rentalSafeHarbors") {
    const [avgStay, matPart, basis, grossRec, qualMaint, repairs, cleaning] = v;
    const strNonPassive = isShortTermRentalNonPassive({
      activityKind: "rental",
      materialParticipation: matPart,
      averageGuestStayDays: avgStay,
    })
      ? 1
      : 0;
    const prop = ScheduleEPropertyInputSchema.parse({
      repairsCents: repairs,
      cleaningAndMaintenanceCents: cleaning,
      smallLandlordSafeHarbor: {
        electSafeHarbor: true,
        unadjustedBuildingBasisCents: basis,
        averageAnnualGrossReceiptsCents: grossRec,
        qualifyingMaintenanceAndImprovementsCents: qualMaint,
      },
    });
    const sh = evaluateSmallLandlordSafeHarbor(prop, math);
    assertEq(i, c.kind, "strNonPassive", strNonPassive, e.strNonPassive);
    assertEq(i, c.kind, "annualCapCents", sh.annualCapCents, e.annualCapCents);
    assertEq(i, c.kind, "totalAnnualMaintenanceCents", sh.totalAnnualMaintenanceCents, e.totalAnnualMaintenanceCents);
    assertEq(i, c.kind, "allowedCents", sh.allowedCents, e.allowedCents);
  } else if (c.kind === "scheduleCSafeHarbors") {
    const [airfare, awayAndBiz, dmUnit, dmQty, hasAfs, phoneAmt, phonePct, clothesCost, clothesOk, augDays, augDaily, augFmvDoc = true, augMeetings = true] = v;
    const biz = ScheduleCBusinessSchema.parse({
      owner: "primary",
      businessTravel: {
        airfareCents: airfare,
        lodgingCents: 0,
        groundTransportCents: 0,
        otherTravelCents: 0,
        awayFromTaxHome: awayAndBiz,
        primarilyBusiness: awayAndBiz,
      },
      deMinimisSafeHarbor: {
        electSafeHarbor: true,
        hasApplicableFinancialStatement: hasAfs,
        items: [{ description: "Laptop", unitCostCents: dmUnit, quantity: dmQty }],
      },
      phoneInternet: {
        phoneAnnualCents: phoneAmt,
        phoneBusinessUsePercent: phonePct,
        internetAnnualCents: 0,
        internetBusinessUsePercent: 0,
      },
      workClothes: {
        costCents: clothesCost,
        upkeepCents: 0,
        requiredForWork: clothesOk,
        notSuitableForEverydayWear: clothesOk,
      },
      augustaRule: {
        daysRented: augDays,
        dailyFairMarketRentCents: augDaily,
        fairMarketRateDocumented: augFmvDoc,
        bonaFideBusinessMeetings: augMeetings,
      },
    });
    const ev = evaluateScheduleCSafeHarbors(biz, undefined, math);
    assertEq(i, c.kind, "travelDeltaCents", ev.travelDeltaCents, e.travelDeltaCents);
    assertEq(i, c.kind, "deMinimisDeductibleCents", ev.deMinimis.deductibleCents, e.deMinimisDeductibleCents);
    assertEq(i, c.kind, "utilitiesDeltaCents", ev.utilitiesDeltaCents, e.utilitiesDeltaCents);
    assertEq(i, c.kind, "workClothesDeductibleCents", ev.workClothes.deductibleCents, e.workClothesDeductibleCents);
    assertEq(i, c.kind, "rentOtherPropertyDeltaCents", ev.rentOtherPropertyDeltaCents, e.rentOtherPropertyDeltaCents);
    assertEq(i, c.kind, "augustaMastersExcluded", ev.augustaRule.linkedScheduleEMastersExcluded ? 1 : 0, e.augustaMastersExcluded);
    assertEq(i, c.kind, "augustaDocWarningCount", ev.warnings.filter((w) => w.code === "AUGUSTA_RULE_DOCUMENTATION_MISSING").length, e.augustaDocWarningCount);
  } else if (c.kind === "specialAdjustments") {
    const [veh, meals, ra, rb, resMiles, movGoods, movReimb, activeMil, discFees, discAward, eduExp, codeHWages = 0, codeHContrib = 0, codeHExcess = 0] = v;
    const f2106 = calculateForm2106(
      {
        category: "reservist",
        owner: "primary",
        vehicleExpensesCents: veh,
        parkingAndTollsCents: 0,
        travelExpensesCents: 0,
        otherBusinessExpensesCents: 0,
        mealsExpensesCents: meals,
        employerReimbursementsCents: ra,
        mealsReimbursementsCents: rb,
        reservistMilesFromHome: resMiles,
      },
      5_000_000,
      p2025,
      math,
    );
    const f3903 = calculateForm3903(
      {
        activeDutyMilitaryOrder: activeMil,
        householdGoodsCents: movGoods,
        travelAndLodgingCents: 0,
        employerReimbursementsCents: movReimb,
      },
      math,
    );
    const legal = calculateLegalFeeAdjustments(
      {
        discriminationLegalFeesCents: discFees,
        discriminationTaxableAwardCents: discAward,
        whistleblowerLegalFeesCents: 0,
        whistleblowerTaxableAwardCents: 0,
      },
      math,
    );
    const edu = calculateEducatorExcessItemizedCents(
      { primaryEligibleEducator: true, primaryExpensesCents: eduExp, spouseEligibleEducator: false, spouseExpensesCents: 0 },
      p2026,
      math,
    );
    const specEv = evaluateSpecialAdjustmentsForIncome(
      {
        w2s: codeHContrib > 0
          ? [{ owner: "primary", employer: "Union Plan", box1WagesCents: codeHWages, box2FedWithheldCents: 0, box12: [{ code: "H", amountCents: codeHContrib }] }]
          : [],
      },
      5_000_000,
      p2025,
      math,
      { primary: { section501c18dExcessCents: codeHExcess } },
    );
    assertEq(i, c.kind, "schedule1Line12Cents", f2106?.result.schedule1Line12Cents ?? 0, e.schedule1Line12Cents);
    assertEq(i, c.kind, "schedule1Line14Cents", f3903?.result.schedule1Line14Cents ?? 0, e.schedule1Line14Cents);
    assertEq(i, c.kind, "schedule1Line24fCents", specEv.schedule1Line24fCents, e.schedule1Line24fCents);
    assertEq(i, c.kind, "schedule1Line24hCents", legal?.result.schedule1Line24hCents ?? 0, e.schedule1Line24hCents);
    assertEq(i, c.kind, "excessEducatorExpensesCents", edu.excessCents, e.excessEducatorExpensesCents);
  } else if (c.kind === "electiveDeferrals") {
    const [pretax, simple, roth, age, unc, codeH = 0] = v;
    const ev = evaluateElectiveDeferrals(
      {
        primaryAge: age,
        w2s: [
          {
            owner: "primary",
            employer: "Acme Corp",
            wagesCents: 15_000_000,
            federalWithheldCents: 0,
            ownerUncertain: unc,
            box12: [
              ...(pretax > 0 ? [{ code: "D", amountCents: pretax }] : []),
              ...(simple > 0 ? [{ code: "S", amountCents: simple }] : []),
              ...(roth > 0 ? [{ code: "AA", amountCents: roth }] : []),
              ...(codeH > 0 ? [{ code: "H", amountCents: codeH }] : []),
            ],
          },
        ],
      },
      p2025,
      math,
    );
    for (const k of Object.keys(e)) assertEq(i, c.kind, k, ev.result.primary[k], e[k]);
  } else {
    throw new Error(`unknown deduction election case kind: ${c.kind}`);
  }
}
return cases.length;
}

if (import.meta.main) {
  const cases = JSON.parse(await Bun.stdin.text());
  console.log(runDeductionElectionCases(cases));
}
