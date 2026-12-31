"""Adjusted gross income lines that depend on each other, solved as one system of equations instead of by repeated passes."""

from __future__ import annotations

from itertools import pairwise, product

from z3 import And, BoolVal, If, Implies, Int, Ints, IntVal, Not, Or, Solver, sat, unsat

from common import CheckError, _max0, concrete_values, expect_counterexample, prove

__all__ = ["cases", "expected", "proof"]
# Lines: primary and spouse IRA deduction, their total, primary and spouse nondeductible IRA
# contribution, other above-the-line adjustments, and the net operating loss on Schedule 1 line 8a.
PRIMARY, SPOUSE, TOTAL, PRIMARY_AFTER_TAX, SPOUSE_AFTER_TAX, SPECIAL, LOSS = range(7)
IRA_LINES = (PRIMARY, SPOUSE, TOTAL, PRIMARY_AFTER_TAX, SPOUSE_AFTER_TAX)
SPOUSE_LINES = (SPOUSE, SPOUSE_AFTER_TAX)
PASSES = 24


def clamp(value, low, high):
    return If(value < low, IntVal(low), If(value > high, IntVal(high), value))


def worksheet(line, amounts):
    """One line: a starting amount moved by a share of the other lines, held between its floor and its ceiling."""
    moved = sum((share * amounts[source] for source, share in line["terms"]), IntVal(line["base"] * line["per"]))
    return clamp(moved / line["per"], line["low"], line["high"])


def agreement(case):
    """The return on which every line equals its own worksheet computed from the other lines."""
    amounts = [Int(f"ifp_line{index}") for index in range(7)]
    silent = set() if case["claimsIra"] and case["hasIraResult"] else set(IRA_LINES)
    if not case["hasSpouse"]:
        silent |= set(SPOUSE_LINES)
    solver = Solver()
    for index, line in enumerate(case["lines"]):
        solver.add(amounts[index] == (0 if index in silent else worksheet(line, amounts)))
    if solver.check() != sat:
        raise CheckError(5, f"no agreeing return exists for {case}")
    model = solver.model()
    solved = [model.eval(amount, model_completion=True).as_long() for amount in amounts]
    solver.add(Or(*[amount != value for amount, value in zip(amounts, solved, strict=True)]))
    if solver.check() != unsat:
        raise CheckError(5, f"more than one agreeing return exists for {case}")
    return solved


def published(case, given, amounts):
    """The amounts each worksheet was given, and the IRA worksheet results that the return shows."""
    results = None
    if case["hasIraResult"]:
        def shown(index, known):
            return concrete_values({"cents": worksheet(case["lines"][index], [IntVal(cents) for cents in known])})["cents"]

        # The IRA worksheet derives its total and nondeductible lines from its own two deductions.
        deductions = [shown(PRIMARY, amounts), shown(SPOUSE, amounts) if case["hasSpouse"] else 0]
        results = [*deductions, *[shown(index, [*deductions, *amounts[2:]]) for index in IRA_LINES[2:]]]
        results = [None if index in SPOUSE_LINES and not case["hasSpouse"] else cents for index, cents in enumerate(results)]
    return {"given": given, "ira": results, "basedOn": given if case["hasIraResult"] else None}


def climb(step, ceiling, passes):
    """A line that rises by one step on every pass until it reaches its ceiling."""
    reached = step * passes
    return If(reached < ceiling, reached, ceiling)


def narrowed(tried):
    """The answer lies between each tried deduction and its result. A deduction that already agrees adds no new bound."""
    swings = [pair for pair in tried if pair[0] != pair[1]] or [(0, 10**9)]
    return max(min(pair) for pair in swings), min(max(pair) for pair in swings)


