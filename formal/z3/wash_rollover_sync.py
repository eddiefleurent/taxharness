"""IRC 1091(d) and 1223(3): last year's deferred wash-sale basis attached to this year's replacement sales."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not, Or, Sum

from capital_assets_sync_common import SHARE_SCALE, date_parts, day_of, scalar
from common import _max0, _min2, concrete_values, expect_counterexample, prove
from sync_dates import ordinal_day_z3
from wash_rollover_sync_cases import wash_rollover_sync_cases as cases
from wash_sale_rollover import date_key, share_of_cents_z3, tacked_term_model

__all__ = ["cases", "expected", "proof"]
SPLIT_FIELDS = ("proceedsCents", "costBasisCents", "esppOrdinaryIncomeCents", "basisReductionCents")
WITHHOLDING = ("box4FedWithheldCents", "state", "box16StateWithholdingCents", "additionalStates")
EPOCH = scalar(ordinal_day_z3(IntVal(1970), IntVal(1), IntVal(1)))


def signed_share(cents, part, whole):
    return If(cents < 0, -share_of_cents_z3(-cents, part, whole), share_of_cents_z3(cents, part, whole))


def split_amount(cents, parts, whole, *, cumulative=True):
    """Pieces of one amount, rounded on the running total so that they always add back to it."""
    pieces, running = [], IntVal(0)
    for part in parts:
        before, running = running, running + part
        pieces.append(signed_share(cents, running, whole) - signed_share(cents, before, whole) if cumulative else signed_share(cents, part, whole))
    return pieces


def fill_order(wanted, available):
    """Shares taken from each open entry in turn until the sale is covered."""
    taken, left = [], wanted
    for room in available:
        step = _min2(left, room)
        taken.append(step)
        left = left - step
    return taken, left


def precedes(first, second):
    """Lexicographic order of two integer tuples."""
    earlier = BoolVal(False)
    for a, b in reversed(list(zip(first, second, strict=True))):
        earlier = Or(a < b, And(a == b, earlier))
    return earlier


def in_order(rows, key):
    """Sort rows by counting how many others precede each one in the model's order."""
    keys = [tuple(IntVal(part) for part in key(row)) for row in rows]
    ranks = [scalar(Sum([IntVal(0), *[If(precedes(other, mine), 1, 0) for other in keys]])) for mine in keys]
    return [row for _, row in sorted(zip(ranks, rows, strict=True), key=lambda pair: pair[0])]


def proof():
    cents, whole, a, b, c = Ints("wr_cents wr_whole wr_a wr_b wr_c")
    parts = [whole >= 1, a >= 1, b >= 1, c >= 1, a + b + c == whole]
    for size in (3, 7, 1_000_000):
        fixed = [*parts, whole == size, cents >= -10**9, cents <= 10**9]
        pieces = split_amount(cents, [a, b, c], IntVal(size))
        prove(f"a sale of {size} units split in three keeps its whole amount and sign", [*fixed, Not(And(
            Sum(pieces) == cents, Implies(cents >= 0, And(*[piece >= 0 for piece in pieces])), Implies(cents <= 0, And(*[piece <= 0 for piece in pieces])),
        ))])
    separate = split_amount(cents, [a, b, c], IntVal(7), cumulative=False)
    expect_counterexample("each piece of a split sale rounded alone", [*parts, whole == 7, cents >= 0, Sum(separate) != cents])
    wanted, *room = Ints("wr_wanted wr_room_a wr_room_b wr_room_c")
    taken, left = fill_order(wanted, room)
    domain = [wanted >= 0, *[value >= 0 for value in room]]
    prove("a replacement sale never takes more shares than it sold or an entry deferred", [*domain, Not(And(
        Sum(taken) + left == wanted, left == _max0(wanted - Sum(room)), *[And(step >= 0, step <= limit) for step, limit in zip(taken, room, strict=True)],
        Implies(taken[1] > 0, taken[0] == room[0]), Implies(taken[2] > 0, And(taken[0] == room[0], taken[1] == room[1])),
    ))])
    x, y, z = (tuple(Ints(f"wr_{name}_day wr_{name}_buy wr_{name}_loss wr_{name}_row")) for name in "xyz")
    prove("deferred entries have one strict replacement order", [Or(
        precedes(x, x), And(precedes(x, y), precedes(y, x)), And(precedes(x, y), precedes(y, z), Not(precedes(x, z))),
        And(Not(precedes(x, y)), Not(precedes(y, x)), Or(*[p != q for p, q in zip(x, y, strict=True)])),
    )])


def units_of(lot):
    return round(lot["quantity"] * SHARE_SCALE) if lot.get("quantity") else None


def day(raw):
    number = day_of(raw)
    return None if number is None else number - EPOCH


def term_of(tacked, sold, fallback):
    start, end = date_parts(tacked), date_parts(sold)
    if start is None or end is None:
        return fallback
    start_key, end_key = (date_key(*(IntVal(part) for part in parts)) for parts in (start, end))
    return "long" if scalar(tacked_term_model(start_key, end_key, BoolVal(fallback == "long"))) else "short"


def adjusted_by_broker(lot):
    return (
        lot.get("washBasisAdjustmentCents", 0) > 0 or lot.get("washSaleDisallowedCents", 0) > 0 or "adjustmentCents" in lot
        or bool({"B", "W"} & set(lot.get("adjustmentCode", "")))
    )


