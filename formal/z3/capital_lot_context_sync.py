"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/capital-lot-context.ts."""

from __future__ import annotations

import re

from z3 import And, Bool, BoolVal, If, Implies, Int, Ints, IntVal, Not, Or

from capital_assets_sync_common import day_of, micro_units, own_ids, prove_copy_numbers, scalar
from common import _min2, expect_counterexample, prove

EPOCH_DAY = 719_163
RETIREMENT = re.compile(r"\b(ira|roth)\b", re.IGNORECASE)


def single_account_z3(accounts: list, *, reject_missing: bool = True):
    """Every counted row names an account (0 means unnamed) and they are all the same account."""
    named = [account != 0 for account in accounts] if reject_missing else []
    return And(*named, *[account == accounts[0] for account in accounts[1:]])


def scan_single_account_z3(accounts: list):
    """One left-to-right pass remembering the first named account."""
    first, single = IntVal(0), BoolVal(True)
    for account in accounts:
        single = And(single, account != 0, Or(first == 0, first == account))
        first = If(first == 0, account, first)
    return And(single, first != 0)


def unsold_units_z3(sold, bought, *, consume: bool = True):
    """Units of one buy still held after sales draw on it; returns (unsold, sales left to assign)."""
    drawn = _min2(sold, bought)
    return bought - drawn, sold - drawn if consume else sold


def chain_eligible_z3(row: dict, *, order_dates: bool = True):
    """A lot can chain when it is dated in order, owned by a named account, and carries no manual adjustment."""
    ordered = row["acquired"] <= row["sold"] if order_dates else BoolVal(True)
    return And(
        row["units"] > 0, row["named_account"], row["has_acquired"], row["has_sold"], ordered, row["identified"],
        Not(Or(row["crypto"], row["mark_to_market"], row["adjusted"], row["other_code"], row["qsbs"])), row["wash"] == 0,
    )


def prove_capital_lot_context_sync() -> None:
    prove_copy_numbers()
    accounts = list(Ints("clc_a clc_b clc_c"))
    nonneg = [account >= 0 for account in accounts]
    declared = single_account_z3(accounts)
    prove("capital-lot context single-account scan equals the all-rows definition", [*nonneg, Not(scan_single_account_z3(accounts) == declared)])
    pairwise = And(*[And(left == right, left != 0) for left in accounts for right in accounts])
    prove("capital-lot context single account means every pair of rows shares a named account", [*nonneg, Not(declared == pairwise)])
    expect_counterexample("capital-lot context unnamed account treated as single", [*nonneg, single_account_z3(accounts, reject_missing=False), Not(pairwise)])

    sold, first, second = Ints("clc_sold clc_first clc_second")
    dom = [sold >= 0, first > 0, second > 0]
    left, rest = unsold_units_z3(sold, first)
    right, over = unsold_units_z3(rest, second)
    prove("capital-lot context unsold units conserve buys net of sales", [
        *dom, Not(And(left >= 0, right >= 0, left + right + sold == first + second + over, Implies(over > 0, left + right == 0))),
    ])
    left, rest = unsold_units_z3(sold, first, consume=False)
    right, _ = unsold_units_z3(rest, second)
    expect_counterexample("capital-lot context sale drawn twice", [*dom, sold <= first, Not(left + right + sold == first + second)])

    row: dict = {key: Int(f"clc_{key}") for key in ("units", "acquired", "sold", "wash")}
    row |= {key: Bool(f"clc_{key}") for key in ("named_account", "has_acquired", "has_sold", "identified", "crypto", "mark_to_market", "adjusted", "other_code", "qsbs")}
    backwards = [row["has_acquired"], row["has_sold"], row["sold"] < row["acquired"]]
    prove("capital-lot context never chains a sale dated before its purchase", [*backwards, chain_eligible_z3(row)])
    expect_counterexample("capital-lot context chains undated order", [*backwards, chain_eligible_z3(row, order_dates=False)])


