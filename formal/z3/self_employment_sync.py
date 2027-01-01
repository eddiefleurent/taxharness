"""Schedule C and Form 1099 income by owner before Schedule SE, with Schedule E and other-income routing."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, Bools, If, Implies, Int, Ints, IntVal, Not, Or, Sum

from common import OASDI_BASES, ROUNDING_MODES, _line_signed, concrete_values, expect_counterexample, prove, zmax, zmin
from se import form_1099_misc_model, se_model
from self_employment_sync_cases import self_employment_sync_cases as cases

__all__ = ["cases", "expected", "proof"]
PRIMARY, SPOUSE = 1, 2
OWNERS = {None: 0, "primary": PRIMARY, "spouse": SPOUSE}
MISC_BOXES = (
    "box1RentsCents", "box2RoyaltiesCents", "box3OtherIncomeCents", "box5FishingBoatProceedsCents",
    "box6MedicalHealthCarePaymentsCents", "box8SubstitutePaymentsCents",
)


def owned(rows, owner):
    """Total of (amount, owner code, counted) rows that belong to one owner."""
    return Sum([IntVal(0), *[If(And(code == owner, counts), amount, 0) for amount, code, counts in rows]])


def misc_row(boxes, subject, box6_excluded, explicit, scalar_owner, withheld):
    routed = form_1099_misc_model(*boxes, subject, box6_excluded, explicit, scalar_owner)
    return {
        "owner": routed["ownerCode"], "se": routed["seCents"], "other": routed["otherIncomeCents"], "withheld": withheld,
        "rents": If(subject, 0, boxes[0]), "royalties": If(subject, 0, boxes[1]),
    }


def income_summary(facts, joint, mode, *, count_separate_spouse=False, rents_on_both=False):
    """One owner's Schedule C is the sum of its rounded lines, and a separate return leaves the spouse out."""
    def line(cents):
        return _line_signed(cents, mode)

    def present(code):
        return BoolVal(True) if count_separate_spouse else Or(joint, code != SPOUSE)

    miscs = [{**row, "on": present(row["owner"])} for row in facts["miscs"]]
    out = {}
    for owner in (PRIMARY, SPOUSE):
        filed = present(IntVal(owner))
        scalar = facts["scalarOwner"] == owner
        lines = {
            "base": If(scalar, line(facts["base"]), 0),
            "own": line(facts["spouseBase"]) if owner == SPOUSE else IntVal(0),
            "expenses": If(scalar, line(facts["expenses"]), 0),
            "nec": line(owned([(amount, code, BoolVal(True)) for amount, code, _ in facts["necs"]], owner)),
            "k": line(owned(facts["ks"], owner)),
            "misc": line(owned([(row["se"], row["owner"], BoolVal(True)) for row in miscs], owner)),
        }
        lines = {key: If(filed, value, 0) for key, value in lines.items()}
        scalar_profit = lines["base"] + lines["own"] - lines["expenses"] + lines["nec"] + lines["k"] + lines["misc"]
        businesses = If(filed, owned(facts["businesses"], owner), 0)
        has_business = And(filed, Or(BoolVal(False), *[code == owner for _, code, _ in facts["businesses"]]))
        has_line = Or(*[value != 0 for value in lines.values()])
        out[owner] = {
            "lines": lines, "scalar": scalar_profit, "profit": scalar_profit + businesses, "expenses": lines["expenses"],
            "scalarActivity": has_line, "activity": Or(has_line, has_business), "hasBusiness": has_business,
        }

    def routed(key):
        return line(Sum([IntVal(0), *[If(row["on"], row[key], 0) for row in miscs]]))

    rents, royalties = routed("rents"), routed("royalties")
    withheld = [(amount, present(code)) for _, code, amount in facts["necs"]] + [(row["withheld"], row["on"]) for row in miscs]
    return {
        PRIMARY: out[PRIMARY], SPOUSE: out[SPOUSE], "total": out[PRIMARY]["profit"] + out[SPOUSE]["profit"],
        "rents": rents, "royalties": royalties, "other": routed("other") + (rents if rents_on_both else 0),
        "withheld": Sum([IntVal(0), *[If(counts, amount, 0) for amount, counts in withheld]]),
    }


