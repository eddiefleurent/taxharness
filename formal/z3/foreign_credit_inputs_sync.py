"""IRC 904(b)(2), 904(d) and 904(j) inputs to Form 1116: source completeness, rate groups, the $20,000 exception and the direct-credit cap."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, IntVal, Ints, Not, Or, Sum

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, concrete_values, expect_counterexample, prove
from foreign_credit_inputs_sync_cases import AMT_28_START, DIRECT_CAP, edges_for
from foreign_credit_inputs_sync_cases import foreign_credit_inputs_sync_cases as cases
from form_1116 import FORM_1116_OUTPUT_KEYS, form_1116_model
from form_1116_rate_groups import FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS, resolve_regular_form_1116_rate_groups_model

__all__ = ["cases", "expected", "proof"]
GAIN_FIELDS = {
    "passive": "foreignQualifiedDividendsAndLtcgCents", "general": "foreignGeneralQdcgCents",
    "foreignBranch": "foreignBranchQdcgCents", "section951a": "foreignSection951aQdcgCents",
}


def slip(included, tax=0, income=None, gain=None) -> dict:
    """One 1099 as Z3 facts: whether this return reports it, foreign tax withheld, and which foreign amounts the payer gave."""
    return {
        "included": included, "tax": tax, "hasIncome": BoolVal(income is not None), "income": 0 if income is None else income,
        "hasGain": BoolVal(gain is not None), "gain": 0 if gain is None else gain,
    }


def passive_income_model(entered, has_entered, interest: list[dict], dividends: list[dict], *, count_spouse: bool = False, ignore_untraced: bool = False) -> dict:
    """Foreign passive income is known only when the filer entered it or every taxed slip on the return reports it."""
    def on_return(row):
        return Or(row["included"], BoolVal(count_spouse))

    taxed = Or(BoolVal(False), *[And(on_return(row), row["tax"] > 0) for row in dividends])
    traced = And(BoolVal(True), *[Implies(And(on_return(row), row["tax"] > 0), Or(row["hasIncome"], BoolVal(ignore_untraced))) for row in dividends])
    reported = Or(BoolVal(False), *[And(on_return(row), row["hasIncome"]) for row in dividends])
    interest_taxed = Or(BoolVal(False), *[And(on_return(row), row["tax"] > 0) for row in interest])
    known = Or(has_entered, And(Not(interest_taxed), If(taxed, traced, reported)))
    total = If(has_entered, entered, 0) + Sum([IntVal(0), *[If(And(on_return(row), row["hasIncome"]), row["income"], 0) for row in dividends]])
    return {"known": known, "total": total}


def foreign_gain_model(entered, has_entered, dividends: list[dict]) -> dict:
    known = Or(has_entered, *[And(row["included"], row["hasGain"]) for row in dividends])
    total = If(has_entered, entered, 0) + Sum([IntVal(0), *[If(And(row["included"], row["hasGain"]), row["gain"], 0) for row in dividends]])
    return {"known": known, "total": total}


def adjustment_exception_model(line18, gain, foreign_gains, ceiling24, mode: str, *, inclusive: bool = False) -> dict:
    """Form 1116 instructions: ordinary income within the 24 percent bracket and foreign gains under $20,000 in all categories together."""
    ordinary = _max0(line18 - gain)
    foreign = _line_nonneg(foreign_gains, mode)
    under = foreign <= FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS if inclusive else foreign < FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS
    return {"ordinary": ordinary, "applies": And(ordinary <= ceiling24, under)}


def direct_credit_model(paid, cap, *, capped: bool = True) -> dict:
    return {"allowed": _min2(paid, cap) if capped else paid, "exceeds": paid > cap}


def _prove_sources() -> None:
    entered, *amounts = Ints("fci_entered fci_tax0 fci_income0 fci_tax1 fci_income1 fci_interest")
    has_entered = Bool("fci_has_entered")
    dividends = [
        {"included": Bool(f"fci_included{i}"), "tax": amounts[2 * i], "hasIncome": Bool(f"fci_has_income{i}"), "income": amounts[2 * i + 1]} for i in range(2)
    ]
    interest = [{"included": Bool("fci_included_interest"), "tax": amounts[4]}]
    domain = [value >= 0 for value in (entered, *amounts)]
    row = passive_income_model(entered, has_entered, interest, dividends)
    untraced = Or(*[And(d["included"], d["tax"] > 0, Not(d["hasIncome"])) for d in dividends], And(interest[0]["included"], interest[0]["tax"] > 0))
    prove("foreign passive income stays unknown while any taxed slip lacks its foreign income", [*domain, Not(has_entered), untraced, row["known"]])
    prove("foreign passive income never counts a slip left off the return", [
        *domain, row["total"] != If(has_entered, entered, 0) + Sum([If(d["included"], If(d["hasIncome"], d["income"], 0), 0) for d in dividends]),
    ])
    expect_counterexample("credit claimed on a slip with untraced foreign income", [
        *domain, Not(has_entered), untraced, passive_income_model(entered, has_entered, interest, dividends, ignore_untraced=True)["known"],
    ])
    expect_counterexample("a separate filer counting the spouse's foreign income", [
        *domain, passive_income_model(entered, has_entered, interest, dividends, count_spouse=True)["total"] > row["total"],
    ])


def _prove_exception() -> None:
    line18, gain, foreign, more, ceiling = Ints("fci_line18 fci_gain fci_foreign fci_more fci_ceiling")
    domain = [line18 >= 0, gain > 0, foreign >= 0, more >= 0, ceiling > 0]
    for mode in ROUNDING_MODES:
        row = adjustment_exception_model(line18, gain, foreign, ceiling, mode)
        prove(f"the $20,000 exception fails at the threshold and above the 24 percent bracket {mode}", [
            *domain, row["applies"], Or(foreign >= FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS, line18 - gain > ceiling),
        ])
        prove(f"foreign gains in another category never restore the exception {mode}", [
            *domain, Not(row["applies"]), adjustment_exception_model(line18, gain, foreign + more, ceiling, mode)["applies"],
        ])
        lax = adjustment_exception_model(line18, gain, foreign, ceiling, mode, inclusive=True)
        expect_counterexample(f"adjustment exception at exactly $20,000 {mode}", [*domain, foreign == FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS, lax["applies"]])


def _prove_direct_credit() -> None:
    paid, cap = Ints("fci_paid fci_cap")
    row = direct_credit_model(paid, cap)
    prove("IRC 904(j) direct credit is the lesser of tax and cap", [paid >= 0, cap > 0, Not(And(
        row["allowed"] <= paid, row["allowed"] <= cap, Or(row["allowed"] == paid, row["allowed"] == cap), row["exceeds"] == (row["allowed"] < paid),
    ))])
    expect_counterexample("direct credit above the IRC 904(j) cap", [paid >= 0, cap > 0, direct_credit_model(paid, cap, capped=False)["allowed"] > cap])


def proof() -> None:
    _prove_sources()
    _prove_exception()
    _prove_direct_credit()


def allowance_expected(case: dict) -> dict:
    cap = DIRECT_CAP[case["status"]]
    params_cap = DIRECT_CAP["single" if case["survivingSpouse"] else case["status"]]
    out = {"cap": cap}
    for key, limit in (("byStatus", cap), ("byParams", params_cap)):
        row = concrete_values(direct_credit_model(IntVal(case["paid"]), IntVal(limit)))
        out[key] = {"capCents": limit, "allowedCents": row["allowed"], "exceedsCap": row["exceeds"]}
    return out


def _slips(case: dict) -> tuple[list[dict], list[dict]]:
    joint = case["status"] == "mfj" and not case["survivingSpouse"]

    def rows(key, tax):
        return [
            slip(BoolVal(joint or given["owner"] != "spouse"), IntVal(given.get(tax, 0)), given.get("foreignPassiveIncomeCents"), given.get(GAIN_FIELDS["passive"]))
            for given in case["input"].get(key, [])
        ]

    return rows("form1099Ints", "box6ForeignTaxPaidCents"), rows("form1099Divs", "box7ForeignTaxPaidCents")


def _known(row: dict) -> int | None:
    values = concrete_values(row)
    return values["total"] if values["known"] else None


def _passive_gain(case: dict) -> int | None:
    entered = case["input"].get(GAIN_FIELDS["passive"])
    return _known(foreign_gain_model(IntVal(entered or 0), BoolVal(entered is not None), _slips(case)[1]))


def sources_expected(case: dict) -> dict:
    interest, dividends = _slips(case)
    entered = case["input"].get("foreignPassiveIncomeCents")
    passive = passive_income_model(IntVal(entered or 0), BoolVal(entered is not None), interest, dividends)
    return {"passive": _known(passive), "gains": _passive_gain(case)}


def _limitation(given: dict, mode: str) -> dict:
    """Form 1116 for one category from the engine's own input names; a missing optional input is zero."""
    gains = given.get("qdcg")
    spec = None
    if gains is not None:
        optional = {"topRate": "topRatePercent", "worldwide25": "worldwide25Cents", "worldwide28": "worldwide28Cents", "stackingBase": "stackingBaseCents"}
        spec = {
            "foreignQdcg": IntVal(gains["foreignQdcgCents"]), "worldwideNcg": IntVal(gains["worldwideNetCapitalGainCents"]),
            "l1": IntVal(gains["ltcgEdges"][0]), "l2": IntVal(gains["ltcgEdges"][1]),
            **{key: gains[name] if key == "topRate" else IntVal(gains[name]) for key, name in optional.items() if name in gains},
        }
        if "amtRateGroups" in gains:
            groups = gains["amtRateGroups"]
            spec |= {"line30": IntVal(groups["line30"]), "line33": IntVal(groups["line33"]), "adjustLine18": BoolVal(groups["line17"] != 0)}
        if "exception" in gains:
            facts = gains["exception"]
            row = adjustment_exception_model(
                IntVal(facts["regularOrdinaryIncomeCents"]), IntVal(0), IntVal(facts["allBasketForeignQdcgCents"]), facts["ordinaryTop24CeilingCents"], mode,
            )
            spec |= {"exception": row["applies"], **({"amtCeiling": facts["amtOrdinaryCeilingCents"]} if "stackingBaseCents" in gains else {})}
    row = form_1116_model(
        IntVal(given["foreignTaxPaidCents"]), IntVal(given["foreignPassiveIncomeCents"]), IntVal(given["worldwideTaxableIncomeCents"]),
        IntVal(given["regularTaxCents"]), mode, prior_carryforward=IntVal(given.get("vintagePriorCents", given.get("priorCarryforwardCents", 0))),
        worldwide_gross=IntVal(given.get("worldwideGrossIncomeCents", 0)), deduction=IntVal(given.get("deductionCents", 0)),
        related_expenses=IntVal(given.get("relatedExpensesCents", 0)), gross_foreign=IntVal(given.get("grossForeignIncomeCents", 0)), qdcg=spec,
    )
    return concrete_values({key: row[key] for key in FORM_1116_OUTPUT_KEYS})