def _lot(name: str, **fields) -> dict:
    return {
        "id": name, "source": "1099-b", "broker": "Fid", "accountId": "1", "symbol": "VTI", "quantity": 10,
        "dateAcquired": "2025-01-02", "dateSold": "2025-03-03", "proceedsCents": 100, "costBasisCents": 200, **fields,
    }


def _buy(name: str, **fields) -> dict:
    return {"id": name, "broker": "Fid", "accountId": "1", "symbol": "VTI", "quantity": 10, "dateAcquired": "2025-01-02", **fields}


def _account_cases() -> list[dict]:
    variants = [
        {}, {"accountId": "2"}, {"accountId": None}, {"accountId": ""}, {"accountId": " "}, {"accountId": " 1 "}, {"broker": "Fid "}, {"broker": " "}, {"broker": ""},
        {"broker": "Fid ", "accountId": None}, {"broker": "", "accountId": " 1"},
        {"source": "crypto", "accountId": "9"}, {"isMarkToMarket": True, "accountId": "9"}, {"isMarkToMarket": False, "accountId": "9"},
    ]
    buys = [{}, {"accountId": "2"}, {"accountId": None}, {"accountId": " 1"}, {"broker": "Fid "}, {"source": "crypto", "accountId": "9"}]
    return [
        *[{"lots": [_lot("a", **variant)]} for variant in variants], *[{"lots": [_lot("a"), _lot("b", **variant)]} for variant in variants],
        *[{"lots": [_lot("a", **variant), _lot("b"), _lot("c")]} for variant in variants[1:]],
        *[{"lots": [], "acquisitions": [_buy("x", **variant)]} for variant in buys], *[{"lots": [], "acquisitions": [_buy("x"), _buy("y", **variant)]} for variant in buys],
        *[{"lots": [], "acquisitions": [_buy("x", **variant), _buy("y"), _buy("z")]} for variant in buys[1:]],
        *[{"lots": [_lot("a")], "acquisitions": [_buy("x", **variant)]} for variant in buys],
        {"lots": [_lot("a", accountId=None)], "acquisitions": [_buy("x")]}, {"lots": [_lot("a", source="crypto")], "acquisitions": [_buy("x")]},
        {"lots": [_lot("a", accountId="1"), _lot("b", accountId=" 1"), _lot("c", accountId=" 1")]}, {"lots": []}, {"lots": [], "acquisitions": []},
        {"lots": [_lot("a"), _lot("b", accountId="2", symbol="BND"), _lot("c", symbol="BND", accountId="2")], "acquisitions": [_buy("x", symbol="GLD", accountId="3")]},
    ]


def _identity_cases() -> list[dict]:
    names = [
        {"cusip": "922908769"}, {"cusip": " 922908769 ", "symbol": None}, {"symbol": " vti "}, {"symbol": None}, {"symbol": ""}, {"symbol": " "}, {"cusip": " ", "symbol": None},
        {"cusip": " "}, {"accountType": "Roth IRA"}, {"accountType": "traditional ira"}, {"accountType": "Pirate"}, {"quantity": None}, {"quantity": 2.5}, {"dateAcquired": "VARIOUS"},
    ]
    return [
        *[{"lots": [_lot("a", **name)], "acquisitions": [_buy("x", **name)]} for name in names], *[{"lots": [], "acquisitions": [_buy("x", **name)]} for name in names],
        {"lots": [_lot("a"), _lot("a", quantity=3), _lot("b")]}, {"lots": [_lot("a", dateSold=None), _lot("b", dateSold="VARIOUS")]},
    ]


def _eligibility_cases() -> list[dict]:
    variants = [
        {"dateAcquired": "2025-03-03"}, {"dateAcquired": "2025-03-04"}, {"dateAcquired": "2025-03-02"}, {"washSaleDisallowedCents": 1}, {"adjustmentCents": 0}, {"adjustmentCents": 5, "adjustmentCode": "B"},
        {"adjustmentCode": "B"}, {"adjustmentCode": "W"}, {"isQsbs": True}, {"isQsbs": False}, {"dateSold": None}, {"dateAcquired": None},
    ]
    return [{"lots": [_lot("a", **variant)]} for variant in variants]


