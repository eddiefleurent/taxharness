"""Ordered source anchors for the 11 computational calculators promoted out of NON_COMPUTATIONAL_ALLOWLIST."""

from __future__ import annotations


def _ordered_calculators() -> dict[str, list[str]]:
    return {
        "src/tax/occupation-rules.ts": [
            "export function calculatePublicSafety402l(",
            "export function evaluateClergyTax(",
            "const taxableExcessHousingAllowanceCents = Math.max(0, sumSafeCents([housingAllowanceCents, -incomeTaxExcludedHousingCents]));",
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
            "export function classifyVehicleCategory(asset: Form4562AssetInput): Form4562VehicleCategory {",
            "export function expandCostSegregationAssets(assets: readonly Form4562AssetInput[], math: LineMath): CostSegregationExpansion {",
            "export function applyIrc280fVehiclePreRules(",
            "function irc280fTableYear(placedYear: number, taxYear: TaxYear): TaxYear {",
            "export function applyIrc280fPassengerAutoCap(",
            "const irc280f = individualBreaksParamsFor(irc280fTableYear(placedYear, params.taxYear)).form4562.irc280f;",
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
            "export function evaluateStatutoryExclusions(",
            "const totalExcludedReceiptsCents = sumSafeCents([",
            "const schedule1ExclusionAdjustmentCents =",
            "input.reportedInTaxableIncome && totalExcludedReceiptsCents > 0 ? -totalExcludedReceiptsCents : 0;",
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
            "export function calculateScheduleCDeMinimis(",
            "export function calculateScheduleCAugustaRule(",
            "deductibleCents: 0,",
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
            "const rawExcessCents = Math.max(0, sumSafeCents([totalDeferralsCents, -effectiveLimitCents]));",
            "const rawSection501c18dExcessCents = Math.min(rawExcessCents, section501c18dDeferralsCents);",
            "const rawPretaxExcessCents = Math.min(sumSafeCents([rawExcessCents, -rawSection501c18dExcessCents]), pretaxDeferralsCents);",
            "const rawRothExcessCents = sumSafeCents([rawExcessCents, -rawPretaxExcessCents]);",
            "const rawDesignatedRothExcessCents = sumSafeCents([rawRothExcessCents, -rawSection501c18dExcessCents]);",
            "export function evaluateElectiveDeferrals(",
        ],
    }
