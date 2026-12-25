"""Z3 model, proofs, and certified Bun-sync cases for src/tax/carryover-credits.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, Distinct, If, Implies, Int, Ints, IntVal, Not, Or, Sum

from common import _max0, concrete_values, expect_counterexample, prove

OWNERS = ("taxpayer", "spouse")
VINTAGE_FIELDS = {
    3: "carryforwardFromThreeYearsAgoCents", 2: "carryforwardFromTwoYearsAgoCents", 1: "carryforwardFromOneYearAgoCents",
}


def single_carry_model(amount, mutant: str | None = None):
    """IRC 163(d)(2) and 25D(c): an excess carries to the next year only when one exists."""
    carried = amount >= 0 if mutant == "seed_zero" else amount > 0
    return {"carried": carried, "amount": _max0(amount)}


def mortgage_vintage_model(year, by_age: dict, mutant: str | None = None):
    """IRC 25(e)(1): unused credit has a three-year life, so each vintage ages one year at the transfer."""
    shift = 0 if mutant == "unaged_vintage" else 1
    return [{"nextAge": age + shift, "originYear": year - age, "amount": by_age[age]} for age in (2, 1, 0)]


def adoption_merge_model(buckets: list[tuple], mutant: str | None = None):
    """IRC 23(c): carryforwards stay separate by origin year and by former joint-return status."""
    def same(a, b):
        return a[0] == b[0] if mutant == "merge_joint_status" else And(a[0] == b[0], a[1] == b[1])

    return [
        {
            "leads": Not(Or([same(bucket, earlier) for earlier in buckets[:index]])) if index else BoolVal(True),
            "total": Sum([If(same(bucket, other), other[2], 0) for other in buckets]),
        }
        for index, bucket in enumerate(buckets)
    ]


def home_office_model(regular, computed: tuple, prior: tuple, mutant: str | None = None):
    """IRC 280A(c)(5) and Rev. Proc. 2013-13 4.08(3): a simplified year suspends the earlier carryovers."""
    operating, depreciation = (
        computed[i] if mutant == "simplified_consumes" else If(regular, computed[i], prior[i]) for i in (0, 1)
    )
    return {"operating": operating, "depreciation": depreciation, "carried": Or(operating > 0, depreciation > 0)}


def housing_model(amount, has_source, physical_presence):
    return {"carried": And(amount > 0, has_source), "presenceDays": And(amount > 0, has_source, physical_presence)}


def depletion_model(amount, working, nonpassive, mutant: str | None = None):
    limited = Not(nonpassive) if mutant == "royalty_limited" else And(working, Not(nonpassive))
    return {"carried": amount > 0, "limitedLiability": limited}


def _prove_both(name: str, domain: list, law, mutants: tuple[str, ...]) -> None:
    prove(name, [*domain, Not(law(None))])
    for mutant in mutants:
        expect_counterexample(f"{name} {mutant}", [*domain, Not(law(mutant))])


def prove_carryover_credits_sync() -> None:
    amount, year, two, one, current = Ints("cc_amount cc_year cc_two cc_one cc_current")

    def single_law(mutant):
        row = single_carry_model(amount, mutant)
        return And(row["carried"] == (row["amount"] != 0), Implies(row["carried"], row["amount"] == amount))

    _prove_both("excess-only carryover transfer", [], single_law, ("seed_zero",))

    def vintage_law(mutant):
        rows = mortgage_vintage_model(year, {2: two, 1: one, 0: current}, mutant)
        return And(
            *[row["originYear"] + row["nextAge"] == year + 1 for row in rows],
            *[And(row["nextAge"] >= 1, row["nextAge"] <= 3) for row in rows],
            Sum([row["amount"] for row in rows]) == two + one + current,
        )

    _prove_both("mortgage credit vintages age by one year", [year >= 2022], vintage_law, ("unaged_vintage",))
    buckets = [(Int(f"cc_origin_{i}"), Bool(f"cc_joint_{i}"), Int(f"cc_bucket_{i}")) for i in range(3)]

    def merge_law(mutant):
        rows = adoption_merge_model(buckets, mutant)
        return And(
            Sum([If(row["leads"], row["total"], 0) for row in rows]) == Sum([bucket[2] for bucket in buckets]),
            *[Implies(buckets[i][1] != buckets[0][1], rows[i]["leads"]) for i in (1,)],
        )

    _prove_both("adoption carryforward merge conserves separate joint-status buckets", [b[2] >= 0 for b in buckets], merge_law, ("merge_joint_status",))
    regular = Bool("cc_regular")
    computed, prior = Ints("cc_op_out cc_dep_out"), Ints("cc_op_prior cc_dep_prior")

    def office_law(mutant):
        row = home_office_model(regular, tuple(computed), tuple(prior), mutant)
        return And(
            Implies(Not(regular), And(row["operating"] == prior[0], row["depreciation"] == prior[1])),
            Implies(regular, And(row["operating"] == computed[0], row["depreciation"] == computed[1])),
            Not(row["carried"]) == And(row["operating"] <= 0, row["depreciation"] <= 0),
        )

    _prove_both("simplified home-office year suspends carryovers", [v >= 0 for v in (*computed, *prior)], office_law, ("simplified_consumes",))
    working, nonpassive = Bool("cc_working"), Bool("cc_nonpassive")

    def depletion_law(mutant):
        row = depletion_model(amount, working, nonpassive, mutant)
        return Implies(row["limitedLiability"], And(working, Not(nonpassive)))

    _prove_both("limited liability marks passive working interests only", [], depletion_law, ("royalty_limited",))
    prove("housing carryover needs a matching owner", [Not(Implies(housing_model(amount, working, nonpassive)["presenceDays"], And(working, amount > 0)))])
    prove("distinct mortgage origin years", [Not(Distinct(*[row["originYear"] for row in mortgage_vintage_model(year, {2: 0, 1: 0, 0: 0})]))])


def carryover_credits_sync_cases() -> list[dict]:
    cases: list[dict] = [{"year": 2025}]
    for amount in (0, 1, 2, 123_456):
        cases += [
            {"year": 2025, "investmentInterest": amount},
            {"year": 2025, "cleanEnergy": amount},
            {"year": 2024, "mortgage": {"rate": 20, "share": 50, "byAge": [0, 0, amount]}},
            {"year": 2025, "adoption": [[2023, False, amount]]},
            {"year": 2025, "housing": {"people": [["taxpayer", amount]], "sources": [["taxpayer", "physical_presence"]]}},
            {"year": 2025, "depletion": [{"id": "well", "amount": amount, "working": True, "nonpassive": False, "independent": True}]},
        ]
    cases += [
        {"year": 2026, "mortgage": {"rate": 25, "byAge": [300, 200, 100]}},
        {"year": 2023, "mortgage": {"rate": 25, "share": 40, "byAge": [300, 0, 1]}},
        {"year": 2023, "mortgage": {"rate": 25, "byAge": [300, 200, 100], "noInput": True}},
        {"year": 2023, "mortgage": {"rate": 25, "noCredit": True}},
        {"year": 2025, "adoption": []},
        {"year": 2025, "adoption": [[2023, False, 500], [2024, False, 70], [2023, True, 9], [2023, False, 1], [2024, False, 30]]},
        {"year": 2025, "housing": {"people": [["taxpayer", 900], ["spouse", 700]], "sources": [["spouse", "bona_fide_residence"], ["taxpayer", "physical_presence"]]}},
        {"year": 2024, "housing": {"people": [["taxpayer", 0], ["spouse", 700]], "sources": [["taxpayer", "physical_presence"], ["spouse", "bona_fide_residence"]]}},
        {"year": 2024, "housing": {"people": [["taxpayer", 900], ["spouse", 700]], "sources": [["spouse", "physical_presence"]]}},
        {"year": 2024, "housing": {"people": [["taxpayer", 900]]}},
        {"year": 2024, "depletion": []},
        {"year": 2024, "depletion": [
            {"id": "a", "amount": 0, "working": True, "nonpassive": True, "independent": True},
            {"amount": 40, "working": True, "nonpassive": True, "independent": False},
            {"id": "c", "amount": 50, "working": False, "nonpassive": False, "independent": True},
            {"amount": 60, "working": False, "nonpassive": True, "independent": True},
            {"id": "e", "amount": 70, "working": True, "nonpassive": False, "independent": False},
        ]},
        {"year": 2025, "office": {"squareFeet": 200, "noResult": True, "prior": [5, 6]}},
        {"year": 2025, "office": {"squareFeet": 200, "noInput": True, "regular": True, "computed": [5, 6]}},
    ]
    amounts = ((0, 0), (0, 1), (1, 0), (1, 1), (0, 900), (800, 0), (800, 900))
    for regular in (True, False):
        for index, pair in enumerate(amounts):
            office: dict = {"squareFeet": 200 + index, "regular": regular, "computed": list(pair), "prior": list(pair[::-1])}
            if index % 2:
                office |= {"total": 1_800, "owner": OWNERS[index % 4 // 2]}
            cases.append({"year": 2025, "office": office})
        cases.append({"year": 2025, "office": {"squareFeet": 90, "regular": regular}})
        cases.append({"year": 2025, "office": {"squareFeet": 90, "regular": regular, "computed": [7, None], "prior": [None, 8]}})
    return cases


def _entry(kind: str, amount, source: str | None = None, origin=None) -> dict:
    row = {"kind": kind, "amountCents": amount, "provenance": "calculated"}
    row |= {} if source is None else {"source": source}
    return row if origin is None else row | {"originYear": origin}


def _with_mortgage(case: dict, entries: list, seed: dict) -> None:
    mortgage = case.get("mortgage")
    if not mortgage or mortgage.get("noInput") or mortgage.get("noCredit"):
        return
    by_age = {age: IntVal(mortgage["byAge"][2 - age]) for age in (2, 1, 0)}
    if not concrete_values(single_carry_model(Sum(list(by_age.values()))))["carried"]:
        return
    rows = [concrete_values(row) for row in mortgage_vintage_model(IntVal(case["year"]), by_age)]
    entries += [_entry("mortgageCredit", row["amount"], None, row["originYear"]) for row in rows]
    seed["form8396"] = {"certificateCreditRatePercent": mortgage["rate"], **{VINTAGE_FIELDS[row["nextAge"]]: row["amount"] for row in rows}}
    if "share" in mortgage:
        seed["form8396"]["ownershipSharePercent"] = mortgage["share"]


def _with_adoption(case: dict, entries: list, seed: dict) -> None:
    buckets = case.get("adoption") or []
    rows = adoption_merge_model([(IntVal(origin), BoolVal(joint), IntVal(amount)) for origin, joint, amount in buckets])
    merged = [
        {"originYear": bucket[0], "amountCents": row["total"], "fromPriorJointReturn": bucket[1]}
        for bucket, row in zip(buckets, map(concrete_values, rows), strict=True) if row["leads"]
    ]
    if merged:
        entries += [_entry("adoptionCredit", row["amountCents"], None, row["originYear"]) for row in merged]
        seed["adoptionCredit"] = {"children": [], "carryforwards": merged}


def _with_office(case: dict, entries: list, seed: dict) -> bool:
    office = case.get("office")
    if not office or office.get("noInput") or office.get("noResult"):
        return False
    computed, prior = (tuple(IntVal(v or 0) for v in office.get(key, [0, 0])) for key in ("computed", "prior"))
    row = concrete_values(home_office_model(BoolVal(office["regular"]), computed, prior))
    if not row["carried"]:
        return False
    entries += [_entry("homeOfficeOperating", row["operating"]), _entry("homeOfficeDepreciation", row["depreciation"])]
    seed["homeOffice"] = {"squareFeet": office["squareFeet"]}
    seed["homeOffice"] |= {name: office[key] for key, name in (("total", "totalHomeSquareFeet"), ("owner", "owner")) if key in office}
    for key, name in (("operating", "priorYearOperatingCarryoverCents"), ("depreciation", "priorYearDepreciationCarryoverCents")):
        if row[key] > 0:
            seed["homeOffice"][name] = row[key]
    return True


def _with_housing(case: dict, entries: list, seed: dict) -> bool:
    housing = case.get("housing", {})
    sources = dict(housing.get("sources", []))
    people = []
    for index, (owner, amount) in enumerate(housing.get("people", [])):
        test = sources.get(owner)
        row = concrete_values(housing_model(IntVal(amount), BoolVal(test is not None), BoolVal(test == "physical_presence")))
        if row["carried"]:
            entries.append(_entry("form2555HousingDeduction", amount, f"form2555:{index}", case["year"]))
            presence = {"physicalPresenceFullDays": 0} if row["presenceDays"] else {}
            people.append({"owner": owner, "qualifyingTest": test, "qualifyingDays": 0, **presence, "priorHousingDeductionCarryforwardCents": amount})
    if people:
        seed["foreignEarnedIncome"] = people
    return bool(people)


def _with_depletion(case: dict, entries: list, seed: dict) -> bool:
    properties = []
    for index, item in enumerate(case.get("depletion", [])):
        row = concrete_values(depletion_model(IntVal(item["amount"]), BoolVal(item["working"]), BoolVal(item["nonpassive"])))
        if row["carried"]:
            entries.append(_entry("depletion", item["amount"], f"oilgas:{item.get('id', index)}"))
            properties.append({
                **({"id": item["id"]} if "id" in item else {}), "propertyName": f"Property {index}",
                "isWorkingInterest": item["working"], "limitedLiability": row["limitedLiability"],
                "isIndependentProducer": item["independent"], "priorDepletionCarryforwardCents": item["amount"],
            })
    if properties:
        seed["oilGasBreaks"] = {"properties": properties}
    return bool(properties)


def carryover_credits_sync_expected(case: dict) -> dict:
    entries: list[dict] = []
    seed: dict = {}

    def carry(key: str, kind: str, store) -> None:
        row = concrete_values(single_carry_model(IntVal(case.get(key, 0))))
        if row["carried"]:
            entries.append(_entry(kind, row["amount"]))
            store(row["amount"])

    carry("investmentInterest", "investmentInterest", lambda cents: seed.update(priorYearInvestmentInterestCarryforwardCents=cents))
    _with_mortgage(case, entries, seed)
    _with_adoption(case, entries, seed)
    office = _with_office(case, entries, seed)
    carry("cleanEnergy", "cleanEnergyCredit", lambda cents: seed.update(form5695={"priorYearCarryforwardCents": cents}))
    housing = _with_housing(case, entries, seed)
    depletion = _with_depletion(case, entries, seed)
    return {
        "entries": [entry for entry in entries if entry["amountCents"] > 0],
        "seed": seed, "seedFields": sorted(seed),
        "officeWarning": office, "housingWarning": housing, "depletionWarning": depletion,
    }
