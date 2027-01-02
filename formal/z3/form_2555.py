"""Bounded Z3 proofs and concrete evaluator for Form 2555 exclusions, housing and the Foreign Earned Income Tax Worksheet."""

from __future__ import annotations

from z3 import And, If, Implies, Int, Ints, IntVal, Not, Or

from common import concrete_values, parse_tables, read
from schedule_d_worksheet import schedule_d_worksheet_expected

FEIE_LIMIT_CENTS = {2022: 11_200_000, 2023: 12_000_000, 2024: 12_650_000, 2025: 13_000_000, 2026: 13_290_000}
IRS_DAILY_HOUSING_CENTS = {
    2022: (4_910, 9_205, 150, 175),
    2023: (5_260, 9_863, 100, 5),
    2024: (5_530, 10_369, 20, 54),
    2025: (5_699, 10_685, 135, 25),
    2026: (5_826, 10_923, 90, 105),
}
_TABLES: dict | None = None


def _table(year: int, status: str) -> dict:
    global _TABLES
    if _TABLES is None:
        _TABLES = {(t["year"], t["status"]): t for t in parse_tables(read("src/tax/core/params-years.ts"))}
    return _TABLES[(year, status)]


def _max0(v):
    return If(v > 0, v, IntVal(0))


def _min(a, b):
    return If(a < b, a, b)


def _round(num, den, mode: str):
    """Half-up rounding of num/den for nonnegative operands, to cents or whole dollars."""
    if mode == "cents":
        return (2 * num + den) / (2 * den)
    return ((num + 50 * den) / (100 * den)) * 100


def _line(v, mode: str):
    z = IntVal(v) if isinstance(v, int) else v
    return z if mode == "cents" else ((z + 50) / 100) * 100


def form_2555_person_model(c: dict, mode: str, *, cap_housing_by_wages: bool = True):
    year_days = 366 if c["year"] % 4 == 0 else 365
    qualifies = c["days"] > 0 and (c["test"] == "bona_fide_residence" or c.get("ppDays", 0) >= 330)
    days = IntVal(min(c["days"], year_days) if qualifies else 0)
    max_cents = IntVal(FEIE_LIMIT_CENTS[c["year"]])
    limit = _round(max_cents * days, IntVal(year_days), mode)
    base = _round(max_cents * 16 * days, IntVal(100 * year_days), mode)
    cap = (
        _round(max_cents * 30 * days, IntVal(100 * year_days), mode)
        if c.get("highCost") is None
        else _round(IntVal(c["highCost"]) * days, IntVal(year_days), mode)
    )
    wages, se = _line(c["wages"], mode), _line(c["se"], mode)
    fei = wages + se
    housing = _max0(_min(_line(c["expenses"], mode), cap) - base) if qualifies else IntVal(0)
    employer_share = If(
        fei > 0,
        _min(wages, _round(housing * wages, If(fei > 0, fei, IntVal(1)), mode)),
        IntVal(0),
    )
    hx = (employer_share if cap_housing_by_wages else housing) if c.get("electHousing", True) else IntVal(0)
    feie = _min(limit, _max0(fei - hx)) if c.get("electFeie", True) else IntVal(0)
    total = feie + hx
    ded44 = _min(_line(c["ded44"], mode), total)
    deduction_base = If(se > 0, housing - employer_share, IntVal(0))
    deduction_limit = _max0(fei - total)
    current = _min(deduction_base, deduction_limit)
    carry_in = _min(_line(c["prior"], mode), deduction_limit - current)
    ftax = _line(c["ftax"], mode)
    disallowed = If(fei > 0, _min(ftax, _round(ftax * total, If(fei > 0, fei, IntVal(1)), mode)), IntVal(0))
    return {
        "limit": limit, "base": base, "cap": cap, "housing": housing, "hx": hx, "feie": feie, "total": total,
        "net": total - ded44, "deduction": current + carry_in, "carry": deduction_base - current, "disallowed": disallowed,
        "fei": fei, "qualifies": If(days > 0, IntVal(1), IntVal(0)), "days": days, "allocable": ded44,
    }