def covered_wages(rows, owner):
    """Wages, tips and railroad compensation on one owner's Forms W-2 that use up that owner's Social Security wage base."""
    return owned([(box3 + box7 + rrta, code, BoolVal(True)) for box3, box7, rrta, code in rows], owner)


def prove_covered_wages():
    first, second = Ints("cw_a3 cw_a7 cw_arr cw_a_owner"), Ints("cw_b3 cw_b7 cw_brr cw_b_owner")
    rows = [tuple(first), tuple(second)]
    domain = [bound for row in rows for bound in (*[cents >= 0 for cents in row[:3]], Or(row[3] == PRIMARY, row[3] == SPOUSE))]
    mine, theirs = covered_wages(rows, PRIMARY), covered_wages(rows, SPOUSE)
    everything = Sum([cents for row in rows for cents in row[:3]])
    prove("each covered wage dollar counts for exactly one spouse", [*domain, mine + theirs != everything])
    prove("a spouse with no Form W-2 has no covered wages", [*domain, first[3] == PRIMARY, second[3] == PRIMARY, theirs != 0])
    expect_counterexample("tips left out of covered wages", [*domain, mine + theirs > everything - first[1]])


def wages_row(w2s):
    keys = ("box3SsWagesCents", "box7SocialSecurityTipsCents", "rrtaCompensationCents")
    rows = [(*[IntVal(w2.get(key, 0)) for key in keys], IntVal(OWNERS[w2["owner"]])) for w2 in w2s]
    return concrete_values({"primary": covered_wages(rows, PRIMARY), "spouse": covered_wages(rows, SPOUSE)})


def blank_box3_cents(row, joint, taxed):
    """Self-employment earnings that a blank Form W-2 Box 3 leaves open to Social Security tax, or 0 when no question arises."""
    box1, box3, rrta, code = row
    asks = And(Or(joint, code != SPOUSE), box1 > 0, box3 == 0, rrta == 0)
    return If(asks, If(code == SPOUSE, taxed[SPOUSE], taxed[PRIMARY]), 0)


def prove_blank_box3():
    profit, covered, cap, box1, code = Ints("bb_profit bb_covered bb_cap bb_box1 bb_code")
    joint = Bool("bb_joint")
    row = (box1, IntVal(0), IntVal(0), code)
    domain = [covered >= 0, cap >= 0, box1 > 0, Or(code == PRIMARY, code == SPOUSE)]
    for mode in ROUNDING_MODES:
        se = se_model(profit, covered, cap, mode)
        asked = blank_box3_cents(row, joint, {PRIMARY: se["oasdiBase"], SPOUSE: IntVal(0)})
        prove(f"a blank Box 3 is questioned only while covered wages leave earnings to tax {mode}", [
            *domain, Not(Implies(asked > 0, And(code == PRIMARY, se["ownerWages"] < cap, asked <= se["seNetEarningsCents"]))),
        ])
        floored = zmin(se["seNetEarningsCents"], zmax(1, cap - se["ownerWages"]))
        expect_counterexample(f"a one-cent floor under the remaining wage base {mode}", [
            *domain, code == PRIMARY, covered == cap, asked == 0,
            blank_box3_cents(row, joint, {PRIMARY: floored, SPOUSE: IntVal(0)}) == 1,
        ])


def blank_box3_row(case):
    w2s, cap = case["w2s"], OASDI_BASES[case["year"]]
    wages = wages_row(w2s)
    taxed = {
        owner: se_model(IntVal(case[f"{name}Profit"]), IntVal(wages[name]), IntVal(cap), case["mode"])["oasdiBase"]
        for owner, name in ((PRIMARY, "primary"), (SPOUSE, "spouse"))
    }
    keys = ("box1WagesCents", "box3SsWagesCents", "rrtaCompensationCents")
    rows = [(*[IntVal(w2.get(key, 0)) for key in keys], IntVal(OWNERS[w2["owner"]])) for w2 in w2s]
    asked = concrete_values({str(index): blank_box3_cents(row, BoolVal(case["status"] == "mfj"), taxed) for index, row in enumerate(rows)})
    return [{"index": int(index), "taxedCents": cents} for index, cents in asked.items() if cents > 0]


