"""Form 8962 applicable-figure rounding, the 400% cliff, and repayment caps."""

from fractions import Fraction
from itertools import product
from pathlib import Path

from z3 import And, Bool, If, Implies, Int, Not, Or, Real, ToInt

from common import expect_counterexample, prove
from form_8962 import FORM_8962_FPL, FORM_8962_REPAYMENT_CAPS, _IRA_8962_TIERS, _STATUTORY_2026_8962_TIERS
from graduated_replay import replay_bun_cases

TIERS = (_IRA_8962_TIERS, _STATUTORY_2026_8962_TIERS)
REGIONS = ("contiguous", "alaska", "hawaii")
CAP_FIELDS = ("under200Cents", "under300Cents", "under400Cents")
TIER_FIELDS = ("minFplPercent", "maxFplPercent", "startBps", "endBps")


def prove_form_8962_params() -> None:
    fpl = Real("fpl")
    floored = ToInt(fpl)
    clamped = If(floored < 0, 0, floored)

    for cliff, tiers in zip((False, True), TIERS, strict=True):
        above = -1 if cliff else 850
        endpoint = tiers[-1][3]

        def model(mutant=""):
            point = floored if mutant == "skip_negative_clamp" else clamped
            interpolation = above
            for lo, hi, start, end in reversed(tiers):
                span = hi - lo
                numerator = 2 * (end - start) * (point - lo)
                adjustment = 0 if mutant == "truncate_interpolation" else span
                interpolation = If(And(point >= lo, point < hi), start + (numerator + adjustment) / (2 * span), interpolation)
            return If(fpl >= 400 if mutant == "exclude_exact_400" else fpl > 400, above,
                      If(fpl == 400, endpoint, interpolation))

        def law(bps):
            clauses = [
                Implies(fpl < 0, bps == tiers[0][2]),
                Implies(fpl == 400, bps == endpoint),
                Implies(fpl > 400, bps == above),
            ]
            for lo, hi, start, end in tiers:
                span = hi - lo
                twice_residual = (bps - start) * 2 * span - 2 * (end - start) * (floored - lo)
                clauses.append(Implies(And(fpl >= lo, fpl < hi), And(
                    bps >= start, bps <= end, twice_residual > -span, twice_residual <= span,
                )))
            return And(*clauses)

        label = "2026 statutory" if cliff else "IRA enhanced"
        prove(f"Form 8962 {label} applicable figure respects exact 400% and nearest-basis-point rounding", [Not(law(model()))])
        mutants = ("skip_negative_clamp", "truncate_interpolation", "exclude_exact_400") if cliff else ("skip_negative_clamp", "truncate_interpolation")
        for mutant in mutants:
            expect_counterexample(f"Form 8962 {label} {mutant}", [Not(law(model(mutant)))])

    post_repeal = Bool("post_repeal")
    low, mid, high = Int("low"), Int("mid"), Int("high")

    def cap_model(mutant=""):
        return If(Or(And(post_repeal, mutant != "retain_repealed_caps"), fpl >= 400), -1,
                  If(fpl <= 200 if mutant == "inclusive_200" else fpl < 200, low, If(fpl < 300, mid, high)))

    def cap_law(cap):
        return And(
            Implies(Or(post_repeal, fpl >= 400), cap == -1),
            Implies(And(Not(post_repeal), fpl < 200), cap == low),
            Implies(And(Not(post_repeal), fpl >= 200, fpl < 300), cap == mid),
            Implies(And(Not(post_repeal), fpl >= 300, fpl < 400), cap == high),
        )

    domain = [low > 0, mid > low, high > mid]
    prove("Form 8962 repayment bands are half-open and absent after repeal", [*domain, Not(cap_law(cap_model()))])
    for mutant in ("retain_repealed_caps", "inclusive_200"):
        expect_counterexample(f"Form 8962 {mutant}", [*domain, Not(cap_law(cap_model(mutant)))])


def form_8962_params_sync_cases() -> list[dict]:
    years = tuple(FORM_8962_FPL)
    boundaries = (0, 133, 150, 200, 250, 300, 400)
    points = sorted({-99, 501, *range(401), *(b + d for b, d in product(boundaries, (-0.25, 0.25)))})
    return [*(dict(kind="table", year=year) for year in years),
            *(dict(kind="calculate", year=year, fpl=fpl) for year, fpl in product(years, points)),
            *(dict(kind="syntheticTiers", year=2026, fpl=fpl, has400Cliff=cliff)
              for fpl, cliff in product((-1, 1, 400), (False, True)))]


def form_8962_params_sync_expected(case: dict) -> dict:
    if case["kind"] == "syntheticTiers":
        at_400 = 900 if case["has400Cliff"] else 950
        return dict(bps={-1: 200, 1: 201, 400: at_400}[case["fpl"]], single=None, other=None)
    year = case["year"]
    cliff = year == 2026
    tiers = TIERS[cliff]
    caps = FORM_8962_REPAYMENT_CAPS[year]
    if case["kind"] == "table":
        return dict(regions=list(REGIONS), statuses={
            status: dict(eligibleByDefault=status != "mfs", repaymentCapTier="single" if status == "single" else "other")
            for status in ("single", "mfj", "hoh", "mfs")
        }, params=dict(
            fpl={region: dict(baseCents=base, incrementCents=increment) for region, (base, increment) in FORM_8962_FPL[year].items()},
            has400Cliff=cliff, tiers=[dict(zip(TIER_FIELDS, tier, strict=True)) for tier in tiers],
            atOrAbove400Bps=None if cliff else 850,
            repaymentCaps=None if caps is None else {tier: dict(zip(CAP_FIELDS, amounts, strict=True)) for tier, amounts in caps.items()},
        ))
    fpl = case["fpl"]
    if fpl >= 400:
        bps = None if cliff and fpl > 400 else tiers[-1][3]
    else:
        point = max(0, int(fpl))
        lo, hi, start, end = next(tier for tier in tiers if tier[0] <= point < tier[1])
        exact = Fraction((hi - point) * start + (point - lo) * end, hi - lo)
        bps = int(exact + Fraction(1, 2))
    band = sum(fpl >= threshold for threshold in (200, 300))
    return dict(bps=bps, single=None if caps is None or fpl >= 400 else caps["single"][band],
                other=None if caps is None or fpl >= 400 else caps["other"][band])


def replay_form_8962_params() -> None:
    replay_bun_cases(Path(__file__).with_name("bun_sync_form_8962_params.js"), form_8962_params_sync_cases(),
                     form_8962_params_sync_expected, "form-8962-params")


if __name__ == "__main__":
    prove_form_8962_params()
    replay_form_8962_params()
