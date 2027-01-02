"""Form 1040 revision-dependent lines and Schedule 2 Medicare allocation."""

from itertools import product
from pathlib import Path

from z3 import And, Bool, If, Implies, Int, Not, Or

from common import expect_counterexample, prove
from graduated_replay import replay_bun_cases


def prove_form_1040_lines() -> None:
    year = Int("year")

    def layout(mutant=""):
        revised = year >= (2026 if mutant == "delay_page_revision" else 2025)
        current = year >= (2025 if mutant == "early_schedule_reorder" else 2026)
        return (
            If(revised, 1, 0), If(current, 2, If(revised, 1, 0)),
            If(current, 131, 132), If(current, 132, If(revised, 131, 130)),
            If(year >= (2025 if mutant == "delay_amt" else 2024), 2, 1),
            If(current, 27, 29), If(current, 172, 11),
        )

    def revision_law(result):
        page, summary, sch1a, qbi, amt, ptc, wage = result
        return And(
            Implies(year <= 2024, And(page == 0, summary == 0, sch1a == 132, qbi == 130)),
            Implies(year == 2025, And(page == 1, summary == 1, sch1a == 132, qbi == 131)),
            Implies(year >= 2026, And(page == 1, summary == 2, sch1a == 131, qbi == 132)),
            Or(And(year < 2024, amt == 1), And(year >= 2024, amt == 2)),
            Or(And(year < 2026, ptc == 29, wage == 11), And(year >= 2026, ptc == 27, wage == 172)),
            sch1a != qbi,
        )

    prove("Form 1040, Form 8962 and Schedule 2 use distinct lines across form revisions", [Not(revision_law(layout()))])
    for mutant in ("delay_page_revision", "early_schedule_reorder", "delay_amt"):
        expect_counterexample(f"Form 1040 lines {mutant}", [Not(revision_law(layout(mutant)))])

    total, net, wages, se_explicit, wage_explicit = [Int(n) for n in ("total", "net", "wages", "se_explicit", "wage_explicit")]
    has_se, has_wage = Bool("has_se"), Bool("has_wage")

    def allocate(mutant=""):
        all_se = And(net > 0, Or(wages == 0, mutant == "ignore_wages"))
        se = If(And(has_se, mutant != "ignore_explicit_se"), se_explicit, If(all_se, total, 0))
        wage = If(has_wage, wage_explicit, total + se if mutant == "add_se_to_residual" else total - se)
        return se, wage

    def allocation_law(result):
        se, wage = result
        return And(
            Implies(has_se, se == se_explicit),
            Implies(And(Not(has_se), wages == 0, net > 0), se == total),
            Implies(And(Not(has_se), Or(wages != 0, net <= 0)), se == 0),
            Implies(has_wage, wage == wage_explicit),
            Implies(Not(has_wage), se + wage == total),
        )

    prove("Schedule 2 respects explicit Medicare components and conserves the fallback total", [Not(allocation_law(allocate()))])
    for mutant in ("ignore_wages", "ignore_explicit_se", "add_se_to_residual"):
        expect_counterexample(f"Schedule 2 Medicare allocation {mutant}", [Not(allocation_law(allocate(mutant)))])


LABEL_FIELDS = (
    "capitalGain", "agi", "deduction", "nonItemizerCharitable", "scheduleOneA", "qbi", "schedule2Amt", "totalTax", "otherPayments",
)
LABEL_ROWS = (
    ("7", "11", "12", None, "13b", "13", "1", "24", "32"),
    ("7", "11", "12", None, "13b", "13", "2", "24", "32"),
    ("7a", "11a", "12e", None, "13b", "13a", "2", "24", "32"),
    ("7a", "11a", "12e", "12f", "13a", "13b", "2", "24c", "32c"),
)
SCHEDULE_FIELDS = (
    "earlyDistAnd1099Q", "excessAndRmd", "niit", "addlMedSe", "addlMedWage", "hsaDistTax", "hsaEligTax",
    "form4137", "form8919", "scheduleH", "uncollectedFica",
)
SCHEDULE_ROWS = (
    ("8", "8", "12", "11", "11", "17c", "17d", "5", "6", "9", "13"),
    ("5", "18", "6", "11", "17b", "13c", "13d", "16a", "16b", "17a", "17c"),
)
REVISED_ALIASES = {"7": "7a", "11": "11a", "11b": "11a", "12": "12e"}
CURRENT_ALIASES = {**REVISED_ALIASES, "24": "24c", "32": "32c"}
RECIPROCAL = {"7": ["7a"], "11": ["11a", "11b"], "11b": ["11a", "11"], "12": ["12e"]}


def form_1040_lines_sync_cases() -> list[dict]:
    rows = [
        dict(kind="labels", year=year, line=line)
        for year, line in product(
            (2022, 2023, 2024, 2025, 2026, 2027),
            ("", "7", "7a", " 7A ", "11", "11a", " 11A ", " 11B ", "12", "12e", " 12E ",
             "12f", "24", "24c", " 24C ", "32", "32c", " 32C ", "13", "13a", "13b"),
        )
    ]
    rows.extend(dict(kind="medicare", federal=dict(
        additionalMedicareTaxCents=total, seNetEarningsCents=net, wagesCents=wages, **explicit_se, **explicit_wage,
    )) for total, net, wages, explicit_se, explicit_wage in product(
        (0, 151), (-1, 0, 1), (-1, 0, 1),
        ({}, {"additionalMedicareSeTaxCents": 0}, {"additionalMedicareSeTaxCents": 77}),
        ({}, {"additionalMedicareWageAndRrtaTaxCents": 0}, {"additionalMedicareWageAndRrtaTaxCents": 57}),
    ))
    return rows


def form_1040_lines_sync_expected(case: dict) -> dict:
    if case["kind"] == "medicare":
        f = case["federal"]
        total = f["additionalMedicareTaxCents"]
        default_se = total if f["wagesCents"] == 0 and f["seNetEarningsCents"] > 0 else 0
        se = f.get("additionalMedicareSeTaxCents", default_se)
        return dict(seCents=se, wageCents=f.get("additionalMedicareWageAndRrtaTaxCents", total - se))
    year, key = case["year"], case["line"].strip().lower()
    row = sum(year >= boundary for boundary in (2024, 2025, 2026))
    aliases = ({}, {}, REVISED_ALIASES, CURRENT_ALIASES)[row]
    direct = [alias for alias, target in aliases.items() if target == key]
    resolved = None
    if key in aliases:
        resolved = dict(alias=key, target=aliases[key])
        if key == "11b":
            resolved["note"] = f"Form 1040 line 11b repeats line 11a (adjusted gross income) on page 2 for tax year {year}."
    return dict(
        labels=dict(zip(LABEL_FIELDS, LABEL_ROWS[row], strict=True)),
        schedule=dict(zip(SCHEDULE_FIELDS, SCHEDULE_ROWS[row == 3], strict=True)),
        repayment="27" if row == 3 else "29",
        resolved=resolved, aliases=direct, crossCheck=direct or RECIPROCAL.get(key, []),
    )


def replay_form_1040_lines() -> None:
    replay_bun_cases(Path(__file__).with_name("bun_sync_form_1040_lines.js"), form_1040_lines_sync_cases(),
                     form_1040_lines_sync_expected, "form-1040-lines")


if __name__ == "__main__":
    prove_form_1040_lines()
    replay_form_1040_lines()
