"""Source anchor snippets for the federal gap sweep (pure Python, no Z3 dependency)."""


def _snippets():
    return {
        "src/tax/core/salt-limit.ts": [
            "line(input.foreignEarnedIncomeExclusionCents ?? 0),",
            "line(input.foreignHousingExclusionCents ?? 0),",
            "line(input.foreignHousingDeductionCents ?? 0),",
            "line(input.possessionIncomeExclusionCents ?? 0)",
            "maxCents: worksheet.capCents,",
            'return phaseDown.separateReturnHalf ? math.roundRational(BigInt(line9Cents), 2n) : line9Cents;',
        ],
        "src/tax/schedule-a.ts": [
            "const saltLimitCents = saltLimitForMagiCents(saltMagi, params, math);",
        ],
        "src/tax/form-8582.ts": [
            "reconciledAdoptionExclusionCents(input, math),",
            "preForm8815SavingsBondAddBackCents(input, math),",
        ],
        "src/tax/qbi-shared-deductions.ts": [
            "const units = quotas.map((quota) => quota / totalWeight);",
            "|| compareTieKeys(a.key, b.key) || a.index - b.index,",
            "for (const { index } of order.slice(0, leftover)) units[index] = expectDefined(units[index]) + 1n;",
            "const match = merged.find(({ eligible }) => eligible.every((flag, index) => flag === pool.eligible[index]));",
            "const remaining = zip(baseQbi, shares).map(([qbi, share]) => sumSafeCents([qbi, -share]));",
        ],
        "src/tax/form-6251.ts": [
            "const creditLimitCents = Math.max(0, sumSafeCents([netRegularTaxCents, -form.tentativeMinimumTaxCents]));",
            "const priorYearAmtCreditUsedCents = Math.min(form.priorYearAmtCreditAvailableCents, creditLimitCents);",
        ],
    }
