from datetime import date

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
        if link["replacementSource"] == "acquisition":
            target["basisAdjustmentCents"] = amount
        else:
            target["washBasisAdjustmentCents"] = target.get("washBasisAdjustmentCents", 0) + delta
            pending.add(link["replacementId"])
            revise(target, delta, allocations, pending)
