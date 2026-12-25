"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/form-1099-da-reconcile.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from capital_assets_sync_common import day_of, first_text, scalar
from common import _abs, concrete_values, expect_counterexample, prove
from crypto_1099da_lots import missing_basis_predicate_z3

TOLERANCE_CENTS = 100
MAX_SAFE = 9_007_199_254_740_991


def duplicate_pair_z3(reported, imported, tolerance: int = TOLERANCE_CENTS) -> dict:
    """A broker row and an imported row are one disposal when proceeds differ by at most one dollar."""
    distance = _abs(reported - imported)
    return {"distance": distance, "duplicate": distance <= tolerance, "difference": reported - imported}


def claim_z3(reported, first, second, first_name_wins, *, nearest: bool = True):
    """Which of two imported rows one broker row claims: 1, 2, or 0 when neither is close enough."""
    a, b = duplicate_pair_z3(reported, first), duplicate_pair_z3(reported, second)
    closer = Or(a["distance"] < b["distance"], And(a["distance"] == b["distance"], first_name_wins)) if nearest else first_name_wins
    return If(And(a["duplicate"], Or(Not(b["duplicate"]), closer)), 1, If(b["duplicate"], 2, 0))


def prove_form_1099_da_reconcile_sync() -> None:
    reported, first, second = Ints("da_rep da_first da_second")
    named = Bool("da_first_name")

    def law(nearest: bool):
        pick = claim_z3(reported, first, second, named, nearest=nearest)
        chosen = If(pick == 1, first, second)
        other = If(pick == 1, second, first)
        return And(
            Implies(pick != 0, And(_abs(reported - chosen) <= 100, _abs(reported - chosen) <= _abs(reported - other))),
            Implies(pick == 0, And(_abs(reported - first) > 100, _abs(reported - second) > 100)),
            Implies(And(first == second, pick != 0), (pick == 1) == named),
        )

    prove("1099-DA duplicate claim is nearest, within tolerance, and tie-broken by lot id", [Not(law(True))])
    expect_counterexample("1099-DA duplicate claim ignoring distance", [Not(law(False))])
    pair = duplicate_pair_z3(reported, first)
    prove("1099-DA duplicate proceeds difference is symmetric and bounded", [
        pair["duplicate"], Not(And(pair["difference"] <= 100, pair["difference"] >= -100, first + pair["difference"] == reported)),
    ])
    wide = duplicate_pair_z3(reported, first, TOLERANCE_CENTS + 1)
    expect_counterexample("1099-DA tolerance widened by one cent", [wide["duplicate"], Not(And(wide["difference"] <= 100, wide["difference"] >= -100))])


def _coin(name: str, proceeds: int, broker_row: bool | None, **fields) -> dict:
    flag = {} if broker_row is None else {"reportedOn1099B": broker_row}
    return {"id": name, "symbol": "BTC", "dateSold": "2025-06-01", "proceedsCents": proceeds, "costBasisCents": 100, "covered": False, **flag, **fields}


def _pairs(reported: list[tuple[str, int]], imported: list[tuple[str, int]], **fields) -> dict:
    return {"lots": [*[_coin(name, cents, True, **fields) for name, cents in reported], *[_coin(name, cents, False, **fields) for name, cents in imported]]}