def search(case):
    """Every deduction a coupled worksheet is given: its own first result, then midpoints of the narrowed range, then its other end."""
    owners = [None if law is None else {"law": law, "tried": [], "next": 0} for law in case["laws"]]
    for _ in range(PASSES + 1):
        for owner in filter(None, owners):
            base, cut, per = owner["law"]
            tried = owner["next"]
            result = concrete_values({"cents": _max0((IntVal(base * per) - cut * IntVal(tried)) / per)})["cents"]
            owner["tried"].append((tried, result))
        if all(owner is None or owner["tried"][-1][0] == owner["tried"][-1][1] for owner in owners):
            break
        ranges = [None if owner is None else narrowed(owner["tried"][:-1]) for owner in owners]
        close = [span is None or span[1] - span[0] <= 1 for span in ranges]
        if owners[0] is not None and all(close):
            break
        for owner in filter(None, owners):
            tried, result = owner["tried"][-1]
            low, high = narrowed(owner["tried"])
            if tried == result or len(owner["tried"]) == 1:
                owner["next"] = result
            else:
                owner["next"] = (low + high) // 2 if high - low > 1 else high if result > tried else low
    trails = [None if owner is None else [tried for tried, _ in owner["tried"]] for owner in owners]
    last = [0 if owner is None else owner["tried"][-1][1] for owner in owners]
    if any(owner is not None and owner["tried"][-1][0] != owner["tried"][-1][1] for owner in owners):
        trails = [None if trail is None else [*trail, shown] for trail, shown in zip(trails, last, strict=True)]
    return {"trails": trails, "ira": last}


def basis_carried(entered, after_tax, has_distribution):
    """Same-year nondeductible contributions are basis, but a missing Form 8606 is not invented when a distribution needs its balances."""
    if entered is None:
        exists = And(after_tax > 0, Not(has_distribution))
        return {"exists": exists, "basisCents": If(exists, after_tax, IntVal(0))}
    return {"exists": BoolVal(True), "basisCents": If(after_tax > entered, after_tax, entered)}


def missing_form(owner_files, has_form, after_tax, distributions):
    """A same-year basis warning needs an owner on the return, no Form 8606, new basis and a distribution or conversion of theirs."""
    return And(owner_files, Not(has_form), after_tax > 0, Or(BoolVal(False), *distributions))


def prove_agreement():
    start, first, second, low, high = Ints("ifp_start ifp_first ifp_second ifp_low ifp_high")
    for share, per in ((1, 10), (7, 20), (99, 100), (1, 1)):
        def supported(x, share=share, per=per):
            return (start * per - share * x) / per

        prove(f"at most one deduction agrees with the income it changes, share {share}/{per}", [
            first == supported(first), second == supported(second), first != second,
        ])
        prove(f"the agreeing deduction lies between any tried deduction and its result, share {share}/{per}", [
            first == supported(first), Not(Or(And(second <= first, first <= supported(second)), And(supported(second) <= first, first <= second))),
        ])
        middle = (low + high) / 2
        bracket = [low >= 0, high - low >= 2, supported(low) >= low, supported(high) <= high]
        rises = supported(middle) > middle
        new_low, new_high = If(rises, middle, low), If(rises, high, middle)
        prove(f"halving keeps the agreeing deduction inside a shrinking bracket, share {share}/{per}", [*bracket, Not(And(
            supported(new_low) >= new_low, supported(new_high) <= new_high,
            low <= new_low, new_high <= high, 2 * (new_high - new_low) <= high - low + 1, new_low < new_high,
            Implies(And(first == supported(first), low <= first, first <= high), And(new_low <= first, first <= new_high)),
        ))])
    widths = Ints(" ".join(f"ifp_width{index}" for index in range(PASSES + 1)))
    halved = [2 * after <= before + 1 for before, after in pairwise(widths)]
    prove("24 passes narrow any IRA deduction up to $10,000 to one cent", [*halved, widths[0] <= 1_000_000, Not(widths[-1] <= 1)])
    expect_counterexample("8 passes can leave the bracket wider than one cent", [
        *halved, *[after >= 1 for after in widths], widths[0] <= 1_000_000, widths[8] > 1,
    ])
    expect_counterexample("substituting the last result without a bracket returns to where it began", [
        first >= 0, first <= start, first != start - first, start - (start - first) == first,
    ])


