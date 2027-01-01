"""Certified Bun-sync cases for the crypto wallet basis model."""

from __future__ import annotations


def _sale(name: str = "d1", **fields) -> dict:
    return {"id": name, "symbol": "BTC", "accountId": "w1", "quantity": 3, "proceedsCents": 1_000, "costBasisCents": 0, "covered": False, "dateSold": "2025-06-01", **fields}


def _buy(name: str, day: str = "2024-01-01", quantity: float | None = 3, cost: int | None = 700, **fields) -> dict:
    return {"id": name, "symbol": "BTC", "accountId": "w1", "quantity": quantity, "dateAcquired": day, **({} if cost is None else {"costBasisCents": cost}), **fields}


def _selection_cases() -> list[dict]:
    three = [_buy("b", "2024-03-01", 2, 1_000), _buy("a", "2024-01-01", 2, 300), _buy("c", "2024-02-01", 2, 700)]
    tied = [_buy("b", "2024-02-01", 2, 400), _buy("a", "2024-02-01", 1, 200), _buy("c", "2024-01-01", 4, 800)]
    unknown = [_buy("u", "2023-01-01", 1, None), _buy("v", "2023-02-01", 1, None), _buy("k", "2024-01-01", 1, 0), _buy("m", "2024-02-01", 1, 9)]
    mixed = [_buy("p", "2024-01-01", 5, 1_000), _buy("q", "2024-02-01", 2, 500), _buy("r", "2024-03-01", 1, 249)]
    methods = [{}, {"method": "fifo"}, {"method": "hifo"}]
    rows = [{"lots": [_sale(quantity=units)], "acquisitions": pool, "options": options} for units in (3, 5) for pool in (three, tied, unknown, mixed, unknown[::-1]) for options in methods]
    picks = [
        {"specificIds": {"d1": ["c", "a"]}}, {"specificIds": {"d1": []}}, {"specificIds": {"d1": ["zz", "b"]}}, {"specificIds": {"d1": ["b", "b"]}}, {"specificIds": {"other": ["b"]}},
        {"specificIds": {"d1": ["c"]}, "method": "hifo"},
    ]
    rows += [{"lots": [_sale()], "acquisitions": three, "options": options} for options in picks]
    return [
        *rows, {"lots": [_sale("d1#lot-2")], "acquisitions": three, "options": {"specificIds": {"d1": ["b"]}}}, {"lots": [_sale("d1#lot-2#lot-3")], "acquisitions": three, "options": {"specificIds": {"d1": ["b"], "d1#lot-2#lot-3": ["c"]}}},
        {"lots": [_sale("toString")], "acquisitions": three, "options": {"specificIds": {}}},
    ]


def _inventory_cases() -> list[dict]:
    days = ("2025-05-31", "2025-06-01", "2025-06-02", "2024-05-31", "2024-06-01", "2024-06-02", "VARIOUS")
    names = [
        {"accountId": "w2"}, {"accountId": " W1 "}, {"accountId": None}, {"broker": " BROKER "}, {"broker": "Other"}, {"symbol": "ETH"}, {"symbol": " btc "}, {"symbol": None, "cusip": "btc"},
        {"symbol": " ", "cusip": " ", "description": " btc "}, {"quantity": None},
    ]
    return [
        {"lots": [_sale()]}, {"lots": [_sale()], "acquisitions": []}, {"lots": [], "acquisitions": [_buy("a")]}, *[{"lots": [_sale()], "acquisitions": [_buy("a", day)]} for day in days],
        *[{"lots": [_sale(term="long")], "acquisitions": [_buy("a", day)]} for day in days], *[{"lots": [_sale()], "acquisitions": [_buy("a", **{"day": "2024-01-01", **name})]} for name in names],
        {"lots": [_sale(accountId=None)], "acquisitions": [_buy("a", accountId=None)]}, {"lots": [_sale(symbol=None, cusip=" ", description="btc")], "acquisitions": [_buy("a")]},
        {"lots": [_sale()], "acquisitions": [_buy("a", quantity=2), _buy("a", quantity=9), _buy("b", symbol="ETH"), _buy("c", quantity=1, cost=5)]},
        *[{"lots": [_sale(quantity=units)], "acquisitions": [_buy("a", quantity=2, cost=101)]} for units in (1, 2, 2.000001, 2.000002, 2.5, 0.000001)],
        *[{"lots": [_sale(quantity=units)], "acquisitions": [_buy("a", quantity=1, cost=101), _buy("b", quantity=1, cost=103), _buy("c", quantity=1, cost=cost)]}
          for units in (3.000001, 3.000002, 3.000003) for cost in (107, None)],
        {"lots": [_sale(quantity=2.000002)], "acquisitions": [_buy("a", quantity=1, cost=1), _buy("b", quantity=1, cost=1)]}, {"lots": [_sale(quantity=2.000001)], "acquisitions": [_buy("a", quantity=1, cost=1), _buy("b", quantity=1, cost=1)]},
    ]


