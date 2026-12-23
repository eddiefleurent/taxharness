"""Ordered source anchors for investor and startup tax breaks and deferred carryforward mappings."""

from __future__ import annotations


def _ordered_investor() -> dict[str, list[str]]:
    return {
        "src/tax/carryover-credits.ts": [
            'record("investmentInterest", amountCents);',
            'record("mortgageCredit", credit.carryforwardOutFromTwoYearsAgoCents, undefined, input.taxYear - 2);',
            'carryforwardFromThreeYearsAgoCents: credit.carryforwardOutFromTwoYearsAgoCents,',
            'carryforwardFromTwoYearsAgoCents: credit.carryforwardOutFromOneYearAgoCents,',
            'carryforwardFromOneYearAgoCents: credit.carryforwardOutFromCurrentYearCents,',
            'const amountCents = sumSafeCents([merged.get(key)?.amountCents ?? 0, bucket.amountCents]);',
            'const operating = (regular ? result.operatingCarryoverOutCents : office.priorYearOperatingCarryoverCents) ?? 0;',
            'const depreciation = (regular ? result.depreciationCarryoverOutCents : office.priorYearDepreciationCarryoverCents) ?? 0;',
            'seed.form5695 = { priorYearCarryforwardCents: amountCents };',
            'priorHousingDeductionCarryforwardCents: amountCents,',
            'priorDepletionCarryforwardCents: amountCents,',
        ],
        "src/tax/capital-loss-special.ts": [
            "const yearEndMinusOneKey = (taxYear - 1) * 10_000 + 12 * 100 + 31;",
            'return acqKey < yearEndMinusOneKey ? "long" : "short";',
            "const deemedSaleDate = `${taxYear}-12-31`;",
            "lossCents: costBasisCents,",
            "shortTermLossCents: basisCents,",
            "const totalShortTermLossCents = sumSafeCents([worthlessShortTermLossCents, badDebtShortTermLossCents]);",
        ],
        "src/tax/oil-gas-breaks.ts": [
            "return prop.electIdcAmortization60Months ? applyRationalRate(idcIncurredCents, 1n, 5n) : idcIncurredCents;",
            "const tentativePercentageDepletionCents = prop.isIndependentProducer ? applyRationalRate(grossIncomeCents, rate, 100n) : 0;",
            "const propertyLimitedPercentageDepletionCents = Math.min(tentativePercentageDepletionCents, netIncomeBeforeDepletionCents);",
            "if (!prop.electIdcAmortization60Months && idcIncurredCents > 0) {",
            "const straightLine10YrCents = applyRationalRate(idcIncurredCents, 1n, 10n);",
            "const taxableIncome65PercentCapCents = applyRationalRate(effectiveTaxableBaseCents, 65n, 100n);",
            "const activePct = preliminary.map((p) => p.availablePercentageDepletionCents > p.costDepletionCents);",
            "totalAllowedPercentageDepletionCents = Math.min(totalAvailablePercentageDepletionCents, taxableIncome65PercentCapCents);",
            "const allowedDepletionCents = Math.max(item.costDepletionCents, allowedPercentageDepletionCents);",
            "sumSafeCents([sumSafeCents(excessIdcByProperty), -applyRationalRate(Math.max(0, amtNetOilGasIncomeCents), 65n, 100n)]),",
        ],
        "src/tax/opportunity-zones.ts": [
            "const QOF_WINDOW_DAYS = 180;",
            "return delta >= 0 && delta <= QOF_WINDOW_DAYS;",
            "const deferredCents = realizedGainCents > 0 ? Math.min(realizedGainCents, math.line(requestedDeferral)) : 0;",
            "addDeferral(lot, deferredCents, qofEin, investmentDate);",
            "if (!result || taxYear !== 2026) return [];",
        ],
        "src/tax/section-1045.ts": [
            "const SECTION_1045_WINDOW_DAYS = 60;",
            "const totalMonths = start.year * 12 + (start.month - 1) + 6;",
            "return endKey > targetKey;",
            "return delta >= 0 && delta <= SECTION_1045_WINDOW_DAYS;",
            "const qualified = isQsbs && realizedGainCents > 0 && heldMoreThanSixMonths && within60DayWindow;",
            "? Math.min(realizedGainCents, Math.max(0, sumSafeCents([lot.proceedsCents, -replacementCostCents])))",
            "const replacementAdjustedBasisCents = Math.max(0, sumSafeCents([replacementCostCents, -deferredGainCents]));",
        ],
        "src/tax/section-83i.ts": [
            'const W2_MEMO_PLANS: readonly EquityCompPlan[] = ["rsu", "espp", "iso", "nso", "83i"];',
            "if (box12HHCents > 0) {",
            'if (box12GGCents > 0 && !equityCompFacts.some((fact) => fact.plan === "83i")) {',
        ],
        "src/tax/trader-mtm.ts": [
            "const mtmLots = lots.filter((lot) => lot.isMarkToMarket === true);",
            "const nonMtmLots = lots.filter((lot) => lot.isMarkToMarket !== true);",
            "ordinaryGainLossCents: sumSafeCents([proceedsCents, -costBasisCents]),",
            "const netOrdinaryGainLossCents = sumSafeCents(entries.map((e) => e.ordinaryGainLossCents));",
        ],
    }