def capital_gain_excess_model(taxable, gain, s1250, rate28, line10, *, apply_excess: bool = True) -> dict:
    """IRC 911(f)(2)(A): gain above taxable income leaves the stacked worksheet, 28% gain first and unrecaptured 1250 gain next."""
    excess = _max0(gain - taxable) if apply_excess else IntVal(0)
    return {
        "excess": excess, "gain": gain - excess, "rate28": _max0(rate28 - excess),
        "s1250": _max0(s1250 - _max0(excess - rate28)), "line10": _max0(line10 - excess),
    }


def stacked_tax_expected(stack: int, case: dict) -> list[int]:
    """IRC 911(f)(1)(A): tax with the excluded amount added back, less tax on the excluded amount alone."""
    table = _table(case["year"], case["status"])
    ti, gain, s1250, rate28 = case["ti"], case["ncg"], case.get("s1250", 0), case.get("rate28", 0)
    line10 = case["line10"] if case.get("line10") is not None else gain
    edges = (table["ordinary"], table["ltcg"], case["mode"])
    stack = max(0, stack)
    if stack == 0:
        row = schedule_d_worksheet_expected(ti, gain, s1250, rate28, *edges, line10)
        return [row["incomeTaxCents"], row["preferentialTaxCents"], row["ordinaryTaxCents"]]
    if ti <= 0:
        return [0, 0, 0]
    kept = concrete_values(capital_gain_excess_model(*(IntVal(v) for v in (ti, gain, s1250, rate28, line10))))
    line4 = schedule_d_worksheet_expected(ti + stack, kept["gain"], kept["s1250"], kept["rate28"], *edges, kept["line10"])
    line5 = schedule_d_worksheet_expected(stack, 0, 0, 0, *edges)["incomeTaxCents"]
    tax = max(0, line4["incomeTaxCents"] - line5)
    pref = min(line4["preferentialTaxCents"], tax)
    return [tax, pref, tax - pref]


def form_2555_expected(case: dict) -> dict:
    v = concrete_values(form_2555_person_model(case, case["mode"]))
    keys = ("qualifies", "limit", "base", "cap", "housing", "hx", "feie", "net", "deduction", "carry", "disallowed")
    person = [v[k] for k in keys]
    return {"person": person, "tax": stacked_tax_expected(v["net"] + v["deduction"], case)}