def _unsold_cases() -> list[dict]:
    sold = [("a", 4), ("b", 3)]
    return [
        *[{"lots": [_lot("a", quantity=held)], "acquisitions": [_buy("x")]} for held in (1, 9.999999, 10, 10.000001, 12, 0.000001)],
        {"lots": [_lot(name, quantity=held) for name, held in sold], "acquisitions": [_buy("x", quantity=5), _buy("y", quantity=5)]},
        {"lots": [_lot(name, quantity=held) for name, held in sold], "acquisitions": [_buy("x", quantity=7), _buy("y", quantity=5)]},
        {"lots": [_lot("a", quantity=6)], "acquisitions": [_buy("x", quantity=5), _buy("y", quantity=5), _buy("z", quantity=5)]},
        {"lots": [_lot("a", quantity=None), _lot("b", quantity=2)], "acquisitions": [_buy("x", quantity=None), _buy("y", quantity=2.25)]},
        {"lots": [_lot("a", dateAcquired="2025-01-03"), _lot("b", accountId="2"), _lot("c", symbol="BND"), _lot("d", accountId=None)], "acquisitions": [_buy("x"), _buy("y", accountId=None), _buy("z", dateAcquired="VARIOUS")]},
        {"lots": [_lot("a", dateAcquired=None)], "acquisitions": [_buy("x", dateAcquired="VARIOUS"), _buy("y", symbol=None)]}, {"lots": [_lot("a", quantity=3)], "acquisitions": [_buy("x", quantity=3.5, accountId=" 1 ")]},
    ]


def _shared_id_cases() -> list[dict]:
    names = ["aa", "aaa", "aaaa", "aba", "abab", "aabb"]
    listed = [*map(list, names), ["a", "a", "a#1"], ["a", "a", "a#2"], ["a#2", "a", "a", "a"], ["a", "a", "a", "a#3"], ["a", "a", "a#2", "a#3"], ["a#2", "a", "a#2", "a"], ["a#1", "a"]]
    return [
        *[{"lots": [_lot(name, quantity=index + 1) for index, name in enumerate(row)]} for row in listed],
        *[{"lots": [], "acquisitions": [_buy(name, quantity=index + 1) for index, name in enumerate(row)]} for row in listed],
        {"lots": [_lot("a"), _lot("a", accountId="2")], "acquisitions": [_buy("a", quantity=12), _buy("a", accountId="2", quantity=11)]},
    ]


def capital_lot_context_sync_cases() -> list[dict]:
    return [*_shared_id_cases(), *_account_cases(), *_identity_cases(), *_eligibility_cases(), *_unsold_cases()]


def _security(row: dict) -> str:
    return next(value for value in (row.get("cusip"), row.get("symbol"), "Lot") if value is not None).strip().upper()


def _parse(row: dict, *, is_lot: bool) -> dict:
    broker, account = row["broker"], row.get("accountId") or ""
    acquired, sold = day_of(row.get("dateAcquired")), day_of(row.get("dateSold"))
    parsed = {
        "id": row["id"], "acquiredDay": None if acquired is None else acquired - EPOCH_DAY, "units": micro_units(row.get("quantity")),
        "accountKey": f"{broker.strip()}\0{account.strip()}" if broker.strip() and account.strip() else None,
        "ledgerAccountKey": f"{broker}\0{account}" if broker and account else None, "securityKey": _security(row),
        "isIra": RETIREMENT.search(row.get("accountType") or "") is not None, "identified": any((row.get(key) or "").strip() for key in ("cusip", "symbol")),
    }
    return {**parsed, "soldDay": None if sold is None else sold - EPOCH_DAY} if is_lot else parsed


def _same_account(rows: list[dict], key: str) -> bool:
    codes = {name: index + 1 for index, name in enumerate(dict.fromkeys(row[key] for row in rows if row[key] is not None))}
    return scalar(single_account_z3([IntVal(codes.get(row[key], 0)) for row in rows]))


