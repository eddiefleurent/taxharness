"""Ordered source anchors for the 11 computational calculators promoted out of NON_COMPUTATIONAL_ALLOWLIST."""

from __future__ import annotations


def _ordered_calculators() -> dict[str, list[str]]:
    return {
        "src/tax/occupation-rules.ts": [
            "export const IRC_402L_ANNUAL_CAP_CENTS = 300_000;",
            'const remaining: Record<"primary" | "spouse", number> = { primary: IRC_402L_ANNUAL_CAP_CENTS, spouse: IRC_402L_ANNUAL_CAP_CENTS };',
            "const excludedCents = Math.min(remaining[owner], premiumsCents, baseTaxableCents);",
            "remaining[owner] = sumSafeCents([remaining[owner], -excludedCents]);",
            "const actualCapCents = input.housingExpensesCents !== undefined ? math.line(input.housingExpensesCents) : housingAllowanceCents;",
            "const fmvCapCents = input.fairRentalValueCents !== undefined ? math.line(input.fairRentalValueCents) : housingAllowanceCents;",
            "const incomeTaxExcludedHousingCents = Math.min(housingAllowanceCents, actualCapCents, fmvCapCents);",
            "const taxableExcessHousingAllowanceCents = Math.max(0, sumSafeCents([housingAllowanceCents, -incomeTaxExcludedHousingCents]));",
            "const seHousingAllowanceIncludedCents = form4361Approved ? 0 : housingAllowanceCents;",
        ],
        "src/tax/farm-schedule.ts": [
            "export function calculateScheduleF(",
            "const conservationCapCents = line9GrossIncomeCents > 0 ? applyRationalRate(line9GrossIncomeCents, 1n, 4n) : 0;",
            "const line12ConservationDeductionCents = Math.min(totalConservationAvailableCents, conservationCapCents);",
            "export function calculateScheduleJ(",
            "const oneThirdElectedCents = math.roundRational(BigInt(line2aElectedFarmIncomeCents), 3n);",
            "const combinedTaxableIncomeCents = sumSafeCents([baseTaxableIncomeCents, oneThirdElectedCents]);",
        ],
        "src/tax/form-4562-vehicles-costseg.ts": [
            'if (asset.gvwrLbs <= 6_000) return "passenger_auto";',
            'if (asset.gvwrLbs <= 14_000) return "heavy_suv";',
            'return "heavy_non_suv";',
            "if (rawSegTotal > parentCost) {",
            "const [allocFive = 0, allocSeven = 0, allocFifteen = 0] = allocateProportionallyExact(parentCost, [rawFive, rawSeven, rawFifteen], math.roundRational);",
            "const allocatedSegTotal = sumSafeCents([five, seven, fifteen]);",
            "const remainingBuilding = Math.max(0, sumSafeCents([parentCost, -allocatedSegTotal]));",
            "if (asset.businessUsePercent <= 50) {",
            'return { eligible179Cents: 0, allowBonus: false, method: "SL" };',
            'if (vehicleCategory === "heavy_suv" && eligible179Cents > irc280f.heavySuvSection179CapCents) {',
            "const irc280f = individualBreaksParamsFor(irc280fTableYear(placedYear, params.taxYear)).form4562.irc280f;",
            "const proratedCapCents = depreciableBasisForPercent(fullUseCapCents, businessUsePercent, math);",
            "const capped179 = Math.min(section179TentativeAssetCents, proratedCapCents);",
            "const cappedBonus = Math.min(bonusCents, remAfter179);",
            "const cappedMacrs = Math.min(macrsCents, remAfterBonus);",
        ],
        "src/tax/irc-1341.ts": [
            "export const IRC_1341_THRESHOLD_CENTS = 300_000;",
            "export function evaluateIrc1341(",
            "if (repaidAmountCents <= IRC_1341_THRESHOLD_CENTS) {",
            "const deductionTaxSavingsCents = Math.max(0, sumSafeCents([baselineIncomeTaxCents, -deductionPathIncomeTaxCents]));",
            "const chooseCredit = priorYearTaxReductionCents >= deductionTaxSavingsCents && priorYearTaxReductionCents > 0;",
        ],
        "src/tax/schedule-c-breaks.ts": [
            "export function effectiveScheduleCCarAndTruckCents(business: ScheduleCBusiness, taxYear: TaxYear, math: LineMath): number {",
            "export function effectiveScheduleCMealsCents(business: ScheduleCBusiness, taxYear: TaxYear, math: LineMath): number {",
            "export function calculateSection195StartupCosts(",
            "const phaseoutReductionCents = Math.max(0, sumSafeCents([totalCostCents, -params.phaseoutThresholdCents]));",
            "const reducedCapCents = Math.max(0, sumSafeCents([params.immediateDeductionCapCents, -phaseoutReductionCents]));",
            "const firstYearCapCents = Math.min(totalCostCents, reducedCapCents);",
            "const amortizableBasisCents = Math.max(0, sumSafeCents([totalCostCents, -firstYearCapCents]));",
        ],
        "src/tax/statutory-exclusions.ts": [
            "const totalExcludedReceiptsCents = sumSafeCents([\n"
            "  personalInjurySettlementCents,\n"
            "  vaDisabilityPayCents,\n"
            "  fosterCarePaymentsCents,\n"
            "  accountablePlanTravelStipendsCents,\n"
            "  cardRewardsAndMilesCents,\n"
            "]);",
            "if (totalExcludedReceiptsCents === 0 && personalInjuryPunitiveOrInterestCents === 0 && nonPurchaseBankOrReferralBonusCents === 0) {",
            "const schedule1ExclusionAdjustmentCents =\n"
            "  input.reportedInTaxableIncome && totalExcludedReceiptsCents > 0 ? -totalExcludedReceiptsCents : 0;",
        ],
        "src/tax/form-8824-section121.ts": [
            "export function applyRevProc200514Coordination(input: RevProc200514Input): RevProc200514Result {",
            "const nonDepreciationGainCents = Math.max(0, sumSafeCents([realizedGainCents, -nonExcludableDepreciationGainCents]));",
            "const section121ExcludedGainCents = Math.min(nonDepreciationGainCents, Math.max(0, input.applicableSection121CapCents));",
            "const taxableBootAbove121Cents = Math.max(0, sumSafeCents([input.netBootReceivedCents, -section121ExcludedGainCents]));",
            "const deferredGainCents = Math.max(0, sumSafeCents([remainingGainAfter121Cents, -recognizedGainCents]));",
        ],
        "src/tax/rental-safe-harbors.ts": [
            "const SHORT_TERM_RENTAL_MAX_AVG_STAY_DAYS = 7;",
            "export function isShortTermRentalNonPassive(",
            "export function evaluateSmallLandlordSafeHarbor(prop: ScheduleEPropertyInput, math: LineMath): SmallLandlordSafeHarborResult {",
            "const annualCapCents = smallLandlordAnnualCapCents(basis);",
            "if (totalAnnualMaintenanceCents > annualCapCents) {",
        ],
        "src/tax/schedule-c-safe-harbors.ts": [
            "const DE_MINIMIS_CAP_WITHOUT_AFS_CENTS = 250_000;",
            "const DE_MINIMIS_CAP_WITH_AFS_CENTS = 500_000;",
            "const AUGUSTA_RULE_MAX_EXCLUDED_DAYS = 14;",
            "if (!travel.awayFromTaxHome || !travel.primarilyBusiness) {",
            "result: { grossCents, deductibleCents: 0, disallowedCents: grossCents },",
            "const thresholdCents = deMinimis.hasApplicableFinancialStatement ? DE_MINIMIS_CAP_WITH_AFS_CENTS : DE_MINIMIS_CAP_WITHOUT_AFS_CENTS;",
            "if (deMinimis.electSafeHarbor && unitCents <= thresholdCents) {",
            "deductibleCents = sumSafeCents([deductibleCents, totalCents]);",
            "} else if (unitCents > thresholdCents) {",
            "excludedOverThresholdCents = sumSafeCents([excludedOverThresholdCents, totalCents]);",
            "daysRented >= 1 && daysRented <= AUGUSTA_RULE_MAX_EXCLUDED_DAYS;",
            "const exceedsFourteenDays = daysRented > AUGUSTA_RULE_MAX_EXCLUDED_DAYS || linkedDays > AUGUSTA_RULE_MAX_EXCLUDED_DAYS;",
            "deductibleCents: 0,",
            "linkedScheduleEMastersExcluded: exceedsFourteenDays || !documented ? false : linkedScheduleEMastersExcluded,",
        ],
        "src/tax/special-adjustments.ts": [
            "export function calculateForm2106(",
            "const line9ColBCents = applyRationalRate(line8ColBCents, 1n, 2n);",
            "eligible = (input.reservistMilesFromHome ?? 0) > RESERVIST_MIN_MILES;",
            "export function calculateForm3903(",
            "const eligible = input.activeDutyMilitaryOrder === true;",
            "export function calculateLegalFeeAdjustments(",
            "const schedule1Line24hCents = Math.min(discriminationLegalFeesCents, discriminationTaxableAwardCents);",
            "export function calculateEducatorExcessItemizedCents(",
        ],
        "src/tax/core/elective-deferrals.ts": [
            "export function catchUpLimitForAge(age: number | undefined, catchUp50PlusCents: number, superCatchUp60To63Cents: number): number {",
            "if (age >= 60 && age <= 63 && superCatchUp60To63Cents > 0) return superCatchUp60To63Cents;",
            "const rawCombinedExcessCents = Math.max(0, sumSafeCents([totalDeferralsCents, -effectiveLimitCents]));",
            "const rawSimpleExcessCents = Math.max(0, ...simplePlanTotalsCents.map((cents) => sumSafeCents([cents, -effectiveSimpleLimitCents])));",
            "const rawExcessCents = Math.max(rawCombinedExcessCents, rawSimpleExcessCents);",
            "const rawSimpleBinding = rawSimpleExcessCents > 0 && rawSimpleExcessCents >= rawCombinedExcessCents;",
            "const rawSection501c18dExcessCents = Math.min(sumSafeCents([rawExcessCents, -rawSimpleExcessCents]), section501c18dDeferralsCents);",
            "const rawPretaxExcessCents = Math.min(sumSafeCents([rawExcessCents, -rawSection501c18dExcessCents]), pretaxDeferralsCents);",
            "const rawRothExcessCents = sumSafeCents([rawExcessCents, -rawPretaxExcessCents]);",
            "const rawDesignatedRothExcessCents = sumSafeCents([rawRothExcessCents, -rawSection501c18dExcessCents]);",
            "export function evaluateElectiveDeferrals(",
        ],
    }
