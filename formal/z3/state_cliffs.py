"""State resident wage-only worksheet slices, in integer cents."""

from z3 import And, If, Implies

from common import _line_nonneg as line, _max0 as pos, _min2 as low, _round_nonneg as rate

def near(*edges):
    return sorted({edge + offset for edge in edges for offset in (-100, -51, -1, 0, 1, 49, 50, 99, 100)})


def slices(taxable, edges):
    lower = 0
    for upper in edges:
        yield pos(low(taxable, upper) - lower)
        lower = upper
    yield pos(taxable - lower)


def ny(raw, mode, broken):
    agi = line(raw, mode)
    taxable = agi - 800_000
    r = [39_000, 44_000, 51_500, 54_000, 59_000, 68_500]
    edges = [0, 850_000, 1_170_000, 1_390_000, 8_065_000, 21_540_000]
    bases = [0, 33_200, 47_300, 58_600, 419_100, 1_214_100]
    bracket = bases[0] + rate(taxable * r[0], 1_000_000, mode)
    for lower, base, millionths in zip(edges[1:], bases[1:], r[1:]):
        bracket = If(taxable > lower, base + rate(pos(taxable - lower) * millionths, 1_000_000, mode), bracket)
    flat = rate(taxable * 59_000, 1_000_000, mode)
    first = agi - 10_765_000
    second = agi - 21_540_000
    first_frac = rate(low(5_000_000, pos(first)) * 10_000, 5_000_000, "cents")
    second_frac = rate(low(5_000_000, pos(second)) * 10_000, 5_000_000, "cents")
    carry = 0 if broken == 'carry' else 56_700
    supplemental = If(taxable <= 21_540_000,
                      rate((flat - bracket) * (0 if broken == 'phase' else first_frac), 10_000, mode),
                      carry + rate(204_700 * second_frac, 10_000, mode))
    tax = bracket + supplemental
    law = And(
        Implies(agi <= 10_765_000, tax == bracket),
        Implies(And(agi >= 15_765_000, taxable <= 21_540_000), tax == flat),
        Implies(taxable > 21_540_000, supplemental >= 56_700),
        Implies(agi >= 26_540_000, supplemental == 261_400),
    )
    return {"33": agi, "38": taxable, "39": tax}, law


def ny_first(raw, mode, broken):
    return ny(raw, mode, "phase" if broken else None)


def ny_second(raw, mode, broken):
    return ny(raw, mode, "carry" if broken else None)


