"""Replay rows for deferred wash-sale basis: ordering, share matching, sale splits, broker holds and leftovers."""

from __future__ import annotations

SHARE = 1_000_000
BOUGHT = "2024-12-20"


def lot(name, quantity=1, sold="2025-02-01", **extra):
    row = {
        "id": name, "symbol": "ACME", "quantity": quantity, "term": "short", "dateAcquired": BOUGHT, "dateSold": sold,
        "proceedsCents": 1_000_003, "costBasisCents": 900_005, **extra,
    }
    return {key: value for key, value in row.items() if value is not None}


def entry(acquisition="buy", shares=1, cents=10_001, loss="loss", bought=BOUGHT, tacked="2024-03-01", security="ACME"):
    row = {
        "acquisitionId": acquisition, "lossLotId": loss, "securityKey": security, "microShares": round(shares * SHARE),
        "basisAdjustmentCents": cents, "tackedAcquiredDate": tacked, "replacementAcquiredDate": bought,
    }
    return {key: value for key, value in row.items() if value is not None}


def rolled(lots, deferred):
    return {"kind": "rollover", "lots": lots, "deferred": deferred}


def splitting_rows():
    withheld = {"box4FedWithheldCents": 700, "state": "NY", "box16StateWithholdingCents": 90}
    full = lot("split", 10, esppOrdinaryIncomeCents=100_001, basisReductionCents=50_003, **withheld)
    pair = [entry("buy-b", 4, 40_003), entry("buy-a", 3, 30_001, tacked="2023-12-01")]
    yield rolled([full], pair)
    yield rolled([lot("exact", 7)], pair)
    yield rolled([lot("loss", 7, proceedsCents=3, costBasisCents=10, basisReductionCents=-5)], pair)
    yield rolled([lot("whole", 3.0000004)], [entry(shares=3, cents=30_000)])
    yield rolled([lot("half", 2)], [entry(shares=1, cents=1)])
    yield rolled([lot("thirds", 3)], [entry(f"buy-{index}", 1, 7) for index in range(3)])
    yield rolled([lot("no-start", 1, term="long")], [entry(tacked="unknown")])
    yield rolled([lot("same-day", 1, "2025-03-01")], [entry(tacked="2024-03-01")])
    yield rolled([lot("next-day", 1, "2025-03-02")], [entry(tacked="2024-03-01")])


def ordering_rows():
    """Dates before 1970, on 1970-01-01 and unreadable dates sit next to each other in the sort."""
    for losses in (("loss-a", "loss-z"), ("loss-z", "loss-a"), ("loss", "loss")):
        yield rolled([lot("one"), lot("two", sold="2025-03-01")], [entry(loss=losses[0], cents=11_000), entry(loss=losses[1], cents=22_000)])
    for buys in (("buy-a", "buy-z"), ("buy-z", "buy-a")):
        for losses in (("loss-a", "loss-z"), ("loss-z", "loss-a")):
            yield rolled([lot("one")], [entry(buys[0], cents=11_000, loss=losses[0]), entry(buys[1], cents=22_000, loss=losses[1])])
    for dates in (
        ("2025-03-01", "2025-02-01"), ("2025-02-01", "2025-03-01"), ("bad-date", "1970-01-02"), ("1970-01-02", "bad-date"), ("bad-date", "1969-12-31"),
        ("1969-12-31", "bad-date"), ("bad-date", "1970-01-01"), ("1970-01-01", "bad-date"), ("2025-02-01", "bad-date"), ("bad-date", "2025-02-01"),
        ("2025-02-01", "2025-01-15", "2025-02-01", "2025-01-15", "2025-02-01"), ("2025-02-01", "bad-date", "1970-01-01", "1969-12-31"),
    ):
        sales = [lot(f"sale-{index}", sold=sold) for index, sold in enumerate(dates)]
        yield rolled(sales, [entry(shares=1, cents=5_003)])
        yield rolled(sales, [entry(f"buy-{index}", 1, 1_000 * (index + 1)) for index in range(len(dates))])
    for rows in (
        (("a", None), ("z", "1970-01-01"), ("z", "2024-12-10"), ("a", "2024-12-20")), (("z", None), ("a", "2024-12-20"), ("a", "1970-01-01")),
        (("b", None), ("a", "2024-12-20"), ("c", "1970-01-01"), ("d", None)), (("a", "1970-01-02"), ("b", None)), (("b", None), ("a", "1970-01-02")),
        (("a", "1969-12-31"), ("b", None)), (("b", None), ("c", "1969-12-31")), (("a", None), ("b", "1969-12-31"), ("c", "1970-01-02")),
        (("same", "2024-12-21"), ("same", "2024-12-20"), ("same", "2024-12-21"), ("same", "2024-12-20"), ("same", "2024-12-21")),
    ):
        yield rolled([], [entry(name, cents=1_000 * (index + 1), bought=bought) for index, (name, bought) in enumerate(rows)])


def matching_rows():
    big = [entry(shares=5, cents=50_003)]
    yield rolled([lot("one", 3), lot("two", 4, "2025-02-02")], big)
    yield rolled([lot("one", 3), lot("two", 1.999999, "2025-02-02")], big)
    yield rolled([lot("one", 2), lot("two", 2, "2025-02-02"), lot("three", 2, "2025-02-03")], [*big, entry("later", 1, 77)])
    for extra in (
        {"dateSold": None}, {"source": "crypto"}, {"accountType": "Roth IRA"}, {"accountType": "Taxable"}, {"quantity": None}, {"symbol": "OTHER"},
        {"symbol": " acme "}, {"dateAcquired": "2024-12-21"}, {"dateAcquired": None}, {"basisAcquisitionId": "buy"}, {"basisAcquisitionId": "other"},
        {"cusip": "ACME", "symbol": "OTHER"}, {"washSaleDisallowedCents": 1}, {"washBasisAdjustmentCents": 1}, {"washBasisAdjustmentCents": 0},
        {"adjustmentCents": 0}, {"adjustmentCode": "B"}, {"adjustmentCode": "W"}, {"adjustmentCode": "T"}, {"id": "old#rollover-2"},
    ):
        sale = {key: value for key, value in {**lot("sale", 2), **extra}.items() if value is not None}
        yield rolled([sale], [entry(shares=3, cents=10_003)])
    yield rolled([lot("held", 1, washSaleDisallowedCents=5), lot("free", 1, "2025-02-02")], [entry(shares=2, cents=20_001), entry("undated", 1, 400, bought=None)])
    yield rolled([], [entry("empty", 0, 0), entry("full", 1, 5)])


def ledger_rows():
    wash = {key: value for key, value in entry().items() if key != "basisAdjustmentCents"}
    entries = [
        {"kind": "wash", "amountCents": 200, "originYear": 2024}, {"kind": "wash", "amountCents": 300, "originYear": 2023, "wash": wash},
        {"kind": "charity", "amountCents": 400, "originYear": 2024}, {"kind": "charity", "amountCents": 500, "originYear": 2024, "wash": wash},
    ]
    yield {"kind": "ledger", "taxYear": 2025}
    for source in (2023, 2024, 2025, 2026):
        yield {"kind": "ledger", "taxYear": 2025, "ledger": {"sourceYear": source, "entries": entries}}


def wash_rollover_sync_cases() -> list[dict]:
    return [*splitting_rows(), *ordering_rows(), *matching_rows(), *ledger_rows()]
