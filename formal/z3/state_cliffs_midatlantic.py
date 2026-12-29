"""Virginia, Maryland, Indiana and North Carolina worksheet thresholds.

Wages are the only AGI input. Cases use 2025 resident returns; replay only
checks the named worksheet lines, not taxpayer eligibility or local tax.
"""

from z3 import And, If, Implies, IntVal

from common import _line_nonneg as line, _max0 as pos


def va_filing_gate(raw, mode, broken):
    # Single, no dependents, no age/blind additions, standard deduction.
    agi = line(raw, mode)
    threshold = 1_195_000
    taxable = pos(agi - 875_000 - 93_000)
    dollars = taxable / 100
    # This domain lies in the first VA table zone above its $25 floor.
    table = ((dollars + 25) / 50) * 100
    exempt = agi <= threshold if broken else agi < threshold
    tax = If(exempt, 0, table)
    return {"15": taxable, "16": tax}, And(
        Implies(agi < threshold, tax == 0),
        Implies(agi >= threshold, tax > 0),
        Implies(agi == threshold, tax == 4_500),
    )


def va_age(raw, mode, broken):
    # One age-67 taxpayer born after 1938; wage-only AFAGI.
    agi = line(raw, mode)
    start, end = 5_000_000, 6_200_000
    excess = pos(agi - start)
    deduction = pos(1_200_000 - (2 * excess if broken else excess))
    return {"4": deduction}, And(
        Implies(agi <= start, deduction == 1_200_000),
        Implies(And(agi > start, agi < end), deduction + agi == end),
        Implies(agi >= end, deduction == 0),
    )


def _tier_case(raw, mode, broken, cutoffs, amounts, line_id):
    # Implementation picks the first upper-inclusive threshold. The law
    # checks each disjoint interval, including the terminal zero tier.
    agi = line(raw, mode)
    amount = IntVal(amounts[-1])
    for limit, prior in reversed(tuple(zip(cutoffs, amounts))):
        eligible = agi < limit if broken else agi <= limit
        amount = If(eligible, prior, amount)
    clauses = []
    for i, tier in enumerate(amounts):
        lower = agi >= 0 if i == 0 else agi > cutoffs[i - 1]
        upper = agi >= 0 if i == len(cutoffs) else agi <= cutoffs[i]
        clauses.append(Implies(And(lower, upper), amount == tier))
    return {line_id: amount}, And(*clauses)


def md_single(raw, mode, broken):
    return _tier_case(raw, mode, broken, (10_000_000, 12_500_000, 15_000_000), (320_000, 160_000, 80_000, 0), "19")


def md_joint(raw, mode, broken):
    return _tier_case(raw, mode, broken, (15_000_000, 17_500_000, 20_000_000), (640_000, 320_000, 160_000, 0), "19")


def _in_senior(raw, mode, broken, limit):
    agi = line(raw, mode)
    eligible = agi <= limit if broken else agi < limit
    # One $1,000 regular exemption plus one $1,000 age exemption.
    subtraction = 200_000 + If(eligible, 50_000, 0)
    return {"2": subtraction, "3": pos(agi - subtraction)}, And(
        Implies(agi < limit, subtraction == 250_000),
        Implies(agi >= limit, subtraction == 200_000),
    )


def in_single(raw, mode, broken):
    return _in_senior(raw, mode, broken, 4_000_000)


def in_separate(raw, mode, broken):
    return _in_senior(raw, mode, broken, 2_000_000)


def _nc_children(raw, mode, broken, cutoffs):
    # Two explicitly reported qualifying children; prove the combined
    # deduction on D-400 line 10b, not federal or state child eligibility.
    return _tier_case(raw, mode, broken, cutoffs, (600_000, 500_000, 400_000, 300_000, 200_000, 100_000, 0), "10b")


NC_SINGLE = (2_000_000, 3_000_000, 4_000_000, 5_000_000, 6_000_000, 7_000_000)
NC_HOH = (3_000_000, 4_500_000, 6_000_000, 7_500_000, 9_000_000, 10_500_000)
NC_JOINT = (4_000_000, 6_000_000, 8_000_000, 10_000_000, 12_000_000, 14_000_000)


def nc_single(raw, mode, broken):
    return _nc_children(raw, mode, broken, NC_SINGLE)


def nc_hoh(raw, mode, broken):
    return _nc_children(raw, mode, broken, NC_HOH)


def nc_joint(raw, mode, broken):
    return _nc_children(raw, mode, broken, NC_JOINT)


def _neighbors(*cutoffs):
    # One rounding unit either side in both modes, plus the raw half-dollar
    # points where whole-dollar rounding can change an inclusive decision.
    return tuple(cutoff + offset for cutoff in cutoffs for offset in (-100, -51, -50, -1, 0, 1, 49, 50, 100))