def limitation_expected(case: dict) -> dict:
    form = _limitation(case["inputs"], case["mode"])
    return {"form": form, "amt": {
        "foreignIncomeCents": form["foreignPassiveIncomeCents"], "relatedExpensesCents": form["relatedExpensesCents"], "grossForeignIncomeCents": form["grossForeignIncomeCents"],
    }}


def _basket_gains(case: dict, line18) -> dict:
    ctx, given = case["ctx"], case["input"]
    ordinary, preferential = edges_for(case["year"], case["status"])
    gain = ctx["netCapitalGainCents"]
    foreign = {name: _passive_gain(case) if name == "passive" else given.get(field, 0) for name, field in GAIN_FIELDS.items()}
    groups = concrete_values(resolve_regular_form_1116_rate_groups_model(
        line18, IntVal(gain), IntVal(ctx.get("unrecapturedSection1250GainCents", 0)), IntVal(ctx.get("rate28GainCents", 0)),
        IntVal(ctx.get("scheduleDLine10Cents", gain)), IntVal(ordinary[3]),
    ))
    everywhere = Sum([IntVal(cents or 0) for cents in foreign.values()])
    exception = concrete_values({
        "regularOrdinaryIncomeCents": adjustment_exception_model(line18, IntVal(gain), everywhere, ordinary[3], "cents")["ordinary"],
        "ordinaryTop24CeilingCents": ordinary[3], "amtOrdinaryCeilingCents": AMT_28_START[case["status"]], "allBasketForeignQdcgCents": everywhere,
    })
    rare = {key: groups[key] for key in ("worldwide25Cents", "worldwide28Cents") if groups[key] > 0}
    return {
        name: None if gain <= 0 or cents is None else {
            "foreignQdcgCents": cents, "worldwideNetCapitalGainCents": groups["worldwideNetCapitalGainCents"], **rare, "exception": exception,
            "topRatePercent": 37, "ltcgEdges": list(ctx.get("ltcgEdges", preferential)),
        }
        for name, cents in foreign.items()
    }