def prove_basis():
    entered, after_tax = Ints("ifp_entered ifp_after_tax")
    kept = basis_carried(entered, after_tax, BoolVal(True))
    prove("Form 8606 basis never falls and never double counts the same contribution", [entered >= 0, Not(And(
        kept["exists"], kept["basisCents"] >= entered, kept["basisCents"] >= after_tax, Or(kept["basisCents"] == entered, kept["basisCents"] == after_tax),
    ))])
    prove("no Form 8606 is invented for a distribution without year-end balances", [basis_carried(None, after_tax, BoolVal(True))["exists"]])
    expect_counterexample("adding the contribution to entered basis counts it twice", [
        entered > 0, after_tax > 0, entered + after_tax != kept["basisCents"],
    ])


def proof():
    prove_agreement()
    prove_basis()


def expected(case):
    kind = case["kind"]
    if kind == "agreement":
        solved = agreement(case)
        return published(case, solved, solved)
    if kind == "constant":
        # One evaluation, one more when an IRA line is not zero, and both again when a later line is not zero.
        ira, later = case["amounts"][:5], case["amounts"][5:]
        reused = 1 + (1 if any(ira) else 0)
        return {**published(case, case["amounts"], case["amounts"]), "evaluations": reused * (2 if any(later) else 1)}
    if kind == "climb":
        # The first pass uses zero and 24 passes follow. IRA results then get one more evaluation.
        line, step, ceiling = case["line"], IntVal(case["step"]), IntVal(case["ceiling"])
        last, more, beyond = (concrete_values({"cents": climb(step, ceiling, PASSES + extra)})["cents"] for extra in (0, 1, 2))
        def at(cents):
            return [cents if index == line else 0 for index in range(7)]

        if line not in IRA_LINES:
            return {"given": at(last), "ira": [0] * 5, "basedOn": at(last)}
        # Only the two owners' own lines decide whether the extra evaluation agrees, because their sum follows them.
        replaced = line == TOTAL or more == beyond
        return {"given": at(more), "ira": at(beyond if replaced else more)[:5], "basedOn": at(more if replaced else last)}
    if kind == "swing":
        # Without a charitable distribution no bracket is kept, so equal swings end where the pass limit falls.
        first = case["cents"] if (PASSES + 1) % 2 else 0
        line = case["line"]
        return {
            "given": [first if index == line else 0 for index in range(7)], "ira": [first if index == line else 0 for index in IRA_LINES],
            "basedOn": [case["cents"] - first if index == line else 0 for index in range(7)],
        }
    if kind == "search":
        return search(case)
    if kind == "basis":
        entered = None if case["entered"] is None else IntVal(case["entered"])
        return concrete_values(basis_carried(entered, IntVal(case["afterTax"]), BoolVal(case["hasDistribution"])))
    owners = {}
    for owner in ("primary", "spouse"):
        forms = [BoolVal(form["owner"] == owner and (form["ira"] or form["conversion"])) for form in case["forms"]]
        owners[owner] = missing_form(
            BoolVal(case["claimed"] and (owner == "primary" or case["joint"])), BoolVal(case["has8606"][owner]),
            IntVal(case["afterTax"][owner] or 0), forms,
        )
    return concrete_values(owners)


def flat(cents=0):
    return {"base": cents, "terms": [], "per": 1, "low": -10**9, "high": 10**9}


def share_of(base, terms, per=100, low=0, high=10**9):
    return {"base": base, "terms": terms, "per": per, "low": low, "high": high}