def symbolic_facts():
    base, spouse_base, expenses, scalar_owner = Ints("se_base se_spouse_base se_expenses se_scalar_owner")
    nec, nec_held, k, trade = Ints("se_nec se_nec_held se_k se_trade")
    nec_owner, k_owner, trade_owner, explicit, held = Ints("se_nec_owner se_k_owner se_trade_owner se_misc_owner se_misc_held")
    boxes = [Int(f"se_misc_{index}") for index in range(6)]
    subject, box6_excluded, personal = Bools("se_subject se_box6_excluded se_personal")
    facts = {
        "scalarOwner": scalar_owner, "base": base, "spouseBase": spouse_base, "expenses": expenses,
        "necs": [(nec, nec_owner, nec_held)], "ks": [(k, k_owner, Not(personal))], "businesses": [(trade, trade_owner, BoolVal(True))],
        "miscs": [misc_row(boxes, subject, box6_excluded, explicit, scalar_owner, held)],
    }
    domain = [
        *[amount >= 0 for amount in (expenses, nec, nec_held, k, held, *boxes)], explicit >= 0, explicit <= 2,
        *[Or(code == PRIMARY, code == SPOUSE) for code in (scalar_owner, nec_owner, k_owner, trade_owner)],
    ]
    everything = base + spouse_base - expenses + nec + If(personal, 0, k) + trade + Sum(boxes)
    return facts, domain, everything


def proof():
    prove_covered_wages()
    prove_blank_box3()
    facts, domain, everything = symbolic_facts()
    joint = Bool("se_joint")
    (nec, nec_owner, nec_held), = facts["necs"]
    for mode in ROUNDING_MODES:
        result = income_summary(facts, joint, mode)
        for owner, label in ((PRIMARY, "primary"), (SPOUSE, "spouse")):
            mine = result[owner]
            prove(f"{label} income or expense always marks Schedule C activity {mode}", [*domain, Not(And(
                Implies(mine["scalar"] != 0, mine["scalarActivity"]), Implies(mine["profit"] != 0, mine["activity"]),
                Implies(mine["hasBusiness"], mine["activity"]), Implies(Not(mine["activity"]), mine["profit"] == 0),
            ))])
        prove(f"a separate return reports none of the spouse's business income {mode}", [*domain, Not(joint), Not(And(
            result[SPOUSE]["profit"] == 0, result[SPOUSE]["expenses"] == 0, Not(result[SPOUSE]["activity"]),
            Implies(nec_owner == SPOUSE, result["withheld"] == If(facts["miscs"][0]["owner"] == SPOUSE, 0, facts["miscs"][0]["withheld"])),
        ))])
    exact = income_summary(facts, joint, "cents")
    reported = exact["total"] + exact["rents"] + exact["royalties"] + exact["other"]
    prove("a joint return reports every business and Form 1099-MISC dollar exactly once", [*domain, joint, reported != everything])
    leaked = income_summary(facts, joint, "cents", count_separate_spouse=True)
    expect_counterexample("spouse Form 1099-NEC counted on a separate return", [*domain, Not(joint), nec > 0, leaked[SPOUSE]["profit"] > 0])
    expect_counterexample("spouse withholding credited on a separate return", [
        *domain, Not(joint), nec_owner == SPOUSE, nec_held > 0, leaked["withheld"] > exact["withheld"],
    ])
    doubled = income_summary(facts, joint, "cents", rents_on_both=True)
    expect_counterexample("Form 1099-MISC rents reported on Schedule E and as other income", [
        *domain, joint, doubled["total"] + doubled["rents"] + doubled["royalties"] + doubled["other"] > everything,
    ])


def net_business(row, mode):
    """Schedule C line 31 from the receipts and costs that a replay row states."""
    costs = {key: value for key, value in row.items() if key.endswith("Cents") and key not in ("grossReceiptsCents", "otherIncomeCents")}
    income = [_line_signed(IntVal(row.get(key, 0)), mode) for key in ("grossReceiptsCents", "otherIncomeCents")]
    return Sum(income) - Sum([IntVal(0), *[_line_signed(IntVal(cost), mode) for cost in costs.values()]])


