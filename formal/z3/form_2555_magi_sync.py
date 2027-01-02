"""One IRC 911 and territory add-back for every MAGI test, read from forms that may each repeat the same exclusion."""

from __future__ import annotations

from itertools import combinations, product

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_signed, _max0, concrete_values, expect_counterexample, prove

__all__ = ["cases", "expected", "proof"]
SECTION_911 = {
    "earned": ("structured", "form2555", "scheduleA", "form8582", "ira", "form8815"),
    "housing": ("structured", "form2555", "scheduleA", "form8582"),
    "deduction": ("structured", "form2555", "scheduleA", "form8582"),
    "either": ("ira", "form8815"),
    "disallowed": ("structured", "form2555"),
}
NIIT_HIDDEN = ("netExclusionCents", "housingDeductionCents", "totalSection911AddBackCents", "niitNetAddBackCents", "hasSection911Benefit")


def larger(a, b):
    return If(a >= b, a, b)


def largest(values):
    """The greatest report, or zero when every form is silent."""
    out = IntVal(0)
    for value in values:
        out = larger(value, out)
    return out


def disagree(values):
    return Or(BoolVal(False), *[And(a > 0, b > 0, a != b) for a, b in combinations(values, 2)])


def section_911(earned, housing, deduction, either, disallowed, dependent, *, add_reports=False, check_disallowed_conflict=True):
    """The reports describe one exclusion, so the greatest one counts once. `either` may mean housing exclusion, deduction or both."""
    wage, home, written_off = (sum(values, IntVal(0)) if add_reports else largest(values) for values in (earned, housing, deduction))
    home_deduction, cut = larger(written_off, largest(either) - home), largest(disallowed)
    excluded = wage + home
    kept = _max0(excluded - cut)
    known = And(dependent > 0, Or(*[dependent == whole for whole in (excluded, kept, excluded + home_deduction, kept + home_deduction)]))
    unexplained = If(excluded == 0, _max0(dependent - home_deduction), larger(excluded, dependent))
    gross = If(known, excluded, unexplained)
    net = _max0(gross - cut)
    add_back = If(known, net + home_deduction, larger(net + home_deduction, dependent))
    unclear_housing = Or(BoolVal(False), *[
        And(value > 0, home + written_off > 0, value != home, value != written_off, value != home + written_off) for value in either
    ])
    disallowed_conflict = disagree(disallowed) if check_disallowed_conflict else BoolVal(False)
    return {
        "foreignEarnedIncomeExclusionCents": wage, "foreignHousingExclusionCents": home, "grossSection911ExclusionCents": gross,
        "disallowedDeductionsCents": cut, "netExclusionCents": net, "housingDeductionCents": home_deduction,
        "totalSection911AddBackCents": add_back, "niitNetAddBackCents": net, "hasSection911Benefit": Or(add_back > 0, gross > 0),
        "hasConflict": Or(
            disagree(earned), disagree(housing), disagree(deduction), disallowed_conflict, disagree(either), unclear_housing,
            And(dependent > 0, excluded + home_deduction > 0, Not(known)),
        ),
    }


def territory(puerto_rico, possession, together, reported):
    """Itemized exclusions win over a combined total. Rounding each part or their sum may both match the total."""
    itemized = puerto_rico + possession
    conflict = And(disagree([itemized, *reported]), disagree([together, *reported]))
    whole = If(And(itemized > 0, Not(conflict)), itemized, larger(itemized, largest(reported)))
    return {
        "puertoRicoExcludedIncomeCents": puerto_rico, "form4563ExclusionCents": possession, "totalTerritoryAddBackCents": whole,
        "unattributedTerritoryCents": whole - itemized, "hasConflict": conflict,
    }