def form_2555_cases() -> list[dict]:
    def c(year=2025, status="single", mode="cents", test="bona_fide_residence", days=365, pp_days=None, wages=0, se=0, expenses=0,
          high_cost=None, ded44=0, ftax=0, prior=0, elect_feie=True, elect_housing=True, ti=5_000_000, ncg=0):
        case = {"year": year, "status": status, "mode": mode, "test": test, "days": days, "wages": wages, "se": se,
                "expenses": expenses, "ded44": ded44, "ftax": ftax, "prior": prior, "electFeie": elect_feie,
                "electHousing": elect_housing, "ti": ti, "ncg": ncg}
        if pp_days is not None:
            case["ppDays"] = pp_days
        if high_cost is not None:
            case["highCost"] = high_cost
        return case

    return [
        c(wages=18_000_000, expenses=3_500_000, ti=2_005_000),
        c(year=2022, wages=10_000_000, expenses=4_000_000, ftax=900_000, ti=1_000_000),
        c(year=2023, test="physical_presence", pp_days=330, days=200, wages=9_000_000, expenses=2_000_000),
        c(year=2024, test="physical_presence", pp_days=329, days=300, wages=9_000_000, expenses=2_000_000),
        c(year=2024, days=366, wages=20_000_000, expenses=9_000_000, high_cost=8_400_000, mode="wholeDollar", ti=3_000_049),
        c(year=2026, wages=0, se=16_000_000, expenses=5_000_000, prior=300_000, ti=4_000_000, ncg=500_000),
        c(year=2026, wages=1_000_000, se=14_000_000, expenses=5_000_000, prior=10_000_000, ti=0),
        c(wages=5_000_000, se=1_000_000, expenses=4_500_000, ded44=200_000, ftax=1_234_567, ti=6_000_000, ncg=7_000_000),
        c(wages=20_000_000, expenses=4_000_000, elect_feie=False, ti=10_000_000, status="mfj"),
        c(wages=20_000_000, expenses=4_000_000, elect_housing=False, ti=10_000_000, status="hoh", mode="wholeDollar"),
        c(days=0, wages=9_000_000, expenses=2_000_000),
        c(days=1, wages=9_000_000, expenses=2_000_000, ded44=99_999_999, ftax=1, ti=1),
        c(wages=13_000_001, ti=1, ncg=1),
        c(wages=10_335_002, ti=1, ncg=0),
        c(wages=1, se=1, expenses=1, prior=1, ftax=1, ti=1),
        c(wages=0, ftax=7),
        c(wages=1, ftax=5),
        c(wages=0, se=1, expenses=3_000_000),
        c(wages=1, expenses=3_000_000),
        c(wages=500_000, expenses=5_000_000, elect_feie=False, elect_housing=False, mode="wholeDollar"),
        c(year=2025, status="mfs", wages=30_000_000, se=5_000_000, expenses=9_999_999, high_cost=0, ftax=3_000_000, ti=25_000_000),
        c(year=2025, status="single", wages=5_000_000, se=15_000_000, expenses=3_900_000, ftax=4_000_000, ti=10_000_000),
        c(year=2025, status="single", wages=5_000_000, se=15_000_000, expenses=3_900_000, elect_housing=False, mode="wholeDollar"),
        c(days=0, wages=0, ti=1_192_504),
        c(year=2024, days=183, wages=20_000_000, expenses=5_000_000, ti=3_000_000),
        c(year=2024, days=365, wages=20_000_000, expenses=5_000_000, high_cost=8_400_000, mode="wholeDollar", ti=3_000_000),
        c(year=2022, days=120, wages=15_000_000, expenses=4_000_000, ti=2_000_000, ncg=3_500_000),
        c(year=2025, days=364, wages=20_000_000, expenses=5_000_000, mode="wholeDollar", ti=2_000_000, ncg=5_000_000),
        c(year=2026, days=183, wages=18_000_000, expenses=4_500_000, ti=1_500_000, ncg=4_000_000),
    ]


def prove_form_2555(prove, expect_counterexample) -> None:
    days, wages, se, expenses, prior, ftax, ded44 = Ints("f2555Days f2555Wages f2555Se f2555Exp f2555Prior f2555Ftax f2555Ded")
    bound = 10**9
    domain = And(days >= 1, days <= 365, wages >= 0, wages <= bound, se >= 0, se <= bound, expenses >= 0, expenses <= bound,
                 prior >= 0, prior <= bound, ftax >= 0, ftax <= bound, ded44 >= 0, ded44 <= bound)
    max_cents = IntVal(FEIE_LIMIT_CENTS[2025])
    limit = (2 * max_cents * days + 365) / (2 * 365)
    base = (2 * max_cents * 16 * days + 36_500) / (2 * 36_500)
    cap = (2 * max_cents * 30 * days + 36_500) / (2 * 36_500)
    fei = wages + se
    housing = _max0(_min(expenses, cap) - base)
    employer_share = If(fei > 0, _min(wages, (2 * housing * wages + fei) / (2 * If(fei > 0, fei, IntVal(1)))), IntVal(0))
    hx = employer_share
    feie = _min(limit, _max0(fei - hx))
    total = feie + hx
    deduction_base = If(se > 0, housing - employer_share, IntVal(0))
    current = _min(deduction_base, _max0(fei - total))
    carry_in = _min(prior, _max0(fei - total) - current)
    disallowed = If(fei > 0, _min(ftax, (2 * ftax * total + fei) / (2 * If(fei > 0, fei, IntVal(1)))), IntVal(0))
    prove("Form 2555 exclusions never exceed foreign earned income", [domain, total > fei])
    prove("Form 2555 foreign earned income exclusion never exceeds the prorated 2025 limit", [domain, Or(feie > limit, limit > max_cents)])
    prove("Form 2555 housing deduction stays within foreign earned income left after exclusions", [
        domain, Or(current < 0, carry_in < 0, current + carry_in > _max0(fei - total)),
    ])
    prove("Form 2555 housing exclusion and deduction never exceed the housing amount", [domain, hx + deduction_base > housing])
    prove("Form 2555 disallowed foreign tax never exceeds foreign tax on earned income", [domain, Or(disallowed > ftax, disallowed < 0)])
    loose_hx = housing
    loose_total = _min(limit, _max0(fei - loose_hx)) + loose_hx
    expect_counterexample("Form 2555 housing exclusion without the employer-provided amount cap", [domain, Not(loose_total <= fei)])
    prove_daily_rate_proration(prove, expect_counterexample)
    prove_feitw_line2b(prove, expect_counterexample)
    prove_capital_gain_excess(prove, expect_counterexample)