MIDATLANTIC_CASES = (
    ("VA single no-tax gate", "VA", 2025, "single", va_filing_gate, 1_185_000, 1_205_000, _neighbors(1_195_000), {}),
    ("VA single age deduction", "VA", 2025, "single", va_age, 4_900_000, 6_300_000,
     _neighbors(5_000_000, 6_200_000) + (5_600_000,), {"primaryAge": 67}),
    ("MD single personal exemptions", "MD", 2025, "single", md_single, 0, 30_000_000,
     _neighbors(10_000_000, 12_500_000, 15_000_000), {"primaryAge": 40}),
    ("MD joint personal exemptions", "MD", 2025, "mfj", md_joint, 0, 30_000_000,
     _neighbors(15_000_000, 17_500_000, 20_000_000), {"primaryAge": 40, "spouseAge": 40}),
    ("IN single low-income senior exemption", "IN", 2025, "single", in_single, 0, 10_000_000,
     _neighbors(4_000_000), {"primaryAge": 67}),
    ("IN separate low-income senior exemption", "IN", 2025, "mfs", in_separate, 0, 10_000_000,
     _neighbors(2_000_000), {"primaryAge": 67}),
    ("NC single child deduction", "NC", 2025, "single", nc_single, 0, 30_000_000,
     _neighbors(*NC_SINGLE), {"ncQualifyingChildCount": 2}),
    ("NC separate child deduction", "NC", 2025, "mfs", nc_single, 0, 30_000_000,
     _neighbors(*NC_SINGLE), {"ncQualifyingChildCount": 2}),
    ("NC head-of-household child deduction", "NC", 2025, "hoh", nc_hoh, 0, 30_000_000,
     _neighbors(*NC_HOH), {"ncQualifyingChildCount": 2}),
    ("NC joint child deduction", "NC", 2025, "mfj", nc_joint, 0, 30_000_000,
     _neighbors(*NC_JOINT), {"ncQualifyingChildCount": 2}),
)

MIDATLANTIC_ANCHORS = {
    "src/tax/states/jurisdictions/va.ts": [
        'const VA_ZERO_TAX_THRESHOLDS: Record<VaFilingStatus, number> = { single: d(11_950), mfj: d(23_900), mfs: d(11_950) };',
        '2025: { single: 8_750, mfj: 17_500 },',
        'const VA_AGE_THRESHOLD_CENTS: Record<VaFilingStatus, number> = { single: d(50_000), mfj: d(75_000), mfs: d(75_000) };',
        'const excessAfagiCents = Math.max(0, sumSafeCents([afagiCents, -VA_AGE_THRESHOLD_CENTS[vaStatus]]));',
        'const incomeBasedRawCents = Math.max(0, sumSafeCents([d(12_000) * incomeBasedCount, -excessAfagiCents]));',
        'const belowZeroTaxThreshold = vagiCents < VA_ZERO_TAX_THRESHOLDS[vaStatus];',
        'const taxBeforeCreditsCents = belowZeroTaxThreshold ? 0 : taxOn(taxableIncomeCents);',
    ],
    "src/tax/states/jurisdictions/va-tax-table.ts": [
        'if (dollars < 3_025) {',
        'taxDollars = dollars < 25 ? 0 : Math.floor((dollars + 25) / 50);',
    ],
    "src/tax/states/jurisdictions/md-exemptions.ts": [
        'export const MD_LARGE_SCHEDULE: Record<FilingStatus, boolean> = { single: false, mfs: false, hoh: true, mfj: true };',
        'const fullExemptionLimit = largeSchedule ? 150_000 : 100_000;',
        'if (agiCents <= d(fullExemptionLimit)) return d(3_200);',
        'if (agiCents <= d(fullExemptionLimit + 25_000)) return d(1_600);',
        'if (agiCents <= d(fullExemptionLimit + 50_000)) return d(800);',
    ],
    "src/tax/states/jurisdictions/in.ts": [
        'const IN_SENIOR_LOW_INCOME_LIMIT: Record<FilingStatus, number> = { single: d(40_000), mfj: d(40_000), hoh: d(40_000), mfs: d(20_000) };',
        'const lowIncomeSeniorCents = federal.agiCents < IN_SENIOR_LOW_INCOME_LIMIT[input.filingStatus] ? d(500) * seniors : 0;',
        'lowIncomeSeniorCents,',
    ],
    "src/tax/states/jurisdictions/nc.ts": [
        'const NC_CHILD_DEDUCTION_BRACKETS: Record<FilingStatus, readonly NcChildDeductionBracket[]> = {',
        'childDeductionBrackets: NC_CHILD_DEDUCTION_BRACKETS,',
        'if (bracket.upToAgiCents === null || agiCents <= bracket.upToAgiCents) {',
        'const ncChildDeductionCents = line(childDeductionPerChildCents * childDeductionCount);',
    ],
}