def _unsold(lots: list[dict], buys: list[dict]) -> list[dict]:
    def bucket(row: dict):
        return None if row["accountKey"] is None or row["acquiredDay"] is None else (row["securityKey"], row["accountKey"], row["acquiredDay"])

    sold: dict = {}
    for lot in lots:
        sold[bucket(lot)] = sold.get(bucket(lot), 0) + (lot["units"] or 0)
    out = []
    for buy in buys:
        left = buy["units"]
        if bucket(buy) is not None and left is not None:
            unsold, rest = unsold_units_z3(IntVal(sold.get(bucket(buy), 0)), IntVal(left))
            left, sold[bucket(buy)] = scalar(unsold), scalar(rest)
        if left != 0:
            out.append({"id": buy["id"], "units": left, "quantityUnits": left})
    return out


def _chains(raw: dict, row: dict) -> bool:
    return scalar(chain_eligible_z3(dict(
        units=IntVal(row["units"] or 0), acquired=IntVal(row["acquiredDay"] or 0), sold=IntVal(row["soldDay"] or 0), wash=IntVal(raw.get("washSaleDisallowedCents", 0)),
        named_account=BoolVal(row["accountKey"] is not None), has_acquired=BoolVal(row["acquiredDay"] is not None), has_sold=BoolVal(row["soldDay"] is not None),
        identified=BoolVal(row["identified"]), crypto=BoolVal(raw["source"] == "crypto"), mark_to_market=BoolVal(raw.get("isMarkToMarket") is True),
        adjusted=BoolVal("adjustmentCents" in raw), other_code=BoolVal(raw.get("adjustmentCode") not in (None, "B")), qsbs=BoolVal(raw.get("isQsbs") is True),
    )))


def capital_lot_context_sync_expected(case: dict) -> dict:
    raw_lots, raw_buys = own_ids(case["lots"]), own_ids(case.get("acquisitions", []))
    lots = [_parse(row, is_lot=True) for row in raw_lots]
    buys = [_parse(row, is_lot=False) for row in raw_buys]
    counted = [row for raw, row in zip(raw_lots, lots, strict=True) if raw["source"] != "crypto" and raw.get("isMarkToMarket") is not True]
    counted_buys = [row for raw, row in zip(raw_buys, buys, strict=True) if raw.get("source") != "crypto"]
    everyone = [*counted, *counted_buys]
    groups = {}
    for key in dict.fromkeys(row["securityKey"] for row in everyone):
        held, bought = ([row for row in rows if row["securityKey"] == key] for rows in (counted, counted_buys))
        groups[key] = {
            "securityKey": key, "lots": [row["id"] for row in held], "acquisitions": [row["id"] for row in bought],
            "singleAccount": _same_account([*held, *bought], "accountKey"), "singleLedgerAccount": _same_account([*held, *bought], "ledgerAccountKey"),
        }
    unsold = _unsold(lots, buys)
    by_id = {row["id"]: row for row in buys}
    raw_buy_by_id = {raw["id"]: raw for raw in raw_buys}
    usable = [row["id"] for row in unsold if raw_buy_by_id[row["id"]].get("source") != "crypto" and row["units"] and by_id[row["id"]]["accountKey"] and by_id[row["id"]]["acquiredDay"] is not None and by_id[row["id"]]["identified"]]
    return {
        "lots": [{**row, "index": index} for index, row in enumerate(lots)], "acquisitions": buys, "lotIndexById": {row["id"]: index for index, row in enumerate(raw_lots)},
        "singleAccount": not everyone or _same_account(everyone, "accountKey"), "singleLedgerAccount": not everyone or _same_account(everyone, "ledgerAccountKey"),
        "hasCryptoLots": any(raw["source"] == "crypto" for raw in raw_lots), "groups": groups, "groupsAreCached": True, "unsold": unsold,
        "eligible": list(dict.fromkeys([*[f"lot:{raw['id']}" for raw, row in zip(raw_lots, lots, strict=True) if _chains(raw, row)], *[f"acquisition:{name}" for name in usable]])),
    }