def _abs(v):
    return If(v >= 0, v, -v)


def prove_daily_rate_proration(prove, expect_counterexample) -> None:
    """IRS Form 2555 printed daily rates for Lines 29b and 32 vs exact rational proration across 2022-2026."""
    days = Int("f2555DailyDays")
    for year, (daily_base, daily_cap, max_base_drift, max_cap_drift) in IRS_DAILY_HOUSING_CENTS.items():
        year_days = 366 if year % 4 == 0 else 365
        max_cents = IntVal(FEIE_LIMIT_CENTS[year])
        full_base = (max_cents * 16) / 100
        full_cap = (max_cents * 30) / 100
        prove(f"Form 2555 {year} IRS printed daily rates match rounded 16% and 30% annual rates", [
            Or(_round(full_base, IntVal(year_days), "cents") != daily_base, _round(full_cap, IntVal(year_days), "cents") != daily_cap),
        ])
        in_year = And(days >= 0, days <= year_days)
        for mode in ("cents", "wholeDollar"):
            exact_base = _round(max_cents * 16 * days, IntVal(100 * year_days), mode)
            exact_cap = _round(max_cents * 30 * days, IntVal(100 * year_days), mode)
            printed_base = If(days == year_days, _line(full_base, mode), _line(IntVal(daily_base) * days, mode))
            printed_cap = If(days == year_days, _line(full_cap, mode), _line(IntVal(daily_cap) * days, mode))
            base_bound = _min((days + 1) / 2, IntVal(max_base_drift)) if mode == "cents" else IntVal(200)
            cap_bound = _min((days + 1) / 2, IntVal(max_cap_drift)) if mode == "cents" else IntVal(200)
            prove(f"Form 2555 {year} ({mode}) exact proration matches full-year and stays within IRS daily-rate drift", [
                in_year,
                Not(And(
                    Implies(Or(days == 0, days == year_days), And(exact_base == printed_base, exact_cap == printed_cap)),
                    _abs(exact_base - printed_base) <= base_bound,
                    _abs(exact_cap - printed_cap) <= cap_bound,
                )),
            ])
    high_cost = Int("f2555HighCost")
    for year_days in (365, 366):
        hc_domain = And(days >= 1, days < year_days, high_cost >= 0, high_cost <= 10**8)
        daily_hc = _round(high_cost, IntVal(year_days), "cents")
        for mode in ("cents", "wholeDollar"):
            exact_hc = _round(high_cost * days, IntVal(year_days), mode)
            printed_hc = _line(daily_hc * days, mode)
            bound = (days + 1) / 2 if mode == "cents" else IntVal(200)
            prove(f"Form 2555 high-cost locality daily-rate drift over {year_days} days ({mode})", [
                hc_domain, _abs(exact_hc - printed_hc) > bound,
            ])
    expect_counterexample("Form 2555 leap year 2024 prorated over 365 days misses IRS daily rates", [
        Or(_round(IntVal(2_024_000), IntVal(365), "cents") != 5_530, _round(IntVal(3_795_000), IntVal(365), "cents") != 10_369),
    ])
    expect_counterexample("Form 2555 multiplying 2025 daily base by 365 without full-year rule overshoots $20,800", [
        IntVal(5_699) * 365 != IntVal(2_080_000),
    ])
    expect_counterexample("Form 2555 part-year 2025 exact proration differs from IRS printed daily rate", [
        days >= 1, days < 365, _round(IntVal(13_000_000) * 16 * days, IntVal(36_500), "cents") != IntVal(5_699) * days,
    ])


