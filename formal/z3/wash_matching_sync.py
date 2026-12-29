"""Reference FIFO matching by linear enumeration, without mutable search indexes."""
from datetime import date, timedelta

from z3 import BoolVal, IntVal, Ints, Or

from capital_assets_sync_common import economic_loss, scalar
from common import expect_counterexample, prove
from wash_revisions_sync import daynum, reaches, revise, share
from wash_sale_chains import wash_match_eligibility_model, pro_rata_z3
from wash_sale_ledger_shared_ids import prove_shared_purchase_ids, shared_id_rows, with_own_ids


def proof():
    prove_shared_purchase_ids()
    n, a, b = Ints("match_loss first_capacity second_capacity")
    first = pro_rata_z3(n, a, 6)
    both = pro_rata_z3(n, a + b, 6)
    prove("ordered allocations are nonnegative and cannot exceed loss", [n >= 0, a >= 0, b >= 0, a + b <= 6, Or(first < 0, both < first, both > n)])
    expect_counterexample("independent rounding exceeds total loss", [n >= 0, a >= 0, b >= 0, a + b == 6, first + pro_rata_z3(n, b, 6) > n])


def day(n):
    return (date(2025, 4, 1) + timedelta(days=n)).isoformat()


def lot(name, account="A", start=-80, end=0, q=3, loss=101, **extra):
    row = dict(id=name, broker="P", accountId=account, description="X", symbol="X", quantity=q, dateAcquired=day(start) if start is not None else None)
    if end is not None:
        row.update(dateSold=day(end), source="1099-b", term="short", covered=True, costBasisCents=401, proceedsCents=401 - loss, washSaleDisallowedCents=0)
    row.update(extra)
    return {k: v for k, v in row.items() if v is not None}