def prove_section_911():
    wage, home, written_off, cut, dependent = Ints("fm_wage fm_home fm_written_off fm_cut fm_dependent")
    second_wage, either, second_cut = Ints("fm_second_wage fm_either fm_second_cut")
    zero = IntVal(0)
    law = [value >= 0 for value in (wage, home, written_off, cut, dependent, second_wage, either, second_cut)]
    once = section_911([wage], [home], [written_off], [zero], [cut], zero)
    whole, net = once["totalSection911AddBackCents"], _max0(wage + home - cut)
    prove("one Form 2555 adds back its net exclusion and housing deduction", [*law, Not(And(
        whole == net + written_off, once["niitNetAddBackCents"] == net, Not(once["hasConflict"]),
    ))])
    totals = {"gross": wage + home, "net": net, "gross with housing": wage + home + written_off, "net with housing": whole}
    for name, reported in totals.items():
        again = section_911([wage, wage], [home, home], [written_off, written_off], [home + written_off], [cut, cut], reported)
        prove(f"the same exclusion repeated on every form counts once, {name} total", [
            *law, Not(And(Not(again["hasConflict"]), *[again[key] == once[key] for key in once if key != "hasConflict"])),
        ])
    mixed = section_911([wage, second_wage], [home], [written_off], [either], [cut, second_cut], dependent)
    prove("no reported exclusion is lost from the add-back without a match or a conflict", [*law, Not(And(
        mixed["totalSection911AddBackCents"] >= mixed["netExclusionCents"] + mixed["housingDeductionCents"],
        mixed["netExclusionCents"] <= mixed["grossSection911ExclusionCents"],
        mixed["foreignHousingExclusionCents"] + mixed["housingDeductionCents"] >= either,
        mixed["totalSection911AddBackCents"] + larger(cut, second_cut) >= dependent,
        Implies(And(wage > 0, second_wage > 0, wage != second_wage), mixed["hasConflict"]),
        Implies(And(cut > 0, second_cut > 0, cut != second_cut), mixed["hasConflict"]),
    ))])
    added = section_911([wage, wage], [home], [written_off], [zero], [cut], zero, add_reports=True)
    expect_counterexample("adding the reports counts one exclusion twice", [*law, added["totalSection911AddBackCents"] > whole])
    blind_cut = section_911([wage], [home], [written_off], [zero], [cut, second_cut], zero, check_disallowed_conflict=False)
    expect_counterexample("conflicting disallowed deductions silently lower MAGI without flagging a conflict", [
        *law, cut > 0, second_cut > cut, wage + home >= second_cut,
        Not(blind_cut["hasConflict"]), blind_cut["totalSection911AddBackCents"] < whole,
    ])


def prove_territory():
    puerto_rico, possession, reported = Ints("fm_puerto_rico fm_possession fm_reported")
    islands = [value >= 0 for value in (puerto_rico, possession, reported)]
    for mode in ROUNDING_MODES:
        pr = _line_signed(puerto_rico, mode)
        f4563 = _line_signed(possession, mode)
        itemized = pr + f4563
        combined = _line_signed(puerto_rico + possession, mode)
        shown = _line_signed(reported, mode)
        row = territory(pr, f4563, combined, [shown])
        slack = 0 if mode == "cents" else 100
        prove(f"territory income is added back once at the separately rounded itemized total ({mode})", [*islands, Not(And(
            row["totalTerritoryAddBackCents"] >= itemized,
            row["totalTerritoryAddBackCents"] >= shown - slack,
            row["unattributedTerritoryCents"] >= 0,
            row["unattributedTerritoryCents"] == row["totalTerritoryAddBackCents"] - itemized,
            Implies(And(itemized > 0, shown > 0, combined == shown, combined != itemized),
                    And(Not(row["hasConflict"]), row["totalTerritoryAddBackCents"] == itemized)),
            Implies(row["totalTerritoryAddBackCents"] < shown,
                    And(Not(row["hasConflict"]), itemized > 0, combined == shown, shown - itemized <= slack)),
        ))])
    bug = territory(
        _line_signed(IntVal(5_049), "wholeDollar"),
        _line_signed(IntVal(1), "wholeDollar"),
        _line_signed(IntVal(5_050), "wholeDollar"),
        [_line_signed(IntVal(5_100), "wholeDollar")],
    )
    prove("wholeDollar keeps the separately rounded itemized territory add-back below the rounded combined total", [
        Not(And(
            bug["totalTerritoryAddBackCents"] == 5_000,
            bug["unattributedTerritoryCents"] == 0,
            Not(bug["hasConflict"]),
        )),
    ])
    itemized = puerto_rico + possession
    row = territory(puerto_rico, possession, itemized, [reported])
    expect_counterexample("territory income is added back from both reports", [*islands, itemized + reported > row["totalTerritoryAddBackCents"]])


