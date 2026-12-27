"""IRC 32(b) and 32(j) credit tables rebuilt from the published dollar amounts for each year."""

from __future__ import annotations

from z3 import And, Int, IntVal, Ints, Not

from common import _min2, _round_nonneg, concrete_values, expect_counterexample, prove
from eic import EIC_CREDIT_RATE_BPS, EIC_PHASEOUT_RATE_BPS

__all__ = ["cases", "expected", "proof"]
SCALE = 10_000
# Rev. Proc. 2021-45, 2022-38, 2023-34, 2024-40 and 2025-32: investment limit, earned income amounts, phaseout thresholds in dollars.
PUBLISHED = {
    2022: (10_300, (7_320, 10_980, 15_410, 15_410), (9_160, 20_130, 20_130, 20_130), (15_290, 26_260, 26_260, 26_260)),
    2023: (11_000, (7_840, 11_750, 16_510, 16_510), (9_800, 21_560, 21_560, 21_560), (16_370, 28_120, 28_120, 28_120)),
    2024: (11_600, (8_260, 12_390, 17_400, 17_400), (10_330, 22_720, 22_720, 22_720), (17_250, 29_640, 29_640, 29_640)),
    2025: (11_950, (8_490, 12_730, 17_880, 17_880), (10_620, 23_350, 23_350, 23_350), (17_730, 30_470, 30_470, 30_470)),
    2026: (12_200, (8_680, 13_020, 18_290, 18_290), (10_860, 23_890, 23_890, 23_890), (18_140, 31_160, 31_160, 31_160)),
}
PRINTED_CREDIT_YEAR = 2024
JOINT_RETURN, SEPARATE_RETURN = "mfj", "mfs"


def whole_dollars(num, den):
    return _round_nonneg(num, den, "wholeDollar")


def largest_credit(earned, rate):
    """IRC 32(a)(1): the credit percentage of the earned income amount, printed in whole dollars."""
    return whole_dollars(earned * rate, SCALE)


def completed_phaseout(earned, threshold, rate, withdrawal, printed_credit, *, skip_threshold=False):
    """The income at which IRC 32(a)(2) withdraws the whole credit."""
    credit = largest_credit(earned, rate) * SCALE if printed_credit else earned * rate
    start = 0 if skip_threshold else threshold
    return whole_dollars(start * withdrawal + credit, withdrawal)


def prove_credit_before_end(year, index, status, starts):
    """The table never prints a negative credit for income below the completed phaseout."""
    _limit, earned, *_ = PUBLISHED[year]
    amount, start = earned[index] * 100, starts[index] * 100
    rate, withdrawal = EIC_CREDIT_RATE_BPS[index], EIC_PHASEOUT_RATE_BPS[index]
    printed = year >= PRINTED_CREDIT_YEAR
    end = concrete_values({"end": completed_phaseout(IntVal(amount), start, rate, withdrawal, printed)})["end"]
    credit = largest_credit(IntVal(amount), rate) * SCALE if printed else IntVal(amount * rate)
    dollars = Int("eyt_dollars")
    band = (dollars / 50) * 5_000
    middle = _min2(band + 2_500, (band + end) / 2)
    domain = [dollars >= 0, band >= start]
    left = credit - (middle - start) * withdrawal
    prove(f"{year} {status} table credit with tier {index} children stays positive before income {end}", [*domain, dollars * 100 < end, left <= 0])
    expect_counterexample(f"{year} {status} table credit with tier {index} children past income {end}", [*domain, left <= 0])


def proof():
    for year, (_limit, _earned, other, joint) in PUBLISHED.items():
        for index in range(len(EIC_CREDIT_RATE_BPS)):
            prove_credit_before_end(year, index, "single", other)
            prove_credit_before_end(year, index, "joint", joint)
    earned, threshold, more = Ints("eyt_earned eyt_threshold eyt_more")
    domain = [earned > 0, earned % 1_000 == 0, threshold > 0, threshold % 1_000 == 0, more > 0, more % 1_000 == 0]
    for rate, withdrawal in zip(EIC_CREDIT_RATE_BPS, EIC_PHASEOUT_RATE_BPS, strict=True):
        credit = largest_credit(earned, rate)
        for printed in (False, True):
            end = completed_phaseout(earned, threshold, rate, withdrawal, printed)
            left = SCALE * credit - (end - threshold) * withdrawal
            prove(f"{rate} bps credit is withdrawn within a dollar of the completed phaseout printed={printed}", [
                *domain, Not(And(left <= 50 * (withdrawal + SCALE), left >= -50 * (withdrawal + SCALE), end > threshold)),
            ])
            prove(f"{rate} bps joint threshold increase moves the completed phaseout by the same amount printed={printed}", [
                *domain, completed_phaseout(earned, threshold + more, rate, withdrawal, printed) != end + more,
            ])
        wrong = completed_phaseout(earned, threshold, rate, withdrawal, True, skip_threshold=True)
        expect_counterexample(f"{rate} bps phaseout measured from zero income", [
            *domain, SCALE * credit - (wrong - threshold) * withdrawal > 50 * (withdrawal + SCALE),
        ])


def cases():
    return [{"year": year} for year in PUBLISHED] + [{"status": status} for status in ("single", "hoh", JOINT_RETURN, SEPARATE_RETURN)]


def expected(case):
    if "status" in case:
        return {"jointThresholds": case["status"] == JOINT_RETURN, "mfsRestricted": case["status"] == SEPARATE_RETURN}
    limit, earned, other, joint = PUBLISHED[case["year"]]
    printed = case["year"] >= PRINTED_CREDIT_YEAR
    rows = list(zip(earned, EIC_CREDIT_RATE_BPS, EIC_PHASEOUT_RATE_BPS, strict=True))

    def ends(thresholds):
        solved = {
            index: completed_phaseout(IntVal(amount * 100), start * 100, rate, withdrawal, printed)
            for index, ((amount, rate, withdrawal), start) in enumerate(zip(rows, thresholds, strict=True))
        }
        return list(concrete_values(solved).values())

    return {
        "creditRateBps": list(EIC_CREDIT_RATE_BPS),
        "phaseoutRateBps": list(EIC_PHASEOUT_RATE_BPS),
        "investmentIncomeLimitCents": limit * 100,
        "earnedIncomeAmountCents": [amount * 100 for amount in earned],
        "maxCreditCents": list(concrete_values({index: largest_credit(IntVal(amount * 100), rate) for index, (amount, rate, _) in enumerate(rows)}).values()),
        "phaseoutStartOtherCents": [start * 100 for start in other],
        "phaseoutStartJointCents": [start * 100 for start in joint],
        "completedPhaseoutOtherCents": ends(other),
        "completedPhaseoutJointCents": ends(joint),
    }