def baskets_expected(case: dict) -> dict:
    ctx, given = case["ctx"], case["input"]
    line18 = _max0(IntVal(ctx["taxableIncomeBeforeFloorCents"]) + ctx["seniorDeductionCents"])
    entered = {"foreignIncomeCents": given.get("foreignGeneralIncomeCents", 0), "relatedExpensesCents": given.get("foreignGeneralExpensesCents", 0)}
    gross = ctx.get("worldwideGrossIncomeCents", ctx["totalIncomeCents"])
    gains = _basket_gains(case, line18)
    taxable = concrete_values({"line18": line18})["line18"]
    form = _limitation({
        "foreignTaxPaidCents": ctx["foreignTaxPaidCents"], "foreignPassiveIncomeCents": case["passiveIncome"], "worldwideGrossIncomeCents": gross,
        "relatedExpensesCents": given.get("foreignPassiveExpensesCents", 0), "deductionCents": ctx["deductionCents"], "worldwideTaxableIncomeCents": taxable,
        "regularTaxCents": ctx["incomeTaxCents"], **({"qdcg": gains["passive"]} if gains["passive"] else {}),
        "priorCarryforwardCents": ctx.get("priorCarryforwardCents", 0) if case["vintagePrior"] is None else case["vintagePrior"],
    }, case["mode"])
    return {"line18": taxable, "line3e": gross, "general": ctx.get("generalIncome", entered), "entered": entered, "gains": gains, "form": form}


KINDS = {"allowance": allowance_expected, "sources": sources_expected, "limitation": limitation_expected, "baskets": baskets_expected}


def expected(case: dict) -> dict:
    return KINDS[case["kind"]](case)