def matches(lot, entry):
    security = lot.get("cusip") or lot.get("symbol") or lot.get("description", "ACME")
    return (
        day(entry.get("replacementAcquiredDate")) is not None and "#rollover-" not in lot["id"]
        and security.strip().upper() == entry["securityKey"].strip().upper() and day(lot.get("dateAcquired")) == day(entry["replacementAcquiredDate"])
        and lot.get("basisAcquisitionId", entry["acquisitionId"]) == entry["acquisitionId"]
    )


def split_lot(lot, units, takes):
    """One sale becomes one piece per matched entry, plus the shares that carry no deferred loss."""
    covered = sum(take["units"] for take in takes)
    parts = [take["units"] for take in takes] + ([units - covered] if covered < units else [])
    amounts = {
        key: [scalar(piece) for piece in split_amount(IntVal(lot[key]), [IntVal(part) for part in parts], IntVal(units))] for key in SPLIT_FIELDS if key in lot
    }
    pieces = []
    for index, part in enumerate(parts):
        piece = {key: value for key, value in lot.items() if index == 0 or key not in WITHHOLDING}
        piece |= {"id": lot["id"] if index == 0 else f"{lot['id']}#rollover-{index + 1}", **{key: split[index] for key, split in amounts.items()}}
        if len(parts) > 1:
            piece["quantity"] = part / SHARE_SCALE
        if index < len(takes):
            tacked = takes[index]["entry"]["tackedAcquiredDate"]
            piece |= {"dateAcquired": tacked, "washBasisAdjustmentCents": takes[index]["cents"], "term": term_of(tacked, lot["dateSold"], lot["term"])}
        pieces.append(piece)
    return pieces


def rollover_expected(case):
    names = sorted({entry[key] for entry in case["deferred"] for key in ("acquisitionId", "lossLotId")})
    entries = in_order(
        [{"entry": entry, "row": row, "taken": 0, "cents": 0} for row, entry in enumerate(case["deferred"])],
        lambda item: (
            day(item["entry"].get("replacementAcquiredDate")) or 0, names.index(item["entry"]["acquisitionId"]), names.index(item["entry"]["lossLotId"]), item["row"],
        ),
    )
    lots = [{"washSaleDisallowedCents": 0, **lot} for lot in case["lots"]]
    out, extras, applied, held = list(lots), [], [], []
    ira = {"ira", "roth"}
    sales = [
        (index, lot) for index, lot in enumerate(lots)
        if "dateSold" in lot and lot.get("source") != "crypto" and not ira & set(lot.get("accountType", "").lower().split())
    ]
    for index, lot in in_order(sales, lambda sale: (day(sale[1]["dateSold"]) or 0, sale[0])):
        units = units_of(lot)
        found = [item for item in entries if item["taken"] < item["entry"]["microShares"] and matches(lot, item["entry"])]
        if units is None or not found:
            continue
        steps, _ = fill_order(IntVal(units), [IntVal(item["entry"]["microShares"] - item["taken"]) for item in found])
        takes = []
        for item, step in zip(found, map(scalar, steps), strict=True):
            if step == 0:
                continue
            entry, item["taken"] = item["entry"], item["taken"] + step
            total = scalar(share_of_cents_z3(IntVal(entry["basisAdjustmentCents"]), IntVal(item["taken"]), IntVal(entry["microShares"])))
            takes.append({"entry": entry, "units": step, "cents": total - item["cents"]})
            item["cents"] = total
        if adjusted_by_broker(lot):
            held += [
                {"lotId": lot["id"], "entry": {**take["entry"], "microShares": take["units"], "basisAdjustmentCents": take["cents"]}, "reason": "broker_adjusted"}
                for take in takes
            ]
            continue
        out[index], *rest = pieces = split_lot(lot, units, takes)
        extras += rest
        applied += [
            {
                "lotId": lot["id"], "pieceId": piece["id"], "microShares": take["units"], "basisAdjustmentCents": take["cents"], "term": piece["term"],
                **{key: take["entry"][key] for key in ("acquisitionId", "lossLotId", "securityKey", "tackedAcquiredDate")},
            }
            for piece, take in zip(pieces, takes, strict=False)
        ]
    undated = [item["entry"] for item in entries if day(item["entry"].get("replacementAcquiredDate")) is None]
    remaining = [
        {**item["entry"], "microShares": item["entry"]["microShares"] - item["taken"], "basisAdjustmentCents": item["entry"]["basisAdjustmentCents"] - item["cents"]}
        for item in entries if item["taken"] < item["entry"]["microShares"]
    ]

    def basis(rows):
        return Sum([IntVal(0), *[IntVal(row["basisAdjustmentCents"]) for row in rows]])

    return {
        "lots": [*out, *extras], "applied": applied, "remaining": remaining,
        "held": held + [{"lotId": "", "entry": entry, "reason": "missing_replacement_date"} for entry in undated],
        **concrete_values({
            "appliedBasisAdjustmentCents": basis(applied), "remainingDeferredBasisCents": basis(remaining), "heldBasisCents": basis([row["entry"] for row in held]),
        }),
    }


def ledger_expected(case):
    """Only wash-sale rows of a ledger from an earlier tax year roll forward."""
    ledger = case.get("ledger")
    if ledger is None or not scalar(IntVal(ledger["sourceYear"]) < case["taxYear"]):
        return []
    return [
        {**row["wash"], "basisAdjustmentCents": row["amountCents"], "originYear": row["originYear"]}
        for row in ledger["entries"] if row["kind"] == "wash" and "wash" in row
    ]


def expected(case):
    return ledger_expected(case) if case["kind"] == "ledger" else rollover_expected(case)
