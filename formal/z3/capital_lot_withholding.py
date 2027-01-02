"""Capital lot withholding aggregation and split conservation."""

from itertools import product
from pathlib import Path

from z3 import And, Bool, If, Implies, Int, Not, Or

from common import expect_counterexample, prove
from graduated_replay import replay_bun_cases


def prove_capital_lot_withholding() -> None:
    fed, main, extra, fed2, main2, extra2, later = [Int(n) for n in ("fed", "main", "extra", "fed2", "main2", "extra2", "later")]
    crypto = Bool("crypto")

    def model(mutant=""):
        federal = fed + If(mutant == "drop_second_federal", 0, fed2)
        state = main + main2 + If(mutant == "drop_additional", 0, extra + extra2)
        has_state = Or(main > 0, And(extra > 0, mutant != "drop_state_evidence"))
        has_any = Or(has_state, And(fed > 0, mutant != "drop_federal_evidence"))

        def piece(i):
            retains = i <= 1 if mutant == "duplicate_first_piece" else i == 0
            return If(retains, fed, 0), If(retains, main + extra, 0)

        return federal, state, has_state, has_any, piece(0), piece(later), If(crypto, 1, 0) if mutant != "reverse_form" else If(crypto, 0, 1)

    def law(result):
        federal, state, has_state, has_any, first, rest, form = result
        return And(
            federal - fed2 == fed,
            state - (main + main2) == extra + extra2,
            has_state == (main + extra > 0),
            has_any == (fed + main + extra > 0),
            first[0] == fed, first[1] == main + extra,
            rest[0] == 0, rest[1] == 0,
            Implies(crypto, form == 1), Implies(Not(crypto), form == 0),
        )

    valid = [fed >= 0, main >= 0, extra >= 0, fed2 >= 0, main2 >= 0, extra2 >= 0, later > 0]
    prove("capital lots conserve federal and state withholding without duplicating split credits", [*valid, Not(law(model()))])
    for mutant in ("drop_second_federal", "drop_additional", "drop_state_evidence", "drop_federal_evidence", "duplicate_first_piece", "reverse_form"):
        expect_counterexample(f"capital lot withholding {mutant}", [*valid, Not(law(model(mutant)))])


FED = "box4FedWithheldCents"
STATE = "box16StateWithholdingCents"
WITHHOLDING_FIELDS = {FED, STATE, "state", "additionalStates"}


def capital_lot_withholding_sync_cases() -> list[dict]:
    lots = (
        {},
        {FED: 7},
        {"state": "NC", STATE: 11},
        {"additionalStates": [{"state": "NY", "withheldCents": 13}, {"state": "CA", "withheldCents": 17}]},
        {FED: 19, "state": "NC", STATE: 23, "additionalStates": [{"state": "NY", "withheldCents": 29}]},
        {FED: 0, "state": "NC", STATE: 0, "additionalStates": [{"state": "NY", "withheldCents": 0}]},
        {FED: 0, STATE: 0, "additionalStates": []},
        {FED: 1},
        {"state": "NC", STATE: 1},
        {"additionalStates": [{"state": "NY", "withheldCents": 1}]},
    )
    return [dict(lots=rows, lot={"source": source, "description": "retained", **lot}, pieceIndex=index)
            for rows, lot, index, source in product(
                ([], list(lots), [lots[2], lots[3]]), lots, (0, 1, 2, -1), ("1099-b", "crypto"),
            )]


def capital_lot_withholding_sync_expected(case: dict) -> dict:
    lots, lot = case["lots"], case["lot"]
    primary = [row.get(STATE, 0) for row in lots]
    extra = [item["withheldCents"] for row in lots for item in row.get("additionalStates", [])]
    single_state = [lot.get(STATE, 0), *(item["withheldCents"] for item in lot.get("additionalStates", []))]
    has_state = max(single_state) > 0
    return {
        "federalCents": sum(row.get(FED, 0) for row in lots),
        "stateCents": sum(primary) + sum(extra),
        "hasState": has_state,
        "hasAny": has_state or lot.get(FED, 0) > 0,
        "formName": {"crypto": "1099-DA", "1099-b": "1099-B"}[lot["source"]],
        "piece": lot if not case["pieceIndex"] else {k: v for k, v in lot.items() if k not in WITHHOLDING_FIELDS},
    }


def replay_capital_lot_withholding() -> None:
    replay_bun_cases(Path(__file__).with_name("bun_sync_capital_lot_withholding.js"), capital_lot_withholding_sync_cases(),
                     capital_lot_withholding_sync_expected, "capital-lot-withholding")


if __name__ == "__main__":
    prove_capital_lot_withholding()
    replay_capital_lot_withholding()