def linked_business(slip, businesses):
    """Index of the one same-owner business that owes self-employment tax and answers to the link, id before name."""
    link = slip.get("scheduleCBusinessId")
    for field in ("id", "businessName"):
        found = [
            index for index, row in enumerate(businesses)
            if link and row.get(field) == link and row["owner"] == slip["owner"]
            and not (row.get("statutoryEmployee") or row.get("isTraderBusiness"))
        ]
        if found:
            return found[0] if len(found) == 1 else None
    return None


def concrete_facts(given, mode):
    shops = given.get("scheduleCBusinesses", [])
    links = [linked_business(slip, shops) for slip in given.get("form1099Necs", [])]
    receipts = [
        row["grossReceiptsCents"] + sum(
            slip["box1NonemployeeCompensationCents"] for slip, link in zip(given.get("form1099Necs", []), links, strict=True) if link == index
        )
        for index, row in enumerate(shops)
    ]
    scalar_owner = IntVal(OWNERS[given["scheduleCOwner"]])
    miscs = [
        misc_row(
            [IntVal(row.get(box, 0)) for box in MISC_BOXES], BoolVal(bool(row.get("subjectToSeTax"))),
            BoolVal(row.get("box6SubjectToSeTax") is False), IntVal(OWNERS[row.get("owner")]), scalar_owner, IntVal(row.get("box4FedWithheldCents", 0)),
        )
        for row in given.get("form1099Miscs", [])
    ]
    return {
        "scalarOwner": scalar_owner, "base": IntVal(given["scheduleCNetProfitCents"]),
        "spouseBase": IntVal(given["spouseScheduleCNetProfitCents"]), "expenses": IntVal(given.get("scheduleCExpensesCents", 0)),
        "necs": [
            (IntVal(row["box1NonemployeeCompensationCents"] if link is None else 0), IntVal(OWNERS[row["owner"]]), IntVal(row.get("box4FedWithheldCents", 0)))
            for row, link in zip(given.get("form1099Necs", []), links, strict=True)
        ],
        "ks": [
            (IntVal(row["box1aGrossAmountCents"]), IntVal(OWNERS[row["owner"]]), BoolVal(not row.get("isPersonalOrNonBusiness")))
            for row in given.get("form1099Ks", [])
        ],
        "businesses": [
            (net_business({**row, "grossReceiptsCents": total}, mode), IntVal(OWNERS[row["owner"]]), BoolVal(True))
            for row, total in zip(shops, receipts, strict=True)
        ],
        "miscs": miscs,
    }


def expected(case):
    if case["kind"] == "wages":
        return wages_row(case["w2s"])
    if case["kind"] == "blankBox3":
        return blank_box3_row(case)
    if case["kind"] == "profit":
        result = income_summary(concrete_facts(case["input"], "cents"), BoolVal(case["joint"]), "cents")
        return concrete_values({"primary": result[PRIMARY]["profit"], "spouse": result[SPOUSE]["profit"]})
    result = income_summary(concrete_facts(case["input"], case["mode"]), BoolVal(case["status"] == "mfj"), case["mode"])
    mine, theirs = result[PRIMARY], result[SPOUSE]
    return concrete_values({
        "scheduleCNetProfitCents": result["total"], "primarySeProfitCents": mine["profit"], "spouseSeProfitCents": theirs["profit"],
        "primaryScalarSeProfitCents": mine["scalar"], "spouseScalarSeProfitCents": theirs["scalar"],
        "primaryExpensesCents": mine["expenses"], "spouseExpensesCents": theirs["expenses"],
        "primaryHasScalarActivity": mine["scalarActivity"], "spouseHasScalarActivity": theirs["scalarActivity"],
        "primaryHasActivity": mine["activity"], "spouseHasActivity": theirs["activity"],
        "hasScheduleCActivity": Or(mine["activity"], theirs["activity"]), "miscScheduleECents": result["rents"] + result["royalties"],
        "miscRentsCents": result["rents"], "miscRoyaltiesCents": result["royalties"], "otherIncomeCents": result["other"],
        "necAndMiscFedWithheldCents": result["withheld"],
    })