def cases():
    a = lot("a")
    b = lot("b", "B", 1, 80, 3, -500)
    buy = lot("c", "C", 2, None)
    rows = []

    def add(lots, buys=(), ledger=True, chain=True):
        for raw in [True, False] if ledger and chain else [ledger]:
            rows.append(dict(lots=lots, buys=list(buys), ledger=raw))

    add([])
    add([lot("a", "A", -1, 0), lot("b", "B", -3, 1), lot("c", "C", -2, 2)])
    add([lot("early", "A", -5, 0), lot("late", "B", -400, 3, term="long")], [lot("open", "B", 5, None)])
    add([a])
    add([], [buy])
    for q in (1, 3, 5):
        for ira in (True, False):
            extra = {"quantity": q, "accountType": "IRA" if ira else "taxable"}
            add([a, {**b, **extra}])
            add([a], [{**buy, **extra}])
    for start in (-31, -30, 0, 30, 31):
        add([a], [lot("c", "C", start, None)])
    for edit in (
        {"source": "crypto"},
        {"isMarkToMarket": True},
        {"washSaleDisallowedCents": 1},
        {"adjustmentCode": "W"},
        {"proceedsCents": 401},
        {"accountType": "IRA"},
        {"term": "long"},
        {"adjustmentCode": "B"},
        {"esppOrdinaryIncomeCents": 9, "basisReductionCents": 3, "washBasisAdjustmentCents": 4},
    ):
        add([{**a, **edit}, b])
    add([a, {**b, "quantity": 5, "esppOrdinaryIncomeCents": 9, "basisReductionCents": 3, "washBasisAdjustmentCents": 4}])
    add([a, b], [buy])
    add([a, lot("b", "B", 1, 80, 1, -500)], [buy])
    add([a, lot("b", "A", 1, 80, 1, -500)], [buy])
    add([a, lot("b", "B", -1, 0, 3, -500)], [buy])
    add([a, lot("b", "B", 1, 80, 1, -500, isQsbs=True)], [buy], ledger=False)
    add([a, lot("b", "B", None, 80, 1, -500)], [buy], ledger=False)
    add([a, lot("b", "B", 1, 80, 1, -500)], [lot("u", "C", None, None)], ledger=False)
    for q in (1, 2, 3, 4, 6):
        reserve = lot("r", "B", -100, 0, q, 5, washSaleDisallowedCents=5)
        add([a, reserve, lot("x", "B", -30, -1, 1, -2), lot("z", "B", 30, 80, 2, -500)], [lot("y", "B", 1, None, 1), lot("c", "C", 30, None)], ledger=False)
    add([a, lot("r", "B", -100, 0, 2, 5, washSaleDisallowedCents=5)], [lot("x", "B", 31, None), buy], ledger=False)
    add([a, lot("r", "B", -100, 0, 2, 5, washSaleDisallowedCents=5)], [buy], ledger=False)
    for q in (None, 1, 3, 5):
        for k in (None, 1, 3, 5):
            add([lot("a", q=q)], [lot("c", "B", 1, None, k)], chain=False)
    for edit in (
        {"dateSold": None},
        {"dateAcquired": None},
        {"accountId": None},
        {"broker": "Q"},
        {"quantity": None},
        {"source": "crypto"},
        {"isMarkToMarket": True},
    ):
        add([{k: v for k, v in {**a, **edit}.items() if v is not None}, b], [buy], chain=False)
    add([a], [lot("c", "B", None, None)], chain=False)
    for lots, buys, only in shared_id_rows(lot):
        add(lots, buys, **only)
    for account, start, broker in ((None, 2, "P"), ("A", 2, "Q"), ("A", 2, "P"), ("B", 1, ""), (None, 1, "P")):
        add([a], [lot("c", account, start, None, broker=broker)], chain=False)
    add([lot("a", None), b], chain=False)
    add([lot("a", "A", -5, 0), lot("d", "A", -4, 1), lot("e", "A", -3, 2)], [lot("x", "A", 3, None), lot("y", "C", 4, None, 8)], chain=False)
    for start, end in ((-80, 0), (-90, 0), (-90, 1)):
        add([lot("d", "D", start, end, 1, 57), a], [lot("z", "C", 1, None, 1), lot("x", "B", 1, None, 2), lot("y", "B", 2, None, 2)])
    add([lot("a", "A", -80, 0, 6, 101)], [lot(str(i), "B", i, None, 1) for i in range(1, 7)])
    add([a, lot("z", "B", -10, 0, 3, -200), lot("y", "A", -12, 30, 3, -500)], [lot("w", "A", 1, None), buy], chain=False)
    micro = 0.000001
    for size in (1, 2, 3, 4, 6):
        small = lot("a", q=size * micro, loss=1 if size == 1 else 11)
        add([small], [lot(str(j), "B", j, None, micro) for j in range(1, 5)])
        add([small, lot("b", "B", 1, 80, 4 * micro, -500)])
        add([small, lot("b", "B", 1, 80, micro, -5)], [lot("c", "C", 2, None, 4 * micro)])
        add(
            [a, lot("r", "B", -100, 0, size * micro, 4, washSaleDisallowedCents=4)],
            [lot("b", "B", 1, None, 2 * micro), lot("e", "B", 2, None, 2 * micro), buy],
            ledger=False,
        )
    for offset in (-30, 30, 31):
        add([a, lot("r", "B", -100, 0, 2, 4, washSaleDisallowedCents=4)], [lot("b", "B", offset, None, 3), buy], ledger=False)
    for end in (0, -1):
        add([a, lot("b", "B", -10, end, 2, -10), lot("d", "D", -80, 1, 2, 33)], [buy])
        add([a, lot("r", "B", -100, 0, 2, 4, washSaleDisallowedCents=4), lot("x", "B", -10, end, 1, -10)], [lot("b", "B", 1, None, 3), buy], ledger=False)
    for q in (1, 2, 3):
        add(
            [a, lot("r", "B", -100, 0, q, 4, washSaleDisallowedCents=4), lot("s", "B", -110, 1, 1, 3, washSaleDisallowedCents=3)],
            [lot("b", "B", 1, None, 1), lot("y", "B", 2, None, 2), buy],
            ledger=False,
        )
    add([a, lot("b", "B", 1, 360, 3, -500)])
    add([a, lot("b", "B", 1, 80, 3, -500, term="long")])
    add([a, lot("b", "B", 1, 80, 3, -500, quantity=3.0000001)], ledger=False)
    add([a, lot("b", "B", 1, 80, 3, -500, isMarkToMarket=False)], chain=False)
    add([lot("a", isMarkToMarket=False), b], chain=False)
    add([lot("a", start=None), lot("d", "D", -80, 0, 1, 22)], [buy], chain=False)
    add([lot("d", "D", -80, 0, 1, 22), lot("a", start=None)], [buy], chain=False)
    add([lot("a", start=None)], [lot("b", "B", 1, None)], chain=False)
    add([lot("a", start=None)], [lot("b", "A", 1, None), buy], chain=False)
    add([lot("a", start=None)], [lot("b", "A", 1, None), lot("c", "A", 2, None), lot("d", "B", 3, None)], chain=False)
    add([lot("a", start=None)], [lot("b", "A", 1, None), lot("c", "B", 2, None), lot("d", "A", 3, None)], chain=False)
    add([lot("a", start=None)], [lot("b", "A", 1, None), lot("c", "B", 2, None), lot("d", "B", 3, None)], chain=False)
    add([lot("a", start=None, broker="")], [lot("b", "A", 1, None, broker=""), buy], chain=False)
    add([lot("a", start=None)], [lot("b", None, 1, None), buy], chain=False)
    add([lot("a", start=None)], [lot("b", "B", 1, None, broker=""), lot("c", "A", 1, None)], chain=False)
    add([lot("a", start=None)], [lot("b", "B", -31, None), buy], chain=False)
    add([lot("a", start=None), lot("b", "B", -1, 0, 1, -50)], [buy], chain=False)
    add([lot("a", start=None), lot("d", "D", None, 1, 1, 25)], [lot("x", "B", 1, None), buy], chain=False)
    add(
        [lot("a", "A", None, 0, 1), lot("d", "A", None, 1, 1)],
        [lot("b", "A", 1, None), lot("c", "C", 2, None, 1), lot("e", "A", 3, None), lot("f", "B", 4, None)],
        chain=False,
    )
    add([lot("a", "A", None, 0, 1), lot("d", "D", None, 1, 1)], [lot("b", "B", 1, None, 1), buy], chain=False)
    add([lot("a", "A", None, 0, 1), lot("d", "D", None, 1, 1)], [lot("b", "B", -31, None, 1), buy], chain=False)
    add([lot("a", q=None), lot("d", "D", -80, 1, 3)], [lot("x", "B", 1, None, None), buy], chain=False)
    add([lot("a", q=1), lot("d", "D", -80, 1, 3)], [lot("x", "B", 1, None, None), buy], chain=False)
    add([lot("a", "A", -80, 0, 1), lot("d", "D", -90, 1, 2)], [lot("x", "B", 1, None, 3)], ledger=False)
    add([a, b, lot("untouched", "C", 60, 90, 2, -300)], ledger=False)
    for qty in (micro, 1, 2, 3):
        reserve = lot("r", "B", -100, 0, qty, 3, washSaleDisallowedCents=3)
        for first in (micro, 1):
            for start in (1, 30):
                add([a, reserve, lot("x", "B", start, 80, first, -20)], [lot("y", "B", start - 1, None, 3)], ledger=False)
            add([a, reserve], [lot("x", "B", 1, None, first), lot("y", "B", 2, None, 3)], ledger=False)
            add([a, reserve, lot("s", "B", -120, 1, 1, 3, washSaleDisallowedCents=3)], [lot("x", "B", 1, None, first), lot("y", "B", 2, None, 3)], ledger=False)
    for end in (-1, 0):
        add(
            [
                a,
                lot("r", "B", -100, 0, 2, 5, washSaleDisallowedCents=5),
                lot("x", "B", -10, end, 1, -20),
                lot("s", "B", -110, 1, 1, 3, washSaleDisallowedCents=3),
            ],
            [lot("y", "B", 2, None, 4)],
            ledger=False,
        )
    for size in (micro, 1, 2):
        add([lot("a", q=1), lot("d", "D", -90, 1, 2)], [lot("b", "B", 1, None, 1 + size), buy])
        add([lot("a", q=1), lot("d", "D", -90, 1, 2), lot("x", "B", -5, 0, 1, -4)], [lot("b", "B", 1, None, 1), buy])
        add([lot("a", q=1), lot("d", "D", -90, 1, 2), lot("x", "B", -5, 0, 1, -4)], [lot("b", "B", 1, None, 3)], chain=False)
    add([lot("a", q=1), lot("d", "D", -90, 1, 2), lot("b", "B", 2, 100, 3, -500)], chain=False)
    add([lot("a", q=1), lot("d", "D", -90, 1, 2), lot("b", "B", 2, 100, 3, -500)], ledger=False)
    add([lot("a", q=micro, loss=1), b], ledger=False)
    add([lot("a", loss=1), lot("b", "B", 1, 60, 1, -500)], ledger=False)
    add([lot("a", start=None, account="A"), lot("d", "A", -80, 0, 1, 22)], [buy], chain=False)
    for pair in ([lot("z", start=None), a], [a, lot("z", start=None)]):
        add(pair, [buy], chain=False)
    add([lot("a", start=None)], [lot("x", "B", 1, None, 1), lot("y", "B", 2, None, 1), lot("z", "B", 3, None, 1)], chain=False)
    add([lot("a", start=None), lot("d", "D", None, 1, 1)], [lot("x", "A", 1, None, 1), lot("y", "B", 2, None, 1), buy], chain=False)
    add([lot("a", start=None), lot("d", "D", None, 1, 1)], [lot("x", "A", 1, None, 1), lot("y", "B", 2, None, 1), lot("z", "C", 3, None, 1)], chain=False)
    for q in (1, 2):
        add([lot("a", start=None, q=q), lot("d", "D", None, 1, 1)], [lot("x", "B", 1, None, 1), lot("y", "C", 2, None, 2)], chain=False)
        add([lot("a", start=None, q=q), lot("d", "D", None, 1, 1)], [lot("x", "B", -31, None, 1), lot("y", "C", 2, None, 2)], chain=False)
    add([lot("a", start=None), lot("x", "B", -10, 0, 1, -3), lot("d", "D", None, 1, 1)], [buy], chain=False)
    add([lot("a", start=None), lot("x", "B", -10, 0, 1, -3), lot("d", "D", None, 1, 1)], [lot("b", "C", 1, None, 4)], chain=False)
    add([lot("a", start=None), lot("x", "B", -10, 0, 1, -3)], [lot("b", "C", 1, None, 4)], chain=False)
    add([lot("a", start=None), lot("d", "D", None, 1, 1)], [lot("b", "B", -31, None), lot("x", "C", 1, None, 4)], chain=False)
    add([lot("a", start=None), lot("d", "D", None, 1, 1)], [lot("b", "B", 1, None, 3), lot("x", "C", 2, None, 4)], chain=False)
    add([a, lot("z", "D", -80, 0, 1, 27)], [buy], chain=False)
    for matched in (True, False):
        sale = lot("a", start=-100, end=0, loss=-50)
        prior = dict(
            acquisitionId="prior",
            lossLotId="prior-sale",
            securityKey="X",
            microShares=3000000,
            tackedAcquiredDate=day(-120),
            replacementAcquiredDate=day(-100 if matched else -101),
        )
        rows.append(
            dict(lots=[sale], buys=[], ledger=False, roll=dict(sourceYear=2024, entries=[dict(kind="wash", amountCents=31, originYear=2024, wash=prior)]))
        )
    for offset in (30, 31):
        add([lot("a", end=2), lot("r", "B", -100, 0, 2, 5, washSaleDisallowedCents=5), lot("x", "B", offset, 80, 3, -30)], ledger=False)
    add([lot("a", start=-2)], [lot("b", "B", -10, None, 1), buy])
    add([lot("a", start=-2), lot("d", "D", -90, 1, 1), lot("x", "B", -10, 0, 1, -4)], [lot("b", "C", 1, None, 5)])
    add([lot("a", start=-1), lot("d", "D", -90, 1, 1)], [lot("b", "C", 1, None, 5)])
    add([lot("a", start=None, account=None)], [buy], chain=False)
    add([lot("a", start=None, broker="")], [buy], chain=False)
    add([lot("a", start=None, account=None), lot("d", "D", None, 0, 1, 5)], [lot("x", "D", 1, None, 2)], chain=False)
    add([lot("a", start=None, broker="")], [lot("x", "A", 1, None, broker=""), lot("y", "B", 2, None, broker="")], chain=False)
    add([lot("a", start=None)], [lot("b", "A", 1, None), lot("c", "B", 2, None), lot("d", "A", 3, None), lot("e", "C", 4, None)], chain=False)
    add([lot("a", account=None)], [lot("b", None, 1, None)], chain=False)
    add([lot("a", account=None, broker="")], [lot("b", None, 1, None, broker="")], chain=False)
    add([lot("a", q=1), lot("d", "D", -90, 1, 2), lot("r", "B", -100, 0, 1, 3, washSaleDisallowedCents=3)], [lot("x", "B", 1, None, 2), buy], ledger=False)
    add([lot("a", q=1), lot("x", "B", -5, -1, 1, -4)], [buy], ledger=False)
    add([lot("a", q=1), lot("d", "A", -70, 1, 1), lot("r", "B", -100, 0, 1, 3, washSaleDisallowedCents=3)], [lot("w", "D", -31, None, 1), lot("x", "B", 1, None, 1), lot("z", "C", 2, None, 2)], ledger=False)
    return rows


