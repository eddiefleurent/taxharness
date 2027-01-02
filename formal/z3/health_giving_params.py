"""Age-tiered qualified LTC allowance and annual health and giving tables."""

from itertools import product
from pathlib import Path

from z3 import And, Bool, If, Implies, Int, Not, Or

from common import expect_counterexample, prove
from form_8962 import FORM_8962_FPL
from graduated_replay import replay_bun_cases


def prove_health_giving_params() -> None:
    age, paid, prior = Int("age"), Int("paid"), Int("prior")
    known_age, qualified = Bool("known_age"), Bool("qualified")
    a, b, c, d, e = [Int(f"cap_{i}") for i in range(5)]
    domain = [a > 0, b > a, c > b, d > c, e > d]

    def model(mutant=""):
        cap = If(Or(Not(known_age), age < 40 if mutant == "strict_40" else age <= 40), a,
                 If(age <= 50, b, If(age <= 60, c, If(age <= 70, d, e))))
        positive_paid = If(paid > 0, paid, 0)
        active = And(Or(qualified, mutant == "ignore_qualification"), positive_paid > 0)
        effective_prior = If(Or(Not(active), prior > 0, mutant == "allow_negative_prior"), prior, 0)
        available = cap - effective_prior
        remaining = If(available > 0, available, 0)
        use_paid = positive_paid >= remaining if mutant == "ignore_lesser" else positive_paid <= remaining
        allowed = If(active, If(use_paid, positive_paid, remaining), 0)
        return cap, remaining, allowed, positive_paid - allowed

    def law(result):
        cap, rest, allowed, disallowed = result
        return And(
            Implies(Or(Not(known_age), age <= 40), cap == a),
            Implies(And(known_age, age >= 41, age <= 50), cap == b),
            Implies(And(known_age, age >= 51, age <= 60), cap == c),
            Implies(And(known_age, age >= 61, age <= 70), cap == d),
            Implies(And(known_age, age >= 71), cap == e),
            rest >= 0, allowed >= 0, disallowed >= 0,
            Implies(paid > 0, allowed + disallowed == paid),
            Implies(paid <= 0, And(allowed == 0, disallowed == 0)),
            Implies(Not(qualified), allowed == 0),
            Implies(And(qualified, paid > 0), And(
                rest <= cap, allowed <= rest, Or(allowed == rest, disallowed == 0),
                Implies(prior <= 0, rest == cap),
                Implies(And(prior >= 0, prior <= cap), prior + rest == cap),
                Implies(prior >= cap, allowed == 0),
            )),
            Implies(And(Or(Not(qualified), paid <= 0), prior < cap), rest + prior == cap),
        )

    prove("LTC age bands and qualified premium allowance conserve paid cents without exceeding the remaining cap", [*domain, Not(law(model()))])
    for mutant in ("strict_40", "ignore_qualification", "allow_negative_prior", "ignore_lesser"):
        expect_counterexample(f"LTC premium cap {mutant}", [*domain, Not(law(model(mutant)))])


AGE_FIELDS = ("age40OrUnderCents", "age41To50Cents", "age51To60Cents", "age61To70Cents", "ageOver70Cents")
YEAR_DOLLARS = {
    2022: ((450, 850, 1690, 4510, 5640), 390, 0, 16000, "2021-45", "2021-61"),
    2023: ((480, 890, 1790, 4770, 5960), 420, 50000, 17000, "2022-38", "2022-55"),
    2024: ((470, 880, 1760, 4710, 5880), 410, 53000, 18000, "2023-34", "2023-75"),
    2025: ((480, 900, 1800, 4810, 6020), 420, 54000, 19000, "2024-40", "2024-80"),
    2026: ((500, 930, 1860, 4960, 6200), 430, 55000, 19000, "2025-32", "2025-67"),
}


def _age_cap(year: int, age: int = 0) -> int:
    band = sum(age > upper for upper in (40, 50, 60, 70))
    return YEAR_DOLLARS[year][0][band] * 100


def health_giving_params_sync_cases() -> list[dict]:
    cases = [dict(kind="year", year=year) for year in YEAR_DOLLARS]
    for year, age in product(YEAR_DOLLARS, (None, 0, 40, 41, 50, 51, 60, 61, 70, 71, 99)):
        cap = _age_cap(year, age or 0)
        base = dict(kind="ltc", year=year) | ({"age": age} if age is not None else {})
        situations = (
            *product((-1, 0, 1, cap - 1, cap, cap + 1), (None, False, True), (None, -7, 0, 1, cap - 1, cap, cap + 1)),
        ) if age == 60 else ((cap + 1, None, None), (cap - 1, True, 1), (1, False, 0))
        for paid, qualified, prior in situations:
            cases.append(base | dict(paid=paid) | ({"qualified": qualified} if qualified is not None else {}) |
                         ({"prior": prior} if prior is not None else {}))
    return cases


def health_giving_params_sync_expected(case: dict) -> dict:
    year = case["year"]
    if case["kind"] == "year":
        tiers, per_diem, split, able, procedure, notice = YEAR_DOLLARS[year]
        poverty = {region: base for region, (base, _) in FORM_8962_FPL[year].items()}
        return dict(params=dict(
            sources=dict(revenueProcedure=f"Rev. Proc. {procedure}", retirementNotice=f"Notice {notice}", hhsPovertyYear=year - 1),
            ltcAgeCaps=dict(zip(AGE_FIELDS, (dollars * 100 for dollars in tiers), strict=True)),
            acceleratedDeathBenefitDailyPerDiemCapCents=100 * per_diem, qcdSplitInterestCapCents=100 * split,
            volunteerMileageRateCentsPerMile=14, ableAnnualBaseCapCents=100 * able,
            ablePovertyLine={f"{region}Cents": base for region, base in poverty.items()},
        ), defaultPoverty=poverty["contiguous"], **poverty)
    annual = _age_cap(year, case.get("age", 0))
    paid, prior, qualified = max(0, case["paid"]), case.get("prior", 0), case.get("qualified", True)
    if qualified and paid:
        available = max(0, annual - max(0, prior))
        disallowed = max(0, paid - available)
    else:
        available, disallowed = max(0, annual - prior), paid
    return dict(annualCapCents=annual, remainingCapCents=available, allowedCents=paid - disallowed, disallowedCents=disallowed)


def replay_health_giving_params() -> None:
    replay_bun_cases(Path(__file__).with_name("bun_sync_health_giving_params.js"), health_giving_params_sync_cases(),
                     health_giving_params_sync_expected, "health-giving-params")


if __name__ == "__main__":
    prove_health_giving_params()
    replay_health_giving_params()