def form_1099_da_reconcile_sync_cases() -> list[dict]:
    r, c = [("r1", 50_000)], [("c1", 50_000)]
    missing = {"costBasisCents": 0}
    return [
        {"lots": []}, _pairs(r, []), _pairs([], c), _pairs(r, c), {"lots": [*_pairs(r, c)["lots"], _coin("s1", 50_000, True, source="1099-b")]},
        {"lots": [_coin("s1", 50_000, True, source="1099-b"), _coin("s2", 50_000, False, source="1099-b")]},
        *[_pairs(r, [("c1", 50_000 + gap)]) for gap in (-102, -101, -100, -99, -1, 1, 2, 99, 100, 101, 102)],
        *[_pairs(r, [("c1", 50_000 + a), ("c2", 50_000 + b)]) for a, b in ((-5, 5), (5, -5), (-5, 6), (-6, 5), (0, 1), (1, 0), (-100, 100), (0, 0), (300, 200), (-300, 300))],
        *[_pairs(r, [("c2", 50_000 + a), ("c1", 50_000 + b)]) for a, b in ((-5, 5), (5, -5), (0, 0))], _pairs(r, [("c1", 49_995), ("c1", 50_005)]),
        _pairs([("r1", 50_000), ("r2", 50_000)], c), _pairs([("r1", 50_000), ("r2", 50_003)], [("c1", 50_003)]), _pairs([("r2", 50_000), ("r1", 50_000)], [("c1", 50_010), ("c2", 50_010)]),
        _pairs([("r1", 50_000), ("r2", 50_010)], [("c1", 50_010), ("c2", 50_005)]), _pairs([("r1", 50_000), ("r2", 50_002)], [("c1", 50_001)]),
        _pairs([("r1", 1_000), ("r2", 2_000), ("r3", 3_000)], [("c1", 2_000), ("c2", 9_000)]), _pairs([("r1", 1_000), ("r2", 9_000)], [("c1", 5_000), ("c2", 6_000), ("c3", 9_050)]),
        _pairs([("r1", 1_000), ("r2", 2_000), ("r3", 3_000), ("r4", 3_000)], [("c4", 3_000), ("c3", 3_000), ("c2", 3_000), ("c1", 2_050)]),
        _pairs([("r1", 1_000), ("r2", 1_000), ("r3", 1_000)], [("c3", 1_050), ("c1", 1_050), ("c2", 950), ("c0", 1_050)]),
        _pairs([("r1", 100), ("r2", 200)], [("c1", 199), ("c2", 101)]), _pairs([("r1", MAX_SAFE - 40)], [("c1", MAX_SAFE)]), _pairs([("r1", MAX_SAFE)], [("c1", MAX_SAFE)]),
        _pairs([("r1", 60 - MAX_SAFE)], [("c1", -MAX_SAFE)]), _pairs([("r1", MAX_SAFE)], [("c1", MAX_SAFE - 60)]), _pairs([("r1", -MAX_SAFE)], [("c1", 60 - MAX_SAFE)]),
        {"lots": [_coin("r1", 500, None), _coin("c1", 500, False)]}, {"lots": [_coin("r1", 500, True, dateSold=None), _coin("c1", 500, False, dateSold=None)]},
        {"lots": [_coin("r1", 500, True), _coin("c1", 500, False, dateSold=None), _coin("c2", 500, False, dateSold="2025-06-02")]},
        {"lots": [_coin("r1", 500, True, dateSold="6/1/2025"), _coin("c1", 500, False)]},
        {"lots": [_coin("r1", 500, True, symbol=" btc "), _coin("c1", 500, False)]}, {"lots": [_coin("r1", 500, True, symbol=None, cusip=" btc "), _coin("c1", 500, False, symbol=" ", cusip="", description=" Btc ")]},
        {"lots": [_coin("r1", 500, True, symbol="ETH"), _coin("c1", 500, False), _coin("r2", 700, True), _coin("c2", 900, False, symbol="ETH"), _coin("r3", 100, True, dateSold="2025-05-30"), _coin("c3", 100, False, dateSold="2025-05-30")]},
        {"lots": [_coin("r1", 500, True), _coin("c2", 500, False), _coin("c1", 500, False, dateSold="6/1/2025")]},
        {"lots": [_coin("r1", 500, True), _coin("c1", 500, False), _coin("r2", 700, True, symbol="ETH", dateSold="2025-05-01"), _coin("c2", 700, False, symbol="ETH", dateSold="2025-05-01")]},
        _pairs([("r1", 50_000), ("r2", 50_000)], [("c1", 49_995), ("c2", 50_005)]), _pairs([("r1", 50_000), ("r2", 50_000)], [("c2", 49_995), ("c1", 50_005)]),
        {"lots": [_coin("m1", 700, True, dateSold=None, **missing), _coin("m2", 600, True, **missing)]},
        {"lots": [_coin("r9", 100, True, dateSold="2025-06-03"), _coin("c9", 100, False, dateSold="2025-06-03"), _coin("r8", 100, True, dateSold="2025-06-02"), _coin("c8", 100, False, dateSold="2025-06-02")]},
        {"lots": [_coin("m1", 500, True, **missing), _coin("m2", 0, True, **missing), _coin("m3", 1, True, **missing), _coin("m4", 500, True, costBasisCents=1), _coin("m5", 500, True, covered=True, **missing),
                  _coin("m6", 500, True, basisAcquisitionId="a1", **missing), _coin("m7", 500, False, **missing), _coin("m8", 500, True, dateSold=None, **missing), _coin("m9", 500, None, costBasisCents=-1)]},
        {"lots": [_coin("m2", 700, True, **missing), _coin("m1", 700, True, **missing), _coin("m3", 600, True, **missing), _coin("m4", 900, True, symbol="ADA", **missing), _coin("m5", 1, True, dateSold="2025-01-01", **missing), _coin("m6", 1, True, dateSold=None, **missing)]},
    ]


