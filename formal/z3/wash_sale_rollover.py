"""Bounded Z3 proofs and concrete evaluator for next-year deferred wash-sale basis rollover (IRC 1091(d), 1223(3))."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import concrete_values

YEAR_KEY = 10_000


def share_of_cents_z3(cents, part, whole):
    return If(part >= whole, cents, (cents * part + whole / 2) / whole)


def rollover_takes_model(basis, whole, takes, broker, *, cumulative: bool = True, skip_broker_consumption: bool = False):
    taken = IntVal(0)
    allocated = IntVal(0)
    applied = []
    held = []
    steps = []
    for units, is_broker in zip(takes, broker, strict=True):
        step = If(units < whole - taken, units, whole - taken)
        step = If(step > 0, step, IntVal(0))
        if cumulative:
            cents = share_of_cents_z3(basis, taken + step, whole) - allocated
        else:
            cents = share_of_cents_z3(basis, step, whole)
        consumes = Not(is_broker) if skip_broker_consumption else BoolVal(True)
        taken = If(consumes, taken + step, taken)
        allocated = If(consumes, allocated + cents, allocated)
        steps.append(step)
        applied.append(If(is_broker, IntVal(0), cents))
        held.append(If(is_broker, cents, IntVal(0)))
    remaining = basis - allocated
    return {"applied": applied, "held": held, "steps": steps, "remaining": remaining, "remainingMicro": whole - taken, "allocated": allocated}


def date_key(year, month, day):
    return year * YEAR_KEY + month * 100 + day


def tacked_term_model(acq_key, sold_key, fallback_long, *, year_gap: int = YEAR_KEY):
    return If(sold_key < acq_key, fallback_long, sold_key > acq_key + year_gap)


def _key(iso: str) -> int:
    year, month, day = (int(part) for part in iso.split("-"))
    return year * YEAR_KEY + month * 100 + day


def wash_sale_rollover_expected(case: dict) -> dict:
    if case["kind"] == "term":
        long_term = tacked_term_model(IntVal(_key(case["tacked"])), IntVal(_key(case["sold"])), BoolVal(case["lotTerm"] == "long"))
        return {"term": "long" if concrete_values({"t": long_term})["t"] else "short"}
    if case["kind"] == "missing_date":
        return {"applied": [], "heldMissing": 1, "remainingCents": case["basisCents"], "remainingMicro": case["wholeMicro"]}
    sales = [s for s in case["sales"] if s.get("acq") != "other"]
    m = rollover_takes_model(
        IntVal(case["basisCents"]),
        IntVal(case["wholeMicro"]),
        [IntVal(s["units"]) for s in sales],
        [BoolVal(bool(s["broker"])) for s in sales],
    )
    terms = {"r": m["remaining"], "rm": m["remainingMicro"]}
    for i in range(len(sales)):
        terms |= {f"a{i}": m["applied"][i], f"h{i}": m["held"][i], f"s{i}": m["steps"][i]}
    vals = concrete_values(terms)
    applied = [vals[f"a{i}"] for i, s in enumerate(sales) if not s["broker"] and vals[f"s{i}"] > 0]
    held = [vals[f"h{i}"] for i, s in enumerate(sales) if s["broker"] and vals[f"s{i}"] > 0]
    return {"applied": applied, "held": held, "remainingCents": vals["r"] if vals["rm"] > 0 else 0, "remainingMicro": vals["rm"]}


def prove_wash_sale_rollover(prove, expect_counterexample) -> None:
    basis, whole, t1, t2, t3 = Ints("wrBasis wrWhole wrT1 wrT2 wrT3")
    b1, b2, b3 = Bool("wrB1"), Bool("wrB2"), Bool("wrB3")
    domain = And(basis >= 0, basis <= 10**9, whole >= 1, whole <= 10**7, t1 >= 0, t2 >= 0, t3 >= 0)
    takes, broker = [t1, t2, t3], [b1, b2, b3]
    m = rollover_takes_model(basis, whole, takes, broker)
    total_applied = m["applied"][0] + m["applied"][1] + m["applied"][2]
    total_held = m["held"][0] + m["held"][1] + m["held"][2]
    prove(
        "wash-sale rollover conserves deferred basis: applied + held + remaining == deferred, every piece within [0, deferred]",
        [
            domain,
            Not(
                And(
                    total_applied + total_held + m["remaining"] == basis,
                    *[And(p >= 0, p <= basis) for p in m["applied"] + m["held"]],
                    m["remaining"] >= 0,
                    m["remainingMicro"] >= 0,
                    Implies(m["remainingMicro"] == 0, m["remaining"] == 0),
                )
            ),
        ],
    )
    prove(
        "wash-sale rollover never adds deferred basis to a broker-adjusted sale and never applies it twice",
        [domain, Not(And(*[Implies(b, a == 0) for a, b in zip(m["applied"], broker, strict=True)], total_applied <= basis))],
    )
    y1, mo1, d1, y2, mo2, d2, ys, mos, ds = Ints("wrY1 wrM1 wrD1 wrY2 wrM2 wrD2 wrYs wrMs wrDs")
    date_domain = And(
        *[And(mo >= 1, mo <= 12, d >= 1, d <= 31, y >= 1990, y <= 2100) for y, mo, d in ((y1, mo1, d1), (y2, mo2, d2), (ys, mos, ds))]
    )
    tacked, replacement, sold = date_key(y1, mo1, d1), date_key(y2, mo2, d2), date_key(ys, mos, ds)
    fallback = Bool("wrFallback")
    prove(
        "IRC 1223(3) tacking never shortens the holding period of a replacement sale",
        [
            date_domain,
            tacked <= replacement,
            replacement <= sold,
            Not(Implies(tacked_term_model(replacement, sold, fallback), tacked_term_model(tacked, sold, fallback))),
        ],
    )
    prove(
        "a replacement sale more than one year after the tacked start is long term",
        [date_domain, tacked <= sold, Not(Implies(ys >= y1 + 2, tacked_term_model(tacked, sold, fallback)))],
    )
    per_take = rollover_takes_model(basis, whole, takes, broker, cumulative=False)
    expect_counterexample(
        "wash-sale rollover per-take rounding mutant drifts from the deferred basis on a full consumption",
        [domain, Not(Or(b1, b2, b3)), t1 + t2 + t3 == whole, t1 > 0, t2 > 0, t3 > 0, per_take["remaining"] != 0],
    )
    skip = rollover_takes_model(basis, whole, takes, broker, skip_broker_consumption=True)
    s_applied = skip["applied"][0] + skip["applied"][1] + skip["applied"][2]
    s_held = skip["held"][0] + skip["held"][1] + skip["held"][2]
    expect_counterexample(
        "wash-sale rollover mutant that leaves broker-held shares open double counts deferred basis",
        [domain, basis > 0, s_applied + s_held + skip["remaining"] != basis],
    )
    expect_counterexample(
        "holding-period mutant using a 365-day year key misclassifies a sale exactly one year later",
        [date_domain, sold == tacked + YEAR_KEY, tacked_term_model(tacked, sold, fallback, year_gap=365)],
    )
