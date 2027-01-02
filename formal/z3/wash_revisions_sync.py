from datetime import date, timedelta

from z3 import IntVal

from capital_assets_sync_common import scalar
from wash_sale_chains import pro_rata_z3


def daynum(row, key):
    return (date.fromisoformat(row[key]) - date(2025, 4, 1)).days if key in row else None


def share(amount, part, whole):
    return scalar(pro_rata_z3(IntVal(amount), part, whole))


def revise(piece, extra, allocations, pending):
    if id(piece) not in allocations:
        return
    plan = allocations[id(piece)]
    plan["loss"] += extra
    used = previous = 0
    for link, target in plan["links"]:
        used += link["matchedMicroShares"]
        total = share(plan["loss"], used, plan["units"])
        amount = total - previous
        previous = total
        delta = amount - link["disallowedLossCents"]
        piece["washSaleDisallowedCents"] += delta
        link["disallowedLossCents"] = amount
        if link["permanentDisallowance"]:
            continue
        link["basisAdjustmentCents"] = amount
        held = daynum(piece, "dateSold") - daynum(piece, "dateAcquired")
        tacked = date.fromisoformat(link["replacementAcquiredDate"]) - timedelta(days=held)
        link["tackedAcquiredDate"] = tacked.isoformat()
        if link["replacementSource"] == "acquisition":
            target["tackedAcquiredDate"] = tacked.isoformat()
            target["basisAdjustmentCents"] = amount
        else:
            target["washBasisAdjustmentCents"] = target.get("washBasisAdjustmentCents", 0) + delta
            target["dateAcquired"] = tacked.isoformat()
            if piece["term"] == "long" or daynum(target, "dateSold") - daynum(target, "dateAcquired") > 365:
                target["term"] = "long"
            pending.add(link["replacementId"])
            revise(target, delta, allocations, pending)


def reaches(matches, start, end):
    seen = {start}
    while end not in seen:
        following = {m.get("replacementLotId", m.get("replacementId")) for m in matches
                     if m["lossLotId"] in seen and m["replacementSource"] == "lot" and not m["permanentDisallowance"]}
        if following <= seen:
            return False
        seen.update(following)
    return True


def closes_cycle(piece, candidate, allocations):
    chain = [candidate]
    for current in chain:
        if current is piece:
            return True
        chain.extend(target for _, target in allocations.get(id(current), {}).get("links", []))
    return False


def split_sale(row, key, take, allocations, pieces, result, deferred, washed_by):
    size = round(row["quantity"] * 1000000)
    changed = dict(row, quantity=take / 1000000)
    row["quantity"] = (size - take) / 1000000
    pieces[key].append(changed)
    if id(row) in washed_by:
        washed_by[id(changed)] = washed_by[id(row)]
    for name in ("proceedsCents", "costBasisCents", "esppOrdinaryIncomeCents", "basisReductionCents",
                 "washBasisAdjustmentCents", "washSaleDisallowedCents"):
        if name in row:
            changed[name] = share(row[name], take, size)
            row[name] -= changed[name]
    if id(row) not in allocations:
        return changed
    plan = allocations[id(row)]
    loss = share(plan["loss"], take, size)
    plan["loss"] -= loss
    plan["units"] -= take
    selected = []
    allocations[id(changed)] = dict(units=take, loss=loss, links=selected)
    while take and plan["links"]:
        link, target = plan["links"][0]
        count = link["matchedMicroShares"]
        if take >= count:
            selected.append(plan["links"].pop(0))
            take -= count
            continue
        part = dict(link, matchedMicroShares=take)
        link["matchedMicroShares"] -= take
        for name in ("disallowedLossCents", "basisAdjustmentCents"):
            part[name] = share(link[name], take, count)
            link[name] -= part[name]
        result.append(part)
        if target is not None and "microShares" in target:
            target["microShares"] -= take
            target["basisAdjustmentCents"] -= part["basisAdjustmentCents"]
            target = dict(target, microShares=take, basisAdjustmentCents=part["basisAdjustmentCents"])
            deferred.append(target)
        elif target is not None:
            target = split_sale(target, link["replacementId"], take, allocations, pieces, result, deferred, washed_by)
        selected.append((part, target))
        break
    for piece in (row, changed):
        piece["washSaleDisallowedCents"] = sum(m["disallowedLossCents"] for m, _ in allocations[id(piece)]["links"])
    return changed


def revision_cases(add, lot):
    cycle = [lot("a", "A", -1, 0), lot("b", "B", -3, 1), lot("c", "C", -2, 2)]
    add(cycle)
    add(cycle, [lot("open", "D", 3, None)])
    add([lot("a", "A", -1, 0, None), lot("b", "B", -3, 1, None)], chain=False)
    add([lot("a", "A", -1, 0), lot("b", "B", -3, 1, accountType="IRA")], chain=False)
    add([lot("a", "A", -1, 0, 4), lot("b", "B", -3, 1)], [lot("first", "C", -4, None), lot("last", "D", 3, None)], chain=False)
    early = lot("early", "A", -5, 0, 10, 100)
    for size in (2, 4, 5, 10):
        late = lot("late", "B", -400, 3, size, 200, term="long")
        add([early, late], [lot("first", "B", 4, None, 4), lot("last", "B", 5, None, 6)], ledger=False)
        add([early, late], [lot("ira", "B", 5, None, 10, accountType="IRA")], ledger=False)
    add([lot(f"loss{i}", q=1) for i in range(110)], [lot(f"buy{i}", "B", 1, None, 120) for i in range(110)], chain=False)
    middle = lot("middle", "B", -4, 1, 10, 100)
    add([early, middle, lot("late", "C", -400, 3, 5, 200, term="long")], [lot("end", "C", 5, None, 10)], ledger=False)
    add([early, lot("one", "B", -400, 3, 4, 200, term="long"), lot("two", "B", -400, 4, 6, 120, term="long")],
        [lot("end", "B", 5, None, 10)], ledger=False)
    add([lot("early", "A", -5, 0, 0.000003), lot("late", "B", -400, 3, 0.000003, term="long")],
        [lot("end", "B", 5, None, 0.000003)], ledger=False)
    add([early, lot("late", "B", -400, 3, 11, 220, term="long")],
        [lot("first", "A", -6, None, 1), lot("end", "B", 5, None, 10)], ledger=False)
    add([lot("a")], [lot("c", "C", 2, None, source="crypto")])
    add([lot("a")], [lot("c", "C", 2, None, source="crypto"), lot("d", "D", 3, None)])
    add([lot("a")], [lot("u", "B", None, None, source="crypto"), lot("c", "C", 2, None)])
    add([lot("a", source="crypto")], [lot("c", "C", 2, None)])