def _pair_up(asset: str, reported: list[dict], imported: list[dict]) -> tuple[list[dict], list[dict]]:
    ranked = []
    for r_index, broker_row in enumerate(reported):
        for c_index, own_row in enumerate(imported):
            pair = concrete_values(duplicate_pair_z3(IntVal(broker_row["proceedsCents"]), IntVal(own_row["proceedsCents"])))
            if pair["duplicate"]:
                ranked.append((pair["distance"], r_index, own_row["id"], c_index))
    claimed: dict[int, int] = {}
    for _, r_index, _, c_index in sorted(ranked):
        if r_index not in claimed and c_index not in claimed.values():
            claimed[r_index] = c_index

    def report(broker_row: dict, own_row: dict) -> dict:
        difference = scalar(duplicate_pair_z3(IntVal(broker_row["proceedsCents"]), IntVal(own_row["proceedsCents"]))["difference"])
        return {
            "assetKey": asset, "dateSold": broker_row["dateSold"], "reportedLotId": broker_row["id"], "csvLotId": own_row["id"],
            "reportedProceedsCents": broker_row["proceedsCents"], "csvProceedsCents": own_row["proceedsCents"], "proceedsDiffCents": difference,
        }

    duplicates = [report(reported[r_index], imported[claimed[r_index]]) for r_index in sorted(claimed)]
    loose_reported = [row for index, row in enumerate(reported) if index not in claimed]
    loose_imported = [row for index, row in enumerate(imported) if index not in claimed.values()]
    return duplicates, [report(a, b) for a, b in zip(loose_reported, loose_imported, strict=False)]


def _asset(lot: dict) -> str:
    return first_text(lot.get("symbol"), lot.get("cusip"), lot.get("description", "Lot"))


def _sold_day(lot: dict) -> int | None:
    raw = lot["dateSold"]
    return day_of("2025-06-01" if raw == "6/1/2025" else raw)


def form_1099_da_reconcile_sync_expected(case: dict) -> dict:
    crypto = [lot for lot in case["lots"] if lot.get("source", "crypto") == "crypto"]
    ordered = sorted(crypto, key=lambda lot: (_asset(lot), lot["dateSold"] or "", lot["proceedsCents"], lot["id"]))
    reported = [lot for lot in ordered if lot.get("reportedOn1099B") is not False]
    groups = sorted({(_asset(lot), day) for lot in reported if (day := _sold_day(lot)) is not None})
    duplicates, mismatches = [], []
    for key in groups:
        members = [lot for lot in ordered if (_asset(lot), _sold_day(lot)) == key]
        matched, loose = _pair_up(key[0], [lot for lot in members if lot in reported], [lot for lot in members if lot not in reported])
        duplicates += matched
        mismatches += loose
    missing = [
        {"assetKey": _asset(lot), "dateSold": lot["dateSold"] or "", "lotId": lot["id"], "broker": "Broker", "proceedsCents": lot["proceedsCents"]}
        for lot in reported if scalar(missing_basis_predicate_z3(
            BoolVal(True), BoolVal(True), IntVal(lot["proceedsCents"]), IntVal(lot["costBasisCents"]), BoolVal(lot["covered"]), BoolVal("basisAcquisitionId" in lot),
        ))
    ]

    def total(rows: list[dict], key: str) -> int:
        return scalar(sum((IntVal(row[key]) for row in rows), IntVal(0)))

    return {
        "duplicateDisposals": duplicates, "proceedsMismatches": mismatches, "missingBasisLots": missing,
        "totalDuplicateProceedsCents": total(duplicates, "reportedProceedsCents"), "totalMissingBasisProceedsCents": total(missing, "proceedsCents"),
    }
