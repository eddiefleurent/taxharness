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

    _prove_canonical_line_keys()


_LINE_IDS = {
    name: idx + 1
    for idx, name in enumerate((
        "7", "7a", "11", "11a", "12", "12e", "13", "13a", "13b", "24", "24c", "32", "32c",
        "27", "29", "1", "1a", "2", "5", "6", "9", "13c", "13d", "16a", "16b", "17a", "17c", "17d", "other",
    ))
}
_KEY_IDS = {
    name: idx + 1
    for idx, name in enumerate((
        "1040:capitalGain", "1040:agi", "1040:deduction", "1040:qbi", "1040:scheduleOneA", "1040:totalTax", "1040:otherPayments",
        "8962:excessAptcRepayment",
        "schedule2:excessAptcRepayment", "schedule2:amt", "schedule2:niit", "schedule2:hsaDistTax",
        "schedule2:hsaEligTax", "schedule2:form4137", "schedule2:form8919", "schedule2:scheduleH", "schedule2:uncollectedFica",
    ))
}


def _prove_canonical_line_keys() -> None:
    year = Int("canon_year")
    L = _LINE_IDS
    K = _KEY_IDS

    def canonical_eval(form_id: int, line_expr, mutant: str = ""):
        is2025 = year >= 2025
        is2026 = year >= 2026
        if form_id == 0:
            cap = If(is2025, L["7a"], L["7"])
            agi = If(is2025, L["11a"], L["11"])
            ded = If(is2025, L["12e"], L["12"])
            qbi = If(is2026, L["13b"], If(is2025, L["13a"], L["13"]))
            sch1a = If(is2026, L["13a"], L["13b"])
            tot = If(is2026, L["24c"], L["24"])
            pay = If(is2026, L["32c"], L["32"])
            return If(
                line_expr == cap, K["1040:capitalGain"],
                If(line_expr == agi, K["1040:agi"],
                   If(line_expr == ded, K["1040:deduction"],
                      If(line_expr == qbi, K["1040:qbi"],
                         If(line_expr == sch1a, K["1040:scheduleOneA"],
                            If(line_expr == tot, K["1040:totalTax"],
                               If(line_expr == pay, K["1040:otherPayments"], 0)))))),
            )
        if form_id == 1:
            ptc_line = If(And(is2026, mutant != "stale_8962_line"), L["27"], L["29"])
            return If(line_expr == ptc_line, K["8962:excessAptcRepayment"], 0)
        if form_id == 2:
            aptc_old = year < 2023 if mutant == "early_aptc_shift" else (year <= 2024 if mutant == "late_aptc_shift" else year <= 2023)
            aptc = If(aptc_old, L["2"], L["1a"])
            amt = If(year >= 2024, L["2"], L["1"])
            niit = If(is2026, L["6"], L["12"])
            hsa_dist = If(And(is2026, mutant != "stale_17c_hsa"), L["13c"], L["17c"])
            hsa_elig = If(is2026, L["13d"], L["17d"])
            f4137 = If(is2026, L["16a"], L["5"])
            f8919 = If(And(is2026, mutant != "stale_6_form8919"), L["16b"], L["6"])
            sch_h = If(is2026, L["17a"], L["9"])
            uncoll = If(is2026, L["17c"], L["13"])
            return If(
                line_expr == aptc, K["schedule2:excessAptcRepayment"],
                If(line_expr == amt, K["schedule2:amt"],
                   If(line_expr == niit, K["schedule2:niit"],
                      If(line_expr == hsa_dist, K["schedule2:hsaDistTax"],
                         If(line_expr == hsa_elig, K["schedule2:hsaEligTax"],
                            If(line_expr == f4137, K["schedule2:form4137"],
                               If(line_expr == f8919, K["schedule2:form8919"],
                                  If(line_expr == sch_h, K["schedule2:scheduleH"],
                                     If(line_expr == uncoll, K["schedule2:uncollectedFica"], 0)))))))),
            )
        return If(And(mutant == "leak_unknown_form", line_expr == L["7"]), K["1040:capitalGain"], 0)

    def canonical_law(mutant: str = ""):
        is2025, is2026 = year >= 2025, year >= 2026
        return And(
            canonical_eval(0, If(is2025, L["7a"], L["7"]), mutant) == K["1040:capitalGain"],
            canonical_eval(0, If(is2025, L["11a"], L["11"]), mutant) == K["1040:agi"],
            canonical_eval(0, If(is2025, L["12e"], L["12"]), mutant) == K["1040:deduction"],
            canonical_eval(0, If(is2026, L["13b"], If(is2025, L["13a"], L["13"])), mutant) == K["1040:qbi"],
            canonical_eval(0, If(is2026, L["13a"], L["13b"]), mutant) == K["1040:scheduleOneA"],
            canonical_eval(0, If(is2026, L["24c"], L["24"]), mutant) == K["1040:totalTax"],
            canonical_eval(0, If(is2026, L["32c"], L["32"]), mutant) == K["1040:otherPayments"],
            canonical_eval(0, L["other"], mutant) == 0,
            canonical_eval(1, If(is2026, L["27"], L["29"]), mutant) == K["8962:excessAptcRepayment"],
            canonical_eval(1, L["other"], mutant) == 0,
            Implies(year <= 2023, And(
                canonical_eval(2, L["2"], mutant) == K["schedule2:excessAptcRepayment"],
                canonical_eval(2, L["1"], mutant) == K["schedule2:amt"],
            )),
            Implies(year >= 2024, And(
                canonical_eval(2, L["1a"], mutant) == K["schedule2:excessAptcRepayment"],
                canonical_eval(2, L["2"], mutant) == K["schedule2:amt"],
            )),
            Implies(year <= 2025, And(
                canonical_eval(2, L["12"], mutant) == K["schedule2:niit"],
                canonical_eval(2, L["17c"], mutant) == K["schedule2:hsaDistTax"],
                canonical_eval(2, L["17d"], mutant) == K["schedule2:hsaEligTax"],
                canonical_eval(2, L["5"], mutant) == K["schedule2:form4137"],
                canonical_eval(2, L["6"], mutant) == K["schedule2:form8919"],
                canonical_eval(2, L["9"], mutant) == K["schedule2:scheduleH"],
                canonical_eval(2, L["13"], mutant) == K["schedule2:uncollectedFica"],
            )),
            Implies(year >= 2026, And(
                canonical_eval(2, L["6"], mutant) == K["schedule2:niit"],
                canonical_eval(2, L["13c"], mutant) == K["schedule2:hsaDistTax"],
                canonical_eval(2, L["13d"], mutant) == K["schedule2:hsaEligTax"],
                canonical_eval(2, L["16a"], mutant) == K["schedule2:form4137"],
                canonical_eval(2, L["16b"], mutant) == K["schedule2:form8919"],
                canonical_eval(2, L["17a"], mutant) == K["schedule2:scheduleH"],
                canonical_eval(2, L["17c"], mutant) == K["schedule2:uncollectedFica"],
            )),
            canonical_eval(2, L["other"], mutant) == 0,
            canonical_eval(3, L["7"], mutant) == 0,
        )

    prove("canonicalFederalLineKey maps every form/line concept injectively across revisions and passes through unknowns", [Not(canonical_law())])
    for mutant in ("early_aptc_shift", "late_aptc_shift", "stale_17c_hsa", "stale_6_form8919", "stale_8962_line", "leak_unknown_form"):
        expect_counterexample(f"canonicalFederalLineKey {mutant}", [Not(canonical_law(mutant))])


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
RECIPROCAL = {"7": ["7a"], "11": ["11a", "11b"], "11b": ["11a", "11"], "12": ["12e"], "24": ["24c"], "32": ["32c"]}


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
    canonical_lines = (
        ("Form 1040", ("7", " 7A ", "11", " 11A ", "12", " 12E ", "13", " 13A ", " 13B ", "24", " 24C ", "32", " 32C ", " 99X ")),
        ("Form 8962", ("27", " 29 ", " 99X ")),
        ("Schedule 2", ("1", " 1A ", "2", "5", "6", "9", "12", "13", " 13C ", " 13D ", " 16A ", " 16B ", " 17A ", " 17C ", " 17D ", " 99X ")),
        ("Schedule 1", ("7", " 1A ", "29", " 99X ")),
    )
    for year in (2022, 2023, 2024, 2025, 2026, 2027):
        for form, lines in canonical_lines:
            rows.extend(dict(kind="canonical", year=year, form=form, line=line) for line in lines)
    return rows