def _ct_recapture(raw, mode, broken, late):
    agi = line(raw, mode)
    specs = ([(10_500_000, 500_000, 2_500, 25_000)] if late else []) + [
        (20_000_000, 500_000, 9_000, 270_000),
        (50_000_000, 500_000, 5_000, 45_000),
    ]
    parts = [low(cap, ((pos(agi - start) + (0 if broken else width - 1)) / width) * step)
             for start, width, step, cap in specs]
    recapture = sum(parts)
    laws = []
    for part, (start, width, step, cap) in zip(parts, specs, strict=True):
        distance = agi - start
        laws.extend([
            part >= 0, part <= cap,
            Implies(distance <= 0, part == 0),
            Implies(And(distance > 0, distance <= width), part == step),
            Implies(And(distance > 0, part < cap),
                    And((part / step) * width >= distance, (part / step - 1) * width < distance)),
            Implies(distance > (cap // step - 1) * width, part == cap),
        ])
    return {"1": agi, "6": recapture}, And(*laws)


def ct_recapture(raw, mode, broken):
    return _ct_recapture(raw, mode, broken, True)


def ct_pre_cut(raw, mode, broken):
    return _ct_recapture(raw, mode, broken, False)


def ct_exemption(raw, mode, broken):
    agi = line(raw, mode)
    base, start, step = 1_500_000, 3_000_000, 100_000
    excess = pos(agi - start)
    reduction = low(base, ((excess + (0 if broken else step - 1)) / step) * step)
    exemption = base - reduction
    taxable = pos(agi - exemption)
    return {"1": agi, "2": exemption, "3": taxable}, And(
        exemption >= 0, exemption <= base,
        Implies(agi <= start, exemption == base),
        Implies(And(agi > start, agi <= start + step), exemption == base - step),
        Implies(And(excess > 0, exemption > 0), And(reduction >= excess, reduction < excess + step)),
        Implies(agi > start + base - step, exemption == 0),
    )


NE_EDGES = [413_000, 2_476_000, 3_990_000]
NE_BASES = [0, 10_160, 82_571, 151_458]
NE_RATES = [24_600, 35_100, 45_500, 45_500]


def _ne_tax(taxable, broken):
    lower = [0, *NE_EDGES]
    tax = (0 if broken else NE_BASES[-1]) + rate(pos(taxable - lower[-1]) * NE_RATES[-1], 1_000_000, "cents")
    for i in range(2, -1, -1):
        marginal = rate(pos(taxable - lower[i]) * NE_RATES[i], 1_000_000, "cents")
        amount = low((0 if broken else NE_BASES[i]) + marginal, NE_BASES[i + 1])
        tax = If(taxable <= NE_EDGES[i], amount, tax)
    return tax


def ne(raw, mode, broken):
    taxable = pos(line(raw, mode) - 885_000)
    tax = _ne_tax(taxable, broken)
    successor = _ne_tax(taxable + 1, broken)
    return {"6": taxable, "7": line(tax, mode)}, And(
        tax >= 0, successor >= tax, successor <= tax + 1,
        *(Implies(taxable == edge, tax == base) for edge, base in zip(NE_EDGES, NE_BASES[1:], strict=True)),
        *(Implies(taxable == edge + 100, tax == base + (r + 5_000) // 10_000)
          for edge, base, r in zip(NE_EDGES, NE_BASES[1:], NE_RATES[1:], strict=True)),
    )


AR_LOWER, AR_UPPER, AR_BASE, AR_STD = 9_750_000, 10_050_000, 363_500, 254_000


def _ar_bracket_tax(taxable, broken):
    lower = sum(rate(x * r, 1_000_000, "cents") for x, r in zip(
        slices(taxable, [579_900, 1_149_900, 1_649_900, 2_719_900]), [0, 20_000, 30_000, 34_000, 37_000],
    ))
    lower_join = 323_590  # first high-schedule value at lowerLimit + one cent
    bands = (taxable - AR_LOWER + 9_999) / 10_000
    adjustment = pos((31_000 if broken == 'lower' else 29_000) - (bands - 1) * 1_000)
    transitional = low(rate(taxable * 37_000, 1_000_000, "cents") - 8_160 - adjustment, AR_BASE)
    top = (AR_BASE - 1_000 if broken == 'high' else AR_BASE) + rate((taxable - AR_UPPER) * 37_000, 1_000_000, "cents")
    return If(taxable <= AR_LOWER, low(lower, lower_join),
              If(taxable < AR_UPPER, transitional, top))


def _ar_tax(taxable, broken):
    dollars = taxable / 100
    band_start = If(dollars < 75_001, (dollars / 100) * 100, ((dollars - 1) / 100) * 100 + 1)
    midpoint_tax = _ar_bracket_tax((band_start + 50) * 100, broken)
    table_tax = ((midpoint_tax + 50) / 100) * 100
    return If(dollars > 100_500, _ar_bracket_tax(taxable, broken), table_tax)


def _ar(raw, mode, broken):
    taxable = line(raw, mode) - AR_STD
    tax = _ar_tax(taxable, broken)
    next_tax = _ar_tax(taxable + 1, broken)
    next_dollar_tax = _ar_tax(taxable + 100, broken)
    return {"5": taxable, "6": line(tax, mode)}, And(
        tax >= 0, next_tax >= tax, next_dollar_tax >= tax,
        Implies(taxable == AR_LOWER, tax == 322_700),
        Implies(taxable == AR_UPPER, tax == AR_BASE),
        Implies(taxable < AR_UPPER, tax <= AR_BASE),
    )


def ar_lower(raw, mode, broken):
    return _ar(raw, mode, "lower" if broken else None)


def ar_top(raw, mode, broken):
    return _ar(raw, mode, "high" if broken else None)


CLIFF_CASES = [
    ("NY first supplemental phase", "NY", 2026, "single", ny_first, 10_700_000, 22_340_000,
     [*near(10_765_000, 10_765_250, 15_765_000), 22_340_000], {}),
    ("NY second supplemental phase", "NY", 2026, "single", ny_second, 22_339_900, 30_000_000,
     near(22_340_000, 26_540_000), {}),
    ("CT recapture late", "CT", 2026, "single", ct_recapture, 10_000_000, 57_000_000,
     near(10_500_000, 11_000_000, 15_000_000, 20_000_000, 34_500_000, 50_000_000, 54_000_000), {}),
    ("CT pre-cut recapture", "CT", 2023, "single", ct_pre_cut, 10_000_000, 57_000_000,
     near(10_500_000, 20_000_000, 34_500_000, 50_000_000, 54_000_000), {}),
    ("CT personal exemption", "CT", 2026, "single", ct_exemption, 2_900_000, 4_600_000,
     near(3_000_000, 3_100_000, 4_400_000, 4_500_000), {}),
    ("NE scheduled bracket joins", "NE", 2026, "single", ne, 1_000_000, 5_000_000,
     near(*(edge + 885_000 for edge in NE_EDGES)), {}),
    ("AR regular-to-transition join", "AR", 2026, "single", ar_lower, 9_950_000, 10_500_000,
     near(AR_LOWER + AR_STD, AR_LOWER + AR_STD + 10_000), {}),
    ("AR transition-to-top join", "AR", 2026, "single", ar_top, 10_250_000, 10_360_000,
     near(AR_UPPER + AR_STD, AR_UPPER + AR_STD + 100), {}),
]

# Arkansas reads its tax from $100 table bands. Cutting the wage domain on those band edges leaves
# one band (and its successor) per query, so no strategy has to search all of them at once.
_AR_BAND_CUTS = range(AR_STD + 100, 10_500_001, 10_000)
CLIFF_CUTS = {"AR regular-to-transition join": _AR_BAND_CUTS, "AR transition-to-top join": _AR_BAND_CUTS}


def segments(lo, hi, cuts):
    starts = [lo, *sorted({cut for cut in cuts if lo < cut <= hi})]
    return list(zip(starts, [start - 1 for start in starts[1:]] + [hi], strict=True))


CLIFF_ANCHORS = {
    "src/tax/states/jurisdictions/ny.ts": [
        'single: [8_500, 11_700, 13_900, 80_650, 215_400, 1_077_550, 5_000_000, 25_000_000],',
        '2026: [39_000, 44_000, 51_500, 54_000, 59_000, 68_500, 96_500, 103_000, 109_000],',
        'single: [567, 2_047, 30_172, 32_500]',
        'if (agiCents <= RECAPTURE_START_CENTS) return 0;',
        'const phaseTenThousandths = mulRateHalfUp(phaseCents, 10_000, RECAPTURE_RANGE_CENTS);',
    ],
    "src/tax/states/jurisdictions/ct.ts": [
        'single: [15_000, 30_000],',
        '[200_000, 5_000, 90, 2_700],',
        '[500_000, 5_000, 50, 450],',
        'single: [105_000, 5_000, 25, 250],',
        'year >= 2024 ? [CT_RECAPTURE_RATE_CUT[status], ...CT_RECAPTURE_BASE[status]]',
    ],
    "src/tax/states/jurisdictions/ne.ts": [
        'const RATES_2026 = [24_600, 35_100, 45_500, 45_500];',
        'single: taxSchedule([4_130, 24_760, 39_900], RATES_2026, [0, 10_160, 82_571, 151_458]),',
        '2026: { single: 8_850, mfj: 17_700, hoh: 12_950 },',
    ],
    "src/tax/states/jurisdictions/ar-regular-tax.ts": [
        'lowerBrackets: regularBrackets([5_799, 11_499, 16_499, 27_199], 37_000),',
        'upperSubtractionCents: 8_160,',
        'highIncome: { thresholdDollars: 100_500, baseTaxCents: 363_500 },',
        'upperIncomeTaxCents(lowerLimitCents + 1, schedule),',
    ],
}