def prove_feitw_line2b(prove, expect_counterexample) -> None:
    """Form 1040 FEITW Line 2b/2c zero floor and negative ordinary-taxable capital gain excess."""
    line1, line2a, line2b, gain, s1250, rate28, line10 = Ints("fwL1 fwL2a fwL2b fwGain fw1250 fw28 fwL10")
    domain = And(line1 > 0, line2a >= 0, line2b >= 0, s1250 >= 0, rate28 >= 0, line10 >= s1250 + rate28, gain >= line10)
    line2c = _max0(line2a - line2b)
    line3 = line1 + line2c
    kept = capital_gain_excess_model(line1, gain, s1250, rate28, line10)
    prove("FEITW Line 2c floors Line 2a minus Line 2b at zero and keeps Line 3 at least Line 1", [
        domain, Not(And(
            line2c >= 0, line3 >= line1,
            Implies(line2b >= line2a, And(line2c == 0, line3 == line1)),
            line3 - kept["gain"] >= line2c,
            Implies(gain > line1, And(kept["gain"] == line1, line3 - kept["gain"] == line2c)),
        )),
    ])
    expect_counterexample("FEITW without Line 2c zero floor undertaxes when Line 2b exceeds Line 2a", [
        domain, line1 + (line2a - line2b) < line1,
    ])


def prove_capital_gain_excess(prove, expect_counterexample) -> None:
    taxable, stack, gain, s1250, rate28, line10 = Ints("cgeTi cgeStack cgeGain cge1250 cge28 cgeLine10")
    domain = And(taxable > 0, stack > 0, s1250 >= 0, rate28 >= 0, line10 >= s1250 + rate28, gain >= line10)
    kept = capital_gain_excess_model(taxable, gain, s1250, rate28, line10)
    prove("Form 2555 stacking never taxes excluded income at capital gain rates", [
        domain, Or(taxable + stack - kept["gain"] < stack, kept["gain"] > taxable, kept["gain"] < 0),
    ])
    removed = (rate28 - kept["rate28"]) + (s1250 - kept["s1250"])
    prove("the capital gain excess removes 28 percent gain and then unrecaptured section 1250 gain", [
        domain, Not(And(
            removed == _min(kept["excess"], rate28 + s1250), kept["rate28"] + kept["s1250"] <= kept["line10"], kept["line10"] <= kept["gain"],
            Or(kept["rate28"] == 0, kept["s1250"] == s1250),
        )),
    ])
    prove("stacking leaves gains alone when taxable income covers them", [
        domain, gain <= taxable, Or(kept["gain"] != gain, kept["rate28"] != rate28, kept["s1250"] != s1250, kept["line10"] != line10),
    ])
    ignored = capital_gain_excess_model(taxable, gain, s1250, rate28, line10, apply_excess=False)
    expect_counterexample("Form 2555 stacking without the IRC 911(f)(2) capital gain excess", [domain, taxable + stack - ignored["gain"] < stack])