def _split_cases() -> list[dict]:
    extras = {"adjustmentCents": -101, "washSaleDisallowedCents": 7, "esppOrdinaryIncomeCents": 11, "washBasisAdjustmentCents": 13, "basisReductionCents": 5}
    held = [_buy("a", quantity=1, cost=100), _buy("b", "2025-03-01", 1, 200), _buy("c", "2025-04-01", 5, 50)]
    withheld = {"box4FedWithheldCents": 55, "state": "NY", "box16StateWithholdingCents": 9}
    return [
        *[{"lots": [_sale(**extras, proceedsCents=cents)], "acquisitions": held} for cents in (1, 2, 1_001, 100_000)], {"lots": [_sale(adjustmentCents=-1)], "acquisitions": held}, {"lots": [_sale(adjustmentCents=101, **withheld)], "acquisitions": held},
        {"lots": [_sale(**withheld)], "acquisitions": held[:1]}, {"lots": [_sale(**withheld)]}, {"lots": [_sale(**extras, quantity=2)], "acquisitions": held[:2]}, {"lots": [_sale(**extras)], "acquisitions": [_buy("a", quantity=1, cost=None)]},
        {"lots": [_sale(**extras)], "acquisitions": [_buy("a", quantity=1, cost=None), _buy("b", quantity=1)]}, {"lots": [_sale(), _sale("d1#lot-2", costBasisCents=4), _sale("d1#lot-4", covered=True)], "acquisitions": held},
        {"lots": [_sale(quantity=7), _sale("d2", quantity=1)], "acquisitions": held}, {"lots": [_sale(quantity=2, proceedsCents=1), _sale("d2", quantity=2, proceedsCents=3)], "acquisitions": held},
    ]


def _queue_cases() -> list[dict]:
    pool = [_buy("a", "2024-01-01", 4, 401), _buy("b", "2024-02-01", 4, 803)]
    known = {"costBasisCents": 50, "dateAcquired": "2024-02-01"}
    rows = [
        [_sale("d2"), _sale("d1")], [_sale("d1", dateSold="2025-07-01"), _sale("d2")], [_sale("d1"), _sale("d1", proceedsCents=5)], [_sale("k", **known), _sale("d1", quantity=8)],
        [_sale("k", **known, basisAcquisitionId="a"), _sale("d1", quantity=8)], [_sale("k", basisAcquisitionId="b", dateAcquired="2024-01-01"), _sale("d1", quantity=8)], [_sale("k", **{**known, "quantity": 6}), _sale("d1", quantity=8)],
        [_sale("k", **{**known, "quantity": None}), _sale("d1", quantity=8)], [_sale("k", **{**known, "dateAcquired": None}), _sale("d1", quantity=8)], [_sale("k", **{**known, "dateAcquired": "2024-03-01"}), _sale("d1", quantity=8)],
        [_sale("k", **known, source="1099-b"), _sale("d1", quantity=8)], [_sale("k", **known, symbol="ETH"), _sale("d1", quantity=8)], [_sale("k", **known, accountId="w2"), _sale("d1", quantity=8)],
        [_sale("k1", **known), _sale("k2", **known, basisAcquisitionId="b"), _sale("d1", quantity=8)], [_sale("k1", **known, dateSold=None), _sale("k2", **{**known, "quantity": 2}), _sale("d1", quantity=8)],
        [_sale("k1", **known), _sale("k2", **{**known, "quantity": 2}, dateSold=None), _sale("d1", quantity=8)],
        *[[_sale(**change)] for change in ({"covered": True}, {"reportedOn1099B": False}, {"reportedOn1099B": True}, {"proceedsCents": 0}, {"proceedsCents": 1}, {"costBasisCents": 1}, {"source": "1099-b"},
                                          {"dateSold": None}, {"quantity": None}, {"basisAcquisitionId": "a"}, {"basisAcquisitionId": "a", "dateAcquired": "2024-01-01"})],
    ]
    shared = [_buy("a", quantity=1, cost=100), _buy("a", "2024-02-01", 2, 500), _buy("a", "2024-03-01", 1, 90)]
    twins = [_buy("b", "2024-02-01", 2, 101), _buy("a", "2024-02-01", 2, 301), _buy("c", "2024-03-01", 2, 501)]
    return [
        *[{"lots": lots, "acquisitions": pool} for lots in rows], *[{"lots": [_sale("k", **{**known, "quantity": units}), _sale("d1", quantity=6)], "acquisitions": twins} for units in (1, 2, 2.000001, 3, 4, 5)],
        {"lots": [_sale("k", **{**known, "quantity": 2}, basisAcquisitionId="a"), _sale("j", **{**known, "quantity": 3}), _sale("d1", quantity=6)], "acquisitions": twins},
        {"lots": [_sale("d1", quantity=2), _sale("d2", quantity=1), _sale("d3", quantity=1)], "acquisitions": [_buy("a", quantity=4, cost=403)], "options": {"method": "hifo"}},
        {"lots": [_sale("d1", quantity=1), _sale("d2", quantity=2)], "acquisitions": [_buy("a", quantity=2, cost=None), _buy("b", "2024-02-01", 1, 10)]},
        *[{"lots": [_sale(quantity=2), _sale(quantity=units, proceedsCents=700)], "acquisitions": shared, "options": options}
          for units in (1, 2, 3) for options in ({}, {"method": "hifo"}, {"specificIds": {"d1": ["a"]}}, {"specificIds": {"d1": ["a#2"]}})],
        *[{"lots": [_sale("k", **{**known, "quantity": 2}, basisAcquisitionId=name), _sale(quantity=2)], "acquisitions": shared, "options": {"method": "hifo"}} for name in ("a", "a#2", "a#3")],
        *[{"lots": [_sale("k", **{**known, "quantity": 1, "dateAcquired": day}, basisAcquisitionId=name), _sale(quantity=2)], "acquisitions": pool, "options": {"method": "hifo"}}
          for pool in (shared[1:], [*shared, _buy("a", "2024-02-01", 1, 700)], [_buy("a#2", "2024-02-01", 1, 60), *shared[1:]], [_buy("b", "2024-02-01", 1, 60), *shared[1:]])
          for name in ("a", "a#2", "a#3", "a#2#3") for day in ("2024-01-01", "2024-02-01", "2024-03-01")],
        {"lots": [_sale("kz", **{**known, "quantity": 1, "dateAcquired": "2024-01-01", "dateSold": "2025-02-01"}, basisAcquisitionId="dup#1"), _sale("ka", **{**known, "quantity": 1, "dateAcquired": "2024-01-01", "dateSold": "2025-10-01"}, basisAcquisitionId="dup"), _sale("d1", quantity=1)], "acquisitions": [_buy("dup", "2024-01-01", 1, 100), _buy("dup", "2024-01-01", 1, 500)]},
        {"lots": [_sale("kz", **{**known, "quantity": 1, "dateAcquired": "2024-01-01", "dateSold": None}, basisAcquisitionId="dup#1"), _sale("ka", **{**known, "quantity": 1, "dateAcquired": "2024-01-01", "dateSold": "2025-10-01"}, basisAcquisitionId="dup"), _sale("d1", quantity=1)], "acquisitions": [_buy("dup", "2024-01-01", 1, 100), _buy("dup", "2024-01-01", 1, 500)]},
    ]


