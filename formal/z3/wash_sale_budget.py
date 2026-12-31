"""Fail-closed wash-sale chain budget: Z3 admission proofs, replay cases, and closed-form expected rows."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, Not, Or

from common import _max0

MAX_PIECES = 25_000
MAX_LINKS = 25_000


def budget_step_model(
    pieces, links, truncated, takes, split, hops, max_pieces, max_links, *,
    check_first: bool = True, sticky: bool = True,
):
    """One replacement take: each taken piece adds a link; a split adds a piece plus one piece and link per hop."""
    added_pieces = If(split, 1 + hops, 0)
    added_links = takes + If(split, hops, 0)
    exceeded = Or(And(split, pieces + added_pieces > max_pieces), links + added_links > max_links)
    refused = Or(And(truncated, BoolVal(sticky)), exceeded)
    applied = Not(refused) if check_first else BoolVal(True)
    return {
        "pieces": If(applied, pieces + added_pieces, pieces),
        "links": If(applied, links + added_links, links),
        "truncated": Or(And(truncated, BoolVal(sticky)), exceeded),
        "exceeded": exceeded,
    }


def prove_wash_sale_budget(prove, expect_counterexample) -> None:
    pieces, links, takes, hops, max_pieces, max_links = Ints("wbPieces wbLinks wbTakes wbHops wbMaxPieces wbMaxLinks")
    start = Ints("wbStartPieces")[0]
    truncated, split = Bool("wbTruncated"), Bool("wbSplit")
    ceiling = start + _max0(max_pieces - start)
    domain = [start >= 0, pieces >= start, links >= 0, takes >= 1, hops >= 0, max_pieces >= 0, max_links >= 0,
              pieces <= ceiling, links <= max_links]
    args = (pieces, links, truncated, takes, split, hops, max_pieces, max_links)
    after = budget_step_model(*args)
    bounded = And(after["pieces"] <= ceiling, after["links"] <= max_links)
    unchanged = And(after["pieces"] == pieces, after["links"] == links)
    prove("wash-sale budget step stays inside both ceilings", [*domain, Not(bounded)])
    prove(
        "wash-sale budget refusal truncates without spending, and truncation is permanent",
        [*domain, Not(And(
            Implies(after["truncated"], unchanged),
            Implies(truncated, after["truncated"]),
            Implies(And(Not(truncated), Not(after["exceeded"])), Not(after["truncated"])),
        ))],
    )
    early_exit = Or(takes > max_links - links, And(split, Or(1 + hops > max_pieces - pieces, hops > (max_links - links) - takes)))
    prove("wash-sale budget early exits agree with the total cost", [*domain, early_exit != after["exceeded"]])

    late = budget_step_model(*args, check_first=False)
    expect_counterexample(
        "wash-sale budget spend-before-check mutant overshoots a ceiling",
        [*domain, Not(And(late["pieces"] <= ceiling, late["links"] <= max_links))],
    )
    resumed = budget_step_model(*args, sticky=False)
    expect_counterexample("wash-sale budget resuming mutant clears truncation", [*domain, truncated, Not(resumed["truncated"])])


def _hops(piece: dict, cut: int) -> int:
    offset = 0
    for child in piece.get("matches", []):
        end = offset + child["units"]
        if offset < cut < end:
            return 1 + _hops(child, cut - offset)
        offset = end
    return 0


def _take_expected(case: dict) -> dict:
    free = [piece for piece in case["pieces"] if not piece.get("used")]
    ends = [sum(p["units"] for p in free[: i + 1]) for i in range(len(free))]
    wanted = case["wanted"]
    whole = [p["units"] for p, end in zip(free, ends) if end <= wanted]
    cut = wanted - sum(whole)
    split = cut > 0 and len(whole) < len(free)
    hops = _hops(free[len(whole)], cut) if split else 0
    taken = [*whole, *([cut] if split else [])]
    left = [p["units"] for p in free[len(whole):]]
    if split:
        left[0] -= cut
    pieces = 1 + hops if split else 0
    cost = len(taken) + hops
    if (split and case["startPieces"] + pieces > case["maxPieces"]) or case["startLinks"] + cost > case["maxLinks"]:
        taken, left, pieces, hops, cost = None, [p["units"] for p in free], 0, 0, 0
    return {
        "taken": taken,
        "left": left,
        "unused": sum(left),
        "createdPieces": pieces,
        "createdLinks": hops,
        "pieces": case["startPieces"] + pieces,
        "links": case["startLinks"] + cost,
        "truncated": taken is None,
    }


def _chain_expected(case: dict) -> dict:
    """Single-share sales share one X purchase, so every X match but the last splits it; Y matches a whole purchase."""
    count = case["losses"]
    spare = case["maxPieces"] - (count + 1) - 2
    fits = [n for n in range(count + 2) if n <= case["maxLinks"] and (min(n, count - 1) <= max(spare, 0))]
    order = [*(f"x{i}" for i in range(count)), "y"]
    washed = order[: max(fits)]
    truncated = True if len(washed) < len(order) else None
    cents = len(washed) * case["lossCents"]
    return {
        "washed": washed,
        "disallowedCents": cents,
        "deferredCents": cents,
        "truncated": truncated,
        "summarized": True,
        "summaryTruncated": truncated,
        "filteredTruncated": truncated,
    }


def wash_sale_budget_expected(case: dict) -> dict:
    if case["kind"] == "budget_defaults":
        return {"pieces": case["startPieces"], "links": 0, "maxPieces": MAX_PIECES, "maxLinks": MAX_LINKS, "truncated": False}
    return _take_expected(case) if case["kind"] == "budget_take" else _chain_expected(case)


def wash_sale_budget_cases() -> list[dict]:
    leaf = {"units": 6}
    middle = {"units": 8, "matches": [{"units": 2}, leaf]}
    deep = {"units": 12, "matches": [{"units": 3}, middle, {"units": 1}]}
    shapes = [
        ([{"units": 4}], (1, 4)),
        ([{"units": 5, "used": True}, {"units": 2}, {"units": 9, "used": True}, {"units": 3}, {"units": 4}], (2, 4, 5, 6, 9, 10)),
        ([deep], (2, 3, 4, 5, 7, 11, 12)),
        ([{"units": 2}, deep], (7, 14)),
    ]
    rows = [{"kind": "budget_defaults", "startPieces": 7}]
    for pieces, amounts in shapes:
        for wanted in amounts:
            for room_pieces, room_links in ((9, 9), (-1, 9), (0, 9), (1, 9), (2, 9), (3, 9), (9, 0), (9, 1), (9, 2), (9, 3), (9, 4)):
                rows.append({
                    "kind": "budget_take", "pieces": pieces, "wanted": wanted, "startPieces": 5, "startLinks": 4,
                    "maxPieces": 5 + room_pieces, "maxLinks": 4 + room_links,
                })
    for max_pieces, max_links in ((9, 5), (8, 5), (7, 5), (6, 5), (50, 4), (50, 3), (50, 1), (50, 0), (50, 50)):
        rows.append({"kind": "budget_chain", "losses": 4, "lossCents": 700, "maxPieces": max_pieces, "maxLinks": max_links})
    return rows
