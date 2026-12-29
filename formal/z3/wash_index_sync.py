"""Finite index queries checked by exhaustive search over the eligible set."""

from datetime import date, timedelta
from fractions import Fraction
from itertools import product

from z3 import IntVal, Ints, Or

from capital_assets_sync_common import scalar
from common import expect_counterexample, prove
from wash_sale_chains import pro_rata_z3


def proof():
    n, k = Ints("wash_piece_cents wash_piece_units")
    share = pro_rata_z3(n, k, 7)
    prove("partial wash piece stays within original magnitude", [n >= 0, k >= 0, k <= 7, Or(share < 0, share > n)])
    expect_counterexample("piece allocated against one fewer unit", [n >= 0, k >= 0, k <= 7, pro_rata_z3(n, k, 6) > n])


def cases():
    rows = [dict(kind="nonfinite"), dict(kind="dates", days=[-700, 0, 500])]
    reserves = [dict(id=str(i), account=a, acquiredDay=i, source="lot") for i, a in enumerate("ABAA")]
    rows.append(dict(kind="reserve", rows=[*reserves, dict(id="b", account="A", acquiredDay=4, blocker=True, ira=False, soldDay=5, reserves=1)]))
    for accounts in ("ABABACA", "AAA", "ABC", "A", ""):
        holdings = [dict(account=a, id=str(i), source="lot", acquiredDay=i // 2) for i, a in enumerate(accounts)]
        if len(accounts) > 3:
            holdings.append(dict(account="B", id="0", source="acquisition", acquiredDay=0))
        for dead in ([], [1, 3, 5] if len(accounts) > 3 else list(range(len(accounts))), [0, len(holdings)]):
            rows.append(dict(kind="index", rows=holdings[::-1], dead=dead, days=list(range(-1, 6))))
    losses = [dict(security=s, account=a, soldDay=d) for s, a, d in product("XY", "ABC", (1, 2, 3, 4, 5, 32, 33, 34, 35, 36))]
    losses.append(dict(security="X", account="B"))
    for accounts in ("A", "AA", "ABC", "ABBA", "ABBAC", "ABCCB"):
        for days in ([3, 2, 5, 4, 1], [3, 2, 1, 5, 4], [1, 2, 3, 4, 5], [4, 1, 2, 3, 5], [2, 2, 2, 2, 2]):
            entries = [dict(security="X", account=a, soldDay=d) for a, d in zip(accounts, days)]
            rows.append(dict(kind="unknown", entries=entries, losses=losses))
    rows.append(dict(kind="unknown", entries=[dict(security="X", account="A")], losses=losses))
    for q in (
        None,
        0,
        -1,
        1,
        9007199254,
        9007199255,
        0.0000001,
        0.0000005,
        0.0000015,
        0.0000016,
        0.0000024,
        0.00000245,
        0.00000049999,
        0.1234565,
        100000.000001,
        9007199254.74099,
        9007199254.741,
        8000000000.25,
    ):
        for key in ({}, {"symbol": " xy "}, {"symbol": "XY", "cusip": "123"}):
            rows.append(dict(kind="units", q=q, description="abc", **key))
    for whole, part, amount in ((4, 1, -6), (3, 2, 7), (2, 1, 1), (7, 3, 0), (4, 4, -4), (1, 2, 5), (0, 0, 5)):
        piece = dict(units=7, proceedsCents=101, costBasisCents=42, esppCents=9, reductionCents=8, basisAddCents=14, washedCents=21)
        rows.append(dict(kind="split", piece=piece, part=part, amount=amount, whole=whole))
    base = dict(id="x", symbol="X", description="X", broker="B", accountId="A", quantity=2, dateAcquired="1970-01-03")
    sale = dict(dateSold="1970-01-04", source="1099-b", term="short", proceedsCents=21, costBasisCents=32, washSaleDisallowedCents=0)
    for buy in (False, True):
        for edit in (
            {},
            {"quantity": None},
            {"accountId": None},
            {"symbol": None},
            {"dateAcquired": None},
            {"dateAcquired": None, "accountId": None},
            {"dateAcquired": None, "symbol": None},
            {"accountType": "IRA"},
            {"symbol": None, "cusip": "X"},
            {"quantity": None, "accountId": None},
            {"symbol": None, "accountId": None},
        ):
            row = {**base, **({} if buy else sale), **edit}
            rows.append(dict(kind="holding", buy=buy, row={k: v for k, v in row.items() if v is not None}))
    for edit in (
        {"source": "crypto"},
        {"isMarkToMarket": True},
        {"isMarkToMarket": False},
        {"isQsbs": True},
        {"term": "long"},
        {"adjustmentCode": "B"},
        {"dateSold": "1970-01-03"},
        {"dateSold": "1970-01-01"},
        {"dateSold": None},
        {"dateAcquired": None, "source": "crypto"},
        {"adjustmentCode": "W"},
        {"adjustmentCents": 0},
        {"washSaleDisallowedCents": 1},
        {"washSaleDisallowedCents": 2, "accountType": "IRA"},
        {"washSaleDisallowedCents": 1, "accountId": None},
        {"washSaleDisallowedCents": 1, "dateSold": None},
        {"basisReductionCents": 2, "esppOrdinaryIncomeCents": 3, "washBasisAdjustmentCents": 4},
    ):
        rows.append(dict(kind="holding", buy=False, row={k: v for k, v in {**base, **sale, **edit}.items() if v is not None}))
    return rows


def holding(c):
    r = c["row"]
    buy = c["buy"]
    source = "acquisition" if buy else "lot"
    account = "B\0A" if "accountId" in r else ""
    identified = "symbol" in r or "cusip" in r
    crypto = r.get("source") == "crypto"
    ira = "accountType" in r
    sold = int(r["dateSold"][-2:]) - 1 if "dateSold" in r else None
    common = dict(security="X", account=account, **({"soldDay": sold} if sold is not None else {}))
    result = dict(holdings=[], undated=[], reserved=False)
    if not identified or crypto:
        return result
    if "dateAcquired" not in r:
        result["undated"] = [common]
        return result
    if r.get("isMarkToMarket"):
        return result
    reported = r.get("washSaleDisallowedCents", 0) > 0 or r.get("adjustmentCode") == "W"
    regular = account and "quantity" in r and (buy or (sold is not None and sold >= 2 and not reported and "adjustmentCents" not in r and not r.get("isQsbs")))
    h = dict(**common, id="x", source=source, ira=ira, acquiredDay=2, unused=2000000, pieces=[])
    if regular:
        h.update(purchaseId="x") if buy else h.update(lot=r)
        h["pieces"] = [
            dict(
                units=2000000,
                proceedsCents=r.get("proceedsCents", 0),
                costBasisCents=r.get("costBasisCents", 0),
                esppCents=r.get("esppOrdinaryIncomeCents", 0),
                reductionCents=r.get("basisReductionCents", 0),
                basisAddCents=r.get("washBasisAdjustmentCents", 0),
                washedCents=0,
                acquiredDay=2,
                tacked=False,
                longHeld=r.get("term") == "long",
                used=False,
            )
        ]
    else:
        h.update(blocker=True, unused=1)
        if reported and account and sold is not None:
            h["reserves"] = 2000000
            result["reserved"] = not ira
    result["holdings"] = [h]
    return result


def expected(c):
    if c["kind"] == "nonfinite":
        return {"units": [None, None, None]}
    if c["kind"] == "dates":
        return dict(dates=[(date(1970, 1, 1) + timedelta(days=n)).isoformat() for n in c["days"]])
    if c["kind"] == "reserve":
        return dict(accounts=[["A", ["0", "2", "3"], [0, 1, 2, 3]], ["B", ["1"], [0, 1]]])
    if c["kind"] == "holding":
        return holding(c)
    if c["kind"] == "units":
        q = Fraction(str(c["q"] or 0))
        units = scalar(pro_rata_z3(IntVal(q.numerator), 1000000, q.denominator))
        return dict(units=units if 0 < units < 2**53 else None, key=c.get("cusip", "XY" if "symbol" in c else "ABC"))
    if c["kind"] == "split":
        piece = c["piece"]

        def share(n, whole):
            return scalar(pro_rata_z3(IntVal(abs(n)), min(c["part"], whole), whole)) * (-1 if n < 0 else 1)

        t = {k: share(n, 7) for k, n in piece.items()}
        return dict(
            piece={k: n - t[k] for k, n in piece.items()},
            taken=t,
            share=share(c["amount"], c["whole"]) if c["whole"] else c["amount"],
            gain=t["proceedsCents"] + t["reductionCents"] - t["costBasisCents"] - t["esppCents"] - t["basisAddCents"],
        )
    if c["kind"] == "unknown":
        return dict(
            eligible=[
                any(
                    e["security"] == loss["security"]
                    and e["account"] != loss["account"]
                    and ("soldDay" not in loss or "soldDay" not in e or e["soldDay"] >= loss["soldDay"] - 30)
                    for e in c["entries"]
                )
                for loss in c["losses"]
            ]
        )

    def key(r):
        return [r["acquiredDay"], r["id"], r["source"]]

    rows = sorted(c["rows"], key=key)
    n = len(rows)

    def first(i, different, live):
        return min((j for j in range(i, n) if (not different or rows[j]["account"] != rows[i]["account"]) and (not live or j not in c["dead"])), default=n)

    return dict(
        start=[sum(r["acquiredDay"] < d for r in rows) for d in c["days"]],
        order=list(map(key, rows)),
        comparisons=[a["acquiredDay"] - b["acquiredDay"] or int(key(a) > key(b)) - int(key(a) < key(b)) for a in c["rows"] for b in c["rows"]],
        live=list(range(n + 1)),
        diff=[first(i, True, False) for i in range(n)],
        next=[first(i, True, True) for i in range(n)],
        survivors=[first(i, False, True) for i in range(n)],
    )
