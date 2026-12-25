"""Z3 model, proofs, and certified Bun-sync cases for src/tax/core/schedule-h-form-2210-params.ts."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, concrete_values, expect_counterexample, prove

# IRC 3121(x) domestic-employee coverage thresholds from the SSA annual determinations.
DOMESTIC_COVERAGE_THRESHOLDS = {2022: 240_000, 2023: 260_000, 2024: 270_000, 2025: 280_000, 2026: 300_000}
# IRC 6621(b) federal short-term rates in whole percent, by calendar quarter of the IRS quarterly rulings.
FEDERAL_SHORT_TERM_RATES = {
    2022: (0, 1, 2, 3), 2023: (4, 4, 4, 5), 2024: (5, 5, 5, 5),
    2025: (4, 4, 4, 4), 2026: (4, 3, 4, 4), 2027: (5, 5, 5, 5),
}
UNDERPAYMENT_SPREAD_PERCENT = 3


def underpayment_rate_bps_model(short_term_percent, mutant: str | None = None):
    spread = 0 if mutant == "drop_spread" else UNDERPAYMENT_SPREAD_PERCENT
    return (short_term_percent + spread) * 100


def coverage_model(wages, threshold, mode: str, mutant: str | None = None):
    line = _line_nonneg(wages, mode)
    covered = line > threshold if mutant == "strict_threshold" else line >= threshold
    taxable = line - threshold if mutant == "tax_only_excess" else line
    return {"exempt": Not(covered), "medicareTaxableCents": If(covered, taxable, IntVal(0))}


def prove_household_estimate_params_sync() -> None:
    wages, threshold, short_rate = Ints("hp_wages hp_threshold hp_rate")
    prove(
        "underpayment rate is the federal short-term rate plus 3 points",
        [short_rate >= 0, short_rate <= 20, Not(And(
            underpayment_rate_bps_model(short_rate) - 100 * short_rate == 300,
            underpayment_rate_bps_model(short_rate + 1) == underpayment_rate_bps_model(short_rate) + 100,
        ))],
    )
    expect_counterexample(
        "underpayment rate without the 3-point spread",
        [short_rate >= 0, underpayment_rate_bps_model(short_rate, "drop_spread") != 100 * short_rate + 300],
    )
    for mode in ROUNDING_MODES:
        domain = [wages >= 0, wages <= 100_000_000, threshold > 0, threshold % 100 == 0]

        def law(fields):
            line = _line_nonneg(wages, mode)
            return And(
                Implies(line == threshold, Not(fields["exempt"])),
                Implies(line < threshold, And(fields["exempt"], fields["medicareTaxableCents"] == 0)),
                Implies(line >= threshold, fields["medicareTaxableCents"] == line),
            )

        prove(f"domestic coverage threshold cliff taxes first-dollar wages {mode}", [*domain, Not(law(coverage_model(wages, threshold, mode)))])
        for mutant in ("strict_threshold", "tax_only_excess"):
            expect_counterexample(f"domestic coverage {mutant} {mode}", [*domain, Not(law(coverage_model(wages, threshold, mode, mutant)))])


def household_estimate_params_sync_cases() -> list[dict]:
    cases: list[dict] = [
        {"kind": "rate", "year": year, "quarter": quarter}
        for year in FEDERAL_SHORT_TERM_RATES
        for quarter in range(4)
    ]
    for mode in ROUNDING_MODES:
        for year, threshold in DOMESTIC_COVERAGE_THRESHOLDS.items():
            cases.extend(
                {"kind": "coverage", "year": year, "mode": mode, "wages": wages}
                for wages in (threshold - 51, threshold - 1, threshold, threshold + 1)
            )
    return cases


def household_estimate_params_sync_expected(case: dict) -> dict:
    year = case["year"]
    if case["kind"] == "rate":
        return concrete_values({"annualRateBps": underpayment_rate_bps_model(IntVal(FEDERAL_SHORT_TERM_RATES[year][case["quarter"]]))})
    threshold = DOMESTIC_COVERAGE_THRESHOLDS[year]
    return concrete_values({"thresholdCents": threshold, **coverage_model(IntVal(case["wages"]), IntVal(threshold), case["mode"])})