def _masked_cases() -> list[dict]:
    def broker(row: dict, name: str = "Coinbase") -> dict:
        return {**row, "broker": name}

    def sale(name: str, account: str, **fields) -> dict:
        return broker(_sale(name, accountId=account, **fields))

    def buy(name: str, account: str, **fields) -> dict:
        return broker(_buy(name, accountId=account, **fields))

    rows = [
        {"lots": [sale("d1", "7781", quantity=1)], "acquisitions": [buy("a", "ACCT-7781", quantity=1, cost=700)]},
        {"lots": [sale("d1", "****7781", quantity=1)], "acquisitions": [buy("a", "ACCT-7781", quantity=1, cost=700)]},
        {"lots": [sale("d1", "ACCT-7781", quantity=1)], "acquisitions": [buy("a", "7781", quantity=1, cost=700)]},
        {"lots": [sale("d1", "7781", quantity=2)], "acquisitions": [buy("a", "7781", quantity=1, cost=100), buy("b", "ACCT-7781", quantity=1, cost=300)]},
        {"lots": [sale("d1", "7781", quantity=1)], "acquisitions": [buy("a", "AAA-7781", quantity=1, cost=700), buy("b", "BBB-7781", quantity=1, cost=800)]},
        {"lots": [sale("d1", "7781", quantity=1)], "acquisitions": [broker(_buy("a", quantity=1, cost=700, accountId="ACCT-7781"), "Kraken")]},
        {"lots": [broker(_sale("d1", accountId="****", quantity=1))], "acquisitions": [buy("a", "ACCT-7781", quantity=1, cost=700)]},
        {"lots": [sale("d1", "1x12", quantity=1)], "acquisitions": [buy("a", "****1x12", quantity=1, cost=700)]},
        {
            "lots": [
                sale("k", "7781", quantity=1, costBasisCents=800, covered=True, dateAcquired="2024-01-01", dateSold="2025-02-01", basisAcquisitionId="a"),
                sale("d1", "7781", quantity=1, dateSold="2025-03-01"),
            ],
            "acquisitions": [buy("a", "ACCT-7781", quantity=1, cost=700)],
        },
    ]
    return [{**row, "maskedWallets": True} for row in rows]


def wallet_basis_sync_cases() -> list[dict]:
    return [*_selection_cases(), *_inventory_cases(), *_split_cases(), *_queue_cases(), *_masked_cases()]