def _canonical_expected(year: int, form: str, line: str) -> str:
    norm = line.strip().lower()
    row = sum(year >= boundary for boundary in (2024, 2025, 2026))
    labels = dict(zip(LABEL_FIELDS, LABEL_ROWS[row], strict=True))
    if form == "Form 1040":
        for field in ("capitalGain", "agi", "deduction", "qbi", "scheduleOneA", "totalTax", "otherPayments"):
            if norm == labels[field]:
                return f"canonical:1040:{field}"
        return line
    if form == "Form 8962":
        return "canonical:8962:excessAptcRepayment" if norm == ("27" if row == 3 else "29") else line
    if form == "Schedule 2":
        if norm == ("2" if year <= 2023 else "1a"):
            return "canonical:schedule2:excessAptcRepayment"
        if norm == labels["schedule2Amt"]:
            return "canonical:schedule2:amt"
        schedule = dict(zip(SCHEDULE_FIELDS, SCHEDULE_ROWS[row == 3], strict=True))
        for field in ("niit", "hsaDistTax", "hsaEligTax", "form4137", "form8919", "scheduleH", "uncollectedFica"):
            if norm == schedule[field]:
                return f"canonical:schedule2:{field}"
        return line
    return line


def form_1040_lines_sync_expected(case: dict) -> dict:
    if case["kind"] == "canonical":
        return dict(key=_canonical_expected(case["year"], case["form"], case["line"]))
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