def expected(c):
    return with_own_ids(c, matched)


def matched(c):
    if "roll" in c:
        row = c["roll"]["entries"][0]
        sale = c["lots"][0]
        prior = row["wash"]
        matched = prior["replacementAcquiredDate"] == sale["dateAcquired"]
        amount = share(row["amountCents"], 3000000, prior["microShares"]) if matched else 0
        lots = [dict(sale, dateAcquired=prior["tackedAcquiredDate"], washBasisAdjustmentCents=amount)] if matched else [sale]
        return dict(
            raw=not matched,
            summary=None,
            reused=[not matched],
            eligible=["lot:a"],
            cached=True,
            kept=True,
            rolled=amount,
            filteredRoll=amount,
            same=not matched,
            context=not matched,
            lots=lots,
            automatic=lots,
            filtered=[],
            carry=[],
            carried=[],
        )
    ledger = c["ledger"]
    lots = [r for r in c["lots"] if r["source"] != "crypto" and not r.get("isMarkToMarket")]
    all_rows = lots + c["buys"]
    pool = sorted([r for r in all_rows if "dateAcquired" in r], key=lambda r: (r["dateAcquired"], r["id"]))
    capacity = {id(r): round(r.get("quantity", 1) * 1000000) for r in pool}
    sales = sorted([r for r in lots if "dateSold" in r], key=lambda r: (r["dateSold"], r.get("dateAcquired", ""), r["id"]))

    def blocked(r):
        return r.get("washSaleDisallowedCents", 0) > 0 or r.get("adjustmentCode") == "W" or r.get("isQsbs")

    if not ledger:
        for r in sales:
            if not r["washSaleDisallowedCents"]:
                continue
            left = round(r["quantity"] * 1000000)
            for b in pool:
                if b["accountId"] != r["accountId"] or blocked(b):
                    continue
                if abs(daynum(r, "dateSold") - daynum(b, "dateAcquired")) <= 30:
                    take = min(left, capacity[id(b)])
                    capacity[id(b)] -= take
                    left -= take
    result, deferred, extras = [], [], []
    out = {r["id"]: dict(r) for r in c["lots"]}
    sale_pieces = {r["id"]: [out[r["id"]]] for r in sales}
    allocations, incoming = {}, {}
    washed_by, processed, pending = {}, set(), set()

    def wash_sale(sale):
        if blocked(sale) or (not ledger and sale.get("accountType") == "IRA"):
            return
        if not ledger and any("dateAcquired" not in r and r["accountId"] != sale["accountId"] and ("dateSold" not in r or daynum(r, "dateSold") >= daynum(sale, "dateSold") - 30) for r in all_rows):
            return
        pieces = [sale] if ledger else [sale_pieces[sale["id"]][0], *reversed(sale_pieces[sale["id"]][1:])]
        for piece in pieces:
            if not ledger and (id(piece) in allocations or piece["washSaleDisallowedCents"] != 0):
                continue
            loss = economic_loss(piece)
            if loss <= 0:
                continue
            whole = round(piece.get("quantity", 1) * 1000000)
            allocated = used = 0
            for r in pool:
                k = r["id"]
                available = capacity[id(r)]
                same = bool(sale.get("accountId") and r.get("accountId") == sale["accountId"] and r["broker"] == sale["broker"])
                sold = daynum(r, "dateSold")
                start = daynum(r, "dateAcquired")
                end = daynum(sale, "dateSold")
                eligible = wash_match_eligibility_model(IntVal(end), IntVal(start), IntVal(sold or 0), BoolVal(sold is not None), BoolVal(same), BoolVal(False))
                if not available or not scalar(eligible):
                    continue
                if ledger and r not in c["buys"] and k == sale["id"]:
                    continue
                if not ledger and r not in c["buys"] and reaches(result, k, washed_by.get(id(piece))):
                    continue
                if not ledger and blocked(r):
                    break
                exact = "quantity" in r and "quantity" in piece
                limit = whole - sum(n for (dest, src), n in incoming.items() if dest == sale["id"] and reaches(result, k, src)) if ledger and r not in c["buys"] else whole
                if limit <= 0:
                    continue
                take = min(whole - used, available, limit) if exact else available
                capacity[id(r)] -= take
                used += take
                total = share(loss, used, whole) if exact else loss
                amount = total - allocated
                allocated = total
                ira = r.get("accountType") == "IRA"
                acquisition = r in c["buys"]
                match = dict(securityKey="X", lossLotId=sale["id"], replacementSource="acquisition" if acquisition else "lot", lossSoldDate=sale["dateSold"], replacementAcquiredDate=r["dateAcquired"], disallowedLossCents=amount, basisAdjustmentCents=0 if ira else amount, permanentDisallowance=ira)
                if "quantity" in r:
                    match["matchedMicroShares"] = take
                if ledger:
                    if not acquisition and not ira:
                        incoming[k, sale["id"]] = take if exact else float("inf")
                    match.update(replacementLotId=k, quantityEstimated=not exact)
                else:
                    tacked = day(start - end + daynum(piece, "dateAcquired"))
                    match.update(replacementId=k, tackedAcquiredDate="" if ira else tacked)
                    piece["washSaleDisallowedCents"] = total
                    if not ira and acquisition:
                        deferred.append(dict(acquisitionId=k, lossLotId=sale["id"], securityKey="X", microShares=take, basisAdjustmentCents=amount, tackedAcquiredDate=tacked, replacementAcquiredDate=r["dateAcquired"]))
                    elif not ira and not acquisition:
                        changed = out[k]
                        size = round(changed["quantity"] * 1000000)
                        if take < size:
                            changed = dict(out[k], id=f"{k}#wash-{len(sale_pieces[k]) + 1}", quantity=take / 1000000)
                            out[k]["quantity"] = (size - take) / 1000000
                            for name in ("proceedsCents", "costBasisCents", "esppOrdinaryIncomeCents", "basisReductionCents", "washBasisAdjustmentCents", "washSaleDisallowedCents"):
                                if name in changed and (name in r or changed[name]):
                                    changed[name] = share(out[k][name], take, size)
                                    out[k][name] -= changed[name]
                            if id(out[k]) in allocations:
                                allocations[id(changed)] = allocations[id(out[k])]
                            extras.append(changed)
                            sale_pieces[k].append(changed)
                        changed["dateAcquired"] = tacked
                        if amount or "washBasisAdjustmentCents" in changed:
                            changed["washBasisAdjustmentCents"] = changed.get("washBasisAdjustmentCents", 0) + amount
                        changed["term"] = "long" if (r["term"] == "long" or piece["term"] == "long" or daynum(r, "dateSold") - start + end - daynum(piece, "dateAcquired") > 365) else "short"
                        revise(changed, amount, allocations, pending)
                        washed_by[id(changed)] = sale["id"]
                        if amount > 0 and k in processed:
                            pending.add(k)
                    target = None if ira else deferred[-1] if acquisition else changed
                    allocations.setdefault(id(piece), dict(units=whole, loss=loss, links=[]))["links"].append((match, target))
                result.append(match)
                if not exact or used >= whole:
                    break

    for sale in sales:
        processed.add(sale["id"])
        wash_sale(sale)
    while not ledger and pending:
        batch = [s for s in sales if s["id"] in pending]
        pending.clear()
        for sale in batch:
            wash_sale(sale)
    total = sum(m["disallowedLossCents"] for m in result)
    permanent = sum(m["disallowedLossCents"] for m in result if m["permanentDisallowance"])
    if ledger:
        return dict(direct=dict(matches=result, totalEstimatedDisallowedCents=total, permanentDisallowanceCents=permanent), parsed=result)
    ordered = [d for r in c["buys"] for d in reversed(deferred) if d["acquisitionId"] == r["id"] and d["basisAdjustmentCents"]]
    summary = dict(links=result, deferred=ordered, appliedDisallowedCents=total, permanentIraDisallowedCents=permanent, deferredBasisCarryforwardCents=sum(d["basisAdjustmentCents"] for d in deferred)) if result else None
    eligible = [("lot:" if r in lots else "acquisition:") + r["id"] for r in all_rows if not blocked(r) and "dateAcquired" in r]
    final = list(out.values()) + extras
    return dict(
        raw=True,
        reused=[out[r["id"]] == r and not r.get("washBasisAdjustmentCents") for r in c["lots"]],
        summary=summary,
        eligible=eligible,
        cached=True,
        kept=True,
        rolled=None,
        filteredRoll=None,
        same=not result,
        context=True,
        lots=final,
        automatic=final,
        filtered=[m["lossLotId"] for m in result if m["lossLotId"] != "a"],
        carry=[m["lossLotId"] for m in ordered if m["lossLotId"] != "a"],
        carried=[m["acquisitionId"] for m in ordered],
    )
