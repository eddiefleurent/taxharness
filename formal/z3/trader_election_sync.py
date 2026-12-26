"""IRC 475(f) trading: every marked position is ordinary, every other lot stays on Schedule D."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, IntVal, Ints, Not, Or, Sum

from common import ROUNDING_MODES, _line_nonneg, concrete_values, expect_counterexample, prove

__all__ = ["cases", "expected", "proof"]
DATES = ("dateAcquired", "dateSold")


def total(values):
    return Sum([IntVal(0), *values])


def marked_position(proceeds, basis, mode, *, capital_loss_limit=False):
    received, cost = _line_nonneg(proceeds, mode), _line_nonneg(basis, mode)
    gain = received - cost
    return received, cost, If(gain < -300_000, IntVal(-300_000), gain) if capital_loss_limit else gain


def ordinary_result(positions, mode, **mutation):
    marked = [marked_position(proceeds, basis, mode, **mutation) for proceeds, basis in positions]
    received, cost, gain = (total(column) for column in zip(*marked, strict=True)) if marked else (IntVal(0),) * 3
    return {"totalProceedsCents": received, "totalCostBasisCents": cost, "netOrdinaryGainLossCents": gain, "form4797Part2Line10Cents": gain}


def elected(marked, stated):
    """IRC 475(f)(3): marks are ordinary only with an election, stated or shown by marked lots."""
    return Or(stated, marked > 0)


def recognized(marked, stated, gain, *, assume_election=False):
    return If(Or(assume_election, elected(marked, stated)), gain, IntVal(0))


def prove_election():
    marked, gain = Ints("te_marked te_gain")
    stated = Bool("te_stated")
    prove("year-end marks change ordinary income only with an election", [
        marked >= 0, Not(Implies(recognized(marked, stated, gain) != 0, Or(stated, marked > 0))),
    ])
    expect_counterexample("a loss deducted with no election", [
        marked == 0, Not(stated), recognized(marked, stated, gain, assume_election=True) < 0,
    ])


def proof():
    prove_election()
    first, first_cost, second, second_cost = Ints("te_first te_first_cost te_second te_second_cost")
    amounts = [value >= 0 for value in (first, first_cost, second, second_cost)]
    both = [(first, first_cost), (second, second_cost)]
    for mode in ROUNDING_MODES:
        net = ordinary_result(both, mode)
        swapped = ordinary_result([(first_cost, first), (second_cost, second)], mode)
        slack = 0 if mode == "cents" else 200
        exact = first + second - first_cost - second_cost
        prove(f"section 475(f) gain and loss are the full economic change {mode}", [*amounts, Not(And(
            net["netOrdinaryGainLossCents"] == net["totalProceedsCents"] - net["totalCostBasisCents"],
            net["form4797Part2Line10Cents"] == -swapped["form4797Part2Line10Cents"],
            net["netOrdinaryGainLossCents"] - exact <= slack, exact - net["netOrdinaryGainLossCents"] <= slack,
            Implies(And(first == first_cost, second == second_cost), net["netOrdinaryGainLossCents"] == 0),
        ))])
        limited = ordinary_result(both, mode, capital_loss_limit=True)
        expect_counterexample(f"trading losses held to the $3,000 capital loss limit {mode}", [
            *amounts, limited["netOrdinaryGainLossCents"] > net["netOrdinaryGainLossCents"],
        ])


def lot(name, proceeds, basis, marked=None, **dates):
    held = {} if marked is None else {"isMarkToMarket": marked}
    return {"id": name, "description": f"Lot {name}", "proceedsCents": proceeds, "costBasisCents": basis, **held, **dates}


def adjustment(proceeds, basis, **fields):
    return {"description": "Year-end mark", "proceedsCents": proceeds, "costBasisCents": basis, **fields}


def cases():
    held = {"dateAcquired": "2025-01-02", "dateSold": "2025-03-04"}
    plain = [lot("p", 10_000, 5_000), lot("q", 7_000, 9_000, False, **held)]
    marked = [lot("m", 50_050, 20_049, True, **held), lot("n", 1, 40_050, True)]
    acquired, sold = lot("a", 300, 100, True, dateAcquired=held["dateAcquired"]), lot("s", 100, 300, True, dateSold=held["dateSold"])
    marks = [adjustment(30_050, 10_049, id="y1", **held), adjustment(100, 60_151)]
    partial = [adjustment(1, 0, dateAcquired="2025-05-05"), adjustment(0, 1, dateSold="2025-06-06"), adjustment(0, 0, id="z")]
    elections = [
        None, {"hasSection475Election": False, "adjustments": []}, {"hasSection475Election": True},
        {"hasSection475Election": True, "electionDate": "2025-03-15", "adjustments": marks},
        {"hasSection475Election": False, "adjustments": marks[:1]}, {"hasSection475Election": False, "adjustments": marks}, {"hasSection475Election": True, "adjustments": partial},
    ]
    lots = [[], plain, marked, [*plain, *marked], marked[:1], [acquired, sold], plain[:1]]
    return [
        {"lots": chosen, **({"election": election} if election else {}), "mode": mode}
        for mode in ROUNDING_MODES for chosen in lots for election in elections
    ]


def entry(source, mode):
    received, cost, gain = marked_position(IntVal(source["proceedsCents"]), IntVal(source["costBasisCents"]), mode)
    named = {key: source[key] for key in ("id", "description", *DATES) if key in source}
    return {**named, **concrete_values({"proceedsCents": received, "costBasisCents": cost, "ordinaryGainLossCents": gain})}


def expected(case):
    election, mode = case.get("election") or {}, case["mode"]
    marked = [held for held in case["lots"] if held.get("isMarkToMarket")]
    kept = [held for held in case["lots"] if held not in marked]
    positions = [*marked, *election.get("adjustments", [])]
    if not concrete_values({"v": elected(IntVal(len(marked)), BoolVal(election.get("hasSection475Election", False)))})["v"]:
        left_out = len(positions)
        return {"nonMtmLots": kept, "warnings": [{"code": "SECTION_475F_ELECTION_NOT_CONFIRMED", "cents": [], "entries": f"{left_out} {'entry' if left_out == 1 else 'entries'}"}] if left_out else []}
    totals = concrete_values(ordinary_result([(IntVal(p["proceedsCents"]), IntVal(p["costBasisCents"])) for p in positions], mode))
    return {
        "nonMtmLots": kept,
        "result": {
            "hasSection475Election": True,
            **({"electionDate": election["electionDate"]} if "electionDate" in election else {}),
            "entries": [entry(position, mode) for position in positions],
            **totals,
            "excludedFromWashSalesCount": len(marked),
        },
        "warnings": [
            {"code": "SECTION_475F_TRADER_MTM_ELECTION", "cents": [totals["netOrdinaryGainLossCents"]]},
            {"code": "SECTION_475F_TRADER_QBI_SSTB", "cents": []},
        ],
    }