def prove_section_911_and_territory_stacking():
    """Form 2555 (§911) and territory (§931/§933) MAGI add-backs stack additively while NIIT isolates net §911."""
    wage, home, written_off, cut, puerto_rico, possession = Ints("fms_wage fms_home fms_written_off fms_cut fms_pr fms_pos")
    law = [value >= 0 for value in (wage, home, written_off, cut, puerto_rico, possession)]
    zero = IntVal(0)
    for mode in ROUNDING_MODES:
        s911 = section_911(
            [_line_signed(wage, mode)], [_line_signed(home, mode)], [_line_signed(written_off, mode)],
            [zero], [_line_signed(cut, mode)], zero,
        )
        pr = _line_signed(puerto_rico, mode)
        f4563 = _line_signed(possession, mode)
        terr = territory(pr, f4563, _line_signed(puerto_rico + possession, mode), [zero])
        combined = s911["totalSection911AddBackCents"] + terr["totalTerritoryAddBackCents"]
        prove(f"Form 2555 and territory MAGI add-backs stack without cross-interference ({mode})", [*law, Not(And(
            combined == s911["netExclusionCents"] + s911["housingDeductionCents"] + pr + f4563,
            s911["niitNetAddBackCents"] == s911["netExclusionCents"],
            combined - s911["niitNetAddBackCents"] == s911["housingDeductionCents"] + terr["totalTerritoryAddBackCents"],
            terr["totalTerritoryAddBackCents"] == pr + f4563,
            Not(s911["hasConflict"]), Not(terr["hasConflict"]),
        ))])
    niit_only = section_911([wage], [home], [written_off], [zero], [cut], zero)["niitNetAddBackCents"]
    expect_counterexample("adding housing deduction or territory exclusions into NIIT MAGI overstates IRC 1411(d)", [
        *law, Or(written_off > 0, puerto_rico > 0, possession > 0),
        niit_only + written_off + puerto_rico + possession > niit_only,
    ])


def proof():
    prove_section_911()
    prove_territory()
    prove_section_911_and_territory_stacking()


def expected(case):
    def line(cents):
        return _line_signed(IntVal(cents), case["mode"])

    if case["kind"] == "territory":
        parts = (case["puertoRico"], case["form4563"])
        return concrete_values(territory(*map(line, parts), line(sum(parts)), list(map(line, case["reported"]))))
    fields = [[line(case["reports"].get(form, {}).get(field, 0)) for form in forms] for field, forms in SECTION_911.items()]
    values = section_911(*fields, line(case.get("dependent", 0)))
    if case["kind"] == "niit":
        shown = {key: value for key, value in values.items() if key not in NIIT_HIDDEN}
        values = {**shown, "netAddBackCents": values["niitNetAddBackCents"]}
    return concrete_values(values)


def _section_911_cases():
    rows = []

    def add(reports, dependent=None, mode="cents", kind="section911"):
        rows.append({"kind": kind, "mode": mode, "reports": reports, **({} if dependent is None else {"dependent": dependent})})

    add({})
    for field, forms in SECTION_911.items():
        for form in forms:
            add({form: {field: 1}})
            add({form: {field: 70_051}}, mode="wholeDollar")
            add({form: {field: 70_049}}, mode="wholeDollar")
        for first, second in combinations(forms, 2):
            add({first: {field: 9_000}, second: {field: 9_000}})
            add({first: {field: 9_000}, second: {field: 9_001}})
            add({first: {field: 1}, second: {field: 2}})
    for home, written_off, ira, savings in product((0, 1, 3_000), (0, 1, 2_000), (0, 1, 2, 2_000, 3_000, 5_000, 5_001), (0, 5_000)):
        add({"form2555": {"housing": home, "deduction": written_off}, "ira": {"either": ira}, "form8815": {"either": savings}})
    for wage, home, written_off, cut in product((0, 1, 8_000), (0, 3_000), (0, 1, 2_000), (0, 1, 500, 20_000)):
        excluded, kept = wage + home, max(0, wage + home - cut)
        near = {whole + step for whole in (0, excluded, kept, excluded + written_off, kept + written_off) for step in (-1, 0, 1, 2)}
        for dependent in sorted(whole for whole in near if whole >= 0):
            add({"form2555": {"earned": wage, "housing": home, "deduction": written_off, "disallowed": cut}}, dependent)
    amounts = dict(zip(SECTION_911, (9_050, 3_149, 2_051, 5_200, 777), strict=True))
    everything = {form: {field: amounts[field] for field, forms in SECTION_911.items() if form in forms} for form in SECTION_911["earned"]}
    entered = {form: fields for form, fields in everything.items() if form != "structured"}
    for mode, dependent in product(ROUNDING_MODES, (None, 0, 12_199, 11_422, 14_250, 50_050)):
        add(everything, dependent, mode)
        add(entered, dependent, mode, "niit")
        add({"form2555": {"earned": 9_050, "disallowed": 10_000}, "scheduleA": {"earned": 8_000}}, dependent, mode, "niit")
    return rows


def _territory_cases():
    return [
        {"kind": "territory", "mode": mode, "puertoRico": first, "form4563": second, "reported": [third, fourth]}
        for mode, first, second, third, fourth in product(
            ROUNDING_MODES, (0, 1, 50, 5_049, 5_050), (0, 1, 50, 5_050), (0, 1, 2, 5_050, 5_100, 10_100), (0, 1, 5_100, 10_100),
        )
    ]


def cases():
    return _section_911_cases() + _territory_cases()
