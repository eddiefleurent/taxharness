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
