"""Lot identity vectors, first eligible witnesses and TXF multiset union."""

from itertools import product

from z3 import If, Ints, IntVal, Or, simplify

from common import expect_counterexample, prove


def union(a, b):
    return If(a >= b, a, b)


def proof():
    a, b = Ints("prior batch")
    dropped = If(a < b, a, b)
    prove("TXF union retains maximum multiplicity", [a >= 0, b >= 0, Or(union(a, b) != a + b - dropped, dropped > b, dropped < 0)])
    expect_counterexample("set cancellation loses repeated sales", [a == 1, b > 1, union(a, b) == a + b - dropped, b != dropped])


MASKED = ["last four 9876", "A*B", "xx12345", "xx-12345end", "x1234", "1234", "x x 12345"]
INVALID = ["", "unknown", "<acct_ab>", "<x_ab>", "__", "redacted"]
VALID = ["x12345", "ABC", "12345"]
LOT = dict(source="1099-b", broker="Test", description="Fund", term="short", covered=True, proceedsCents=500, costBasisCents=300, washSaleDisallowedCents=0)


def cases():
    rows = [dict(accounts=MASKED + INVALID + VALID), dict(dates=[None, " INHERITED ", "1/2/2025", "Various", "bad/date"])]
    rows.append(dict(claims=[0, -1, 1, -1]))
    entry = dict(key="A", account="12345")
    primary = dict(entry, owner="primary", broker="Alpine")
    spouse = dict(primary, owner="spouse")
    for pool in (
        [dict(entry, account="99999")],
        [primary],
        [spouse, primary],
        [entry],
        [dict(entry, broker="Alpine")],
        [dict(primary, broker="Birch")],
    ):
        for candidate in (entry, primary, spouse, dict(entry, key="B"), dict(entry, owner="primary"), dict(entry, broker="Birch")):
            for n in (1, 3):
                rows.append(dict(pool=pool, rows=[candidate] * n))
    for prior, size, account in product(range(3), range(1, 4), ("12345", "1234", "")):
        lot = dict(LOT, accountId=account)
        if size == 2:
            lot.update(dateSold="1/2/2025", dateAcquired="2024-01-01", quantity=3, reportedOn1099B=False)
        rows.append(dict(lot=lot, prior=prior, size=size))
        rows.append(dict(lot=lot, prior=prior, size=size, account="67890" if account != "12345" else "1234"))
    rows.append(
        dict(
            lot=dict(
                LOT,
                accountId="12345",
                isQsbs=True,
                qsbsIssuer="  Acme   Corp  ",
                qsbsAcquiredDate="1/2/2019",
                qsbsExclusionPercent=100,
                qsbsPriorEligibleGainCents=100,
                qsbsPriorExcludedCents=50,
                qsbsAggregateBasisCents=200,
                section1045RolloverCostCents=300,
                section1045ReplacementDate="2025-03-04",
                section1045ReplacementIssuer=" Beta  Inc ",
                qofDeferredGainCents=400,
                qofEin=" 12-3456789 ",
                qofInvestmentDate="4/5/2025",
                isMarkToMarket=False,
            ),
            prior=1,
            size=1,
        )
    )
    rows.append(
        dict(
            lot=dict(
                LOT,
                accountId="12345",
                isQsbs=False,
                qsbsIssuer="   ",
                qsbsAcquiredDate="   ",
                isMarkToMarket=True,
            ),
            prior=1,
            size=1,
        )
    )
    return rows


def _election_suffix(lot):
    if lot.get("isQsbs") is True:
        return (
            "|1|9:acme corp|10:2019-01-02|100|100|50|200|300"
            "|10:2025-03-04|8:beta inc|400|10:12-3456789|10:2025-04-05|0"
        )
    if lot.get("isQsbs") is False:
        return "|0|u|u|u|u|u|u|u|u|u|u|u|u|1"
    return "|u" * 14


def expected(c):
    if "claims" in c:
        return dict(states=[[int(i in c["claims"][:n]) for i in range(2)] for n in range(len(c["claims"]))])
    if "dates" in c:
        return dict(normalized="", masked=False, dates=["", "inherited", "2025-01-02", "various", "bad/date"])
    if "accounts" in c:
        return dict(flags=[[a in MASKED, a in VALID] for a in c["accounts"]])
    if "pool" in c:
        free = dict(enumerate(c["pool"]))
        positions = []
        for r in c["rows"]:
            eligible = [i for i, p in free.items() if all(p[k] == r[k] for k in p.keys() & r.keys())]
            pos = min(eligible, default=None)
            positions.append(pos)
            free.pop(pos, None)
        return dict(kept=positions.count(None), positions=positions)
    a, b = c["prior"], c["size"]
    account = c["lot"]["accountId"]
    valid = account in VALID
    match = c.get("account", account) in ("12345", "67890")
    high = simplify(union(IntVal(a), IntVal(b))).as_long()
    token = "5:" + account if valid else "4:1234" if account else "u"
    details = "3|short|1|0|10:2024-01-01|10:2025-01-02" if "quantity" in c["lot"] else "u|short|1|1|u|u"
    elections = _election_suffix(c["lot"])
    key = f"6:1099-b|4:test|4:Fund|u|u|{token}|u|{details}|500|300|0|u|u|u|u|primary|0:{elections}"
    matched = a + b - high if match else 0
    return dict(key=key, dropped=a + b - high if valid else 0, high=high if valid else a, matched=matched, ambiguous=b - matched if a else 0)