def _agreement_cases():
    rows = []

    def add(lines, *, coupled=((False, 0), (False, 0)), claims=True, result=True, spouse=True):
        full = [lines.get(index, flat()) for index in range(7)]
        rows.append({"kind": "agreement", "lines": full, "claimsIra": claims, "hasIraResult": result, "hasSpouse": spouse, "coupled": [list(pair) for pair in coupled]})

    both = ((True, 50_000), (True, 40_000))
    add({})
    for index in range(7):
        add({index: flat(1)})
        add({index: flat(70_051)})
    # A return with every line set, each feeding later lines.
    linked = {
        PRIMARY: share_of(500_000, [(SPECIAL, -20), (LOSS, 10)], high=700_000), SPOUSE: share_of(400_000, [(PRIMARY, 15), (SPECIAL, -10)]),
        TOTAL: share_of(0, [(PRIMARY, 100), (SPOUSE, 100)]), PRIMARY_AFTER_TAX: share_of(700_000, [(PRIMARY, -100)]),
        SPOUSE_AFTER_TAX: share_of(600_000, [(SPOUSE, -100)]), SPECIAL: share_of(90_000, [(TOTAL, 5), (PRIMARY_AFTER_TAX, 3)]),
        LOSS: share_of(-250_000, [(TOTAL, 12), (SPOUSE_AFTER_TAX, 2)], low=-900_000, high=0),
    }
    for claims, result, spouse in product((True, False), repeat=3):
        add(linked, claims=claims, result=result, spouse=spouse)
        add(linked, claims=claims, result=result, spouse=spouse, coupled=both)
    return rows


def _constant_cases():
    amounts = [[0] * 7, *[[1 if index == line else 0 for index in range(7)] for line in range(7)]]
    amounts += [[500, 0, 500, 200, 0, 0, 0], [500, 300, 800, 200, 100, 0, 0], [500, 300, 800, 200, 100, 50, 0], [500, 300, 800, 200, 100, 50, -900]]
    return [
        {"kind": "constant", "amounts": row, "lines": [flat(cents) for cents in row], "claimsIra": True, "hasIraResult": True, "hasSpouse": spouse}
        for row in amounts for spouse in (True, False) if spouse or not (row[SPOUSE] or row[SPOUSE_AFTER_TAX])
    ]


def _climb_cases():
    return [
        {"kind": "climb", "line": line, "step": step, "ceiling": step * passes, "hasSpouse": spouse}
        for line, step, passes, spouse in product(range(7), (100, 7), (1, 2, 23, 24, 25, 26, 27, 40), (True, False))
        if spouse or line not in SPOUSE_LINES
    ]


def _search_cases():
    rows = [{"kind": "swing", "line": line, "cents": cents, "age70": age70} for line, cents, age70 in product((PRIMARY, SPOUSE), (1, 700_000), (True, False))]
    laws = [[base, cut, 100] for base, cut in product((1, 2, 3, 4, 7, 5_000, 5_001, 400_003, 700_000, 1_000_000), (0, 50, 90, 97, 100))]
    rows += [{"kind": "search", "laws": pair} for law in laws for pair in ([law, None], [None, law])]
    rows += [{"kind": "search", "laws": [first, second]} for first, second in product(laws[::7], laws[::6])]
    return rows


def _basis_cases():
    return [
        {"kind": "basis", "entered": entered, "afterTax": after_tax, "hasDistribution": taken}
        for entered, after_tax, taken in product((None, 0, 1, 50_000), (0, 1, 2, 49_999, 50_001), (False, True))
    ]


def _warning_cases():
    rows = []

    def add(forms, primary=1, spouse=1, *, joint=True, first=False, second=False, claimed=True):
        rows.append({"kind": "warning", "forms": forms, "afterTax": {"primary": primary, "spouse": spouse}, "joint": joint, "claimed": claimed, "has8606": {"primary": first, "spouse": second}})

    kinds = [{"owner": owner, "ira": ira, "conversion": conversion} for owner in ("primary", "spouse") for ira, conversion in ((True, False), (False, True), (True, True), (False, False))]
    add([])
    for form in kinds:
        add([form])
        add([form, kinds[3]])
    every = [kinds[0], kinds[4]]
    add(every, claimed=False)
    for primary, spouse, joint, first, second in product((0, 1, 70_000), (None, 0, 1), (True, False), (True, False), (True, False)):
        add(every, primary, spouse, joint=joint, first=first, second=second)
    return rows


def cases():
    return _agreement_cases() + _constant_cases() + _climb_cases() + _search_cases() + _basis_cases() + _warning_cases()
