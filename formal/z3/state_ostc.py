"""One ordinary resident claimant and one nonresident source: NC/SC, PA/NY, WI/NY.

The proof starts at the worksheet-cap seam, not at the gross-income or
state-tax computation. Real return facts and independent cap arithmetic
feed the same allocation AST during replay. No reverse-credit/border
exceptions or other state credits are represented.
"""

import json
import subprocess
from pathlib import Path

from z3 import And, Ints, IntVal, Not, Or

from state_anchor_definitions import STATE_OSTC_ANCHORS
from anchors import AnchorDrift, check_snippets
from common import (
    ROOT, ROUNDING_MODES, CheckError, _max0, _min2, _round_nonneg, concrete_values,
    expect_counterexample, prove, read,
)


def _allocation(res, nr, res_cap, other_cap, paid, mutant=None):
    # With one pair both ledgers are initially the full respective tax.
    credit = _max0(_min2(_min2(res if mutant == 'resident' else res_cap, paid if mutant == 'other' else other_cap), _min2(res, paid)))
    return dict(credit=credit, residentNet=res - credit, nonresidentNet=nr,
                combined=res + nr - credit)


def prove_state_ostc():
    try:
        check_snippets(STATE_OSTC_ANCHORS, {path: read(path) for path in STATE_OSTC_ANCHORS})
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc
    res, nr, resident_cap, other_cap, paid = Ints("ostc_res ostc_nr ostc_res_cap ostc_other_cap ostc_paid")
    def law(model, source_tax=nr):
        credit = model["credit"]
        return And(credit >= 0, credit <= res, credit <= paid, credit <= resident_cap, credit <= other_cap,
                   model["combined"] >= res, model["combined"] >= source_tax,
                   model["residentNet"] + model["nonresidentNet"] + credit == res + source_tax,
                   Or(credit == res, credit == paid, credit == resident_cap, credit == other_cap))
    inputs = (res, nr, resident_cap, other_cap, paid)
    nonnegative = [x >= 0 for x in inputs]
    domain = [*nonnegative, paid <= nr]
    prove("two-state OSTC cap and conservation", [*domain, Not(law(_allocation(*inputs)))])
    prove("two-state OSTC conservation on evidenced-paid basis",
          [*nonnegative, Not(law(_allocation(res, paid, resident_cap, other_cap, paid), paid))])
    expect_counterexample("OSTC omits resident worksheet cap",
                          [*domain, res == 200, nr == 150, resident_cap == 50, other_cap == 150, paid == nr,
                           Not(law(_allocation(*inputs, mutant="resident")))])
    # Positive liability and a genuine overlap-side cap; validator can reach
    # this condition through WI's proration of explicit supported tax paid.
    expect_counterexample("OSTC omits prorated other-state cap",
                          [*domain, paid == nr, other_cap > 0, other_cap < paid,
                           resident_cap > other_cap, res > other_cap, Not(law(_allocation(*inputs, mutant="other")))])


def _share(amount, double, income, mode, scaled=False):
    if amount <= 0 or double <= 0 or income <= 0:
        return IntVal(0)
    if double >= income:
        return IntVal(amount)
    if scaled:
        numerator, denominator = _round_nonneg(IntVal(double) * 10000, income, "cents"), 10000
    else:
        numerator, denominator = IntVal(double), income
    return _min2(IntVal(amount), _round_nonneg(IntVal(amount) * numerator, denominator, mode))


def _expected(row, mutant=None):
    res, nr, income, taxable, source = (row[k] for k in ("res", "nr", "income", "taxable", "source"))
    double, mode, state, paid = (row[k] for k in ("double", "mode", "resident", "paid"))
    if not 0 <= paid <= nr:
        raise CheckError(3, "OSTC replay outside paid <= modeled nonresident liability domain")
    if state == "PA":
        resident_cap = _round_nonneg(IntVal(min(double, taxable)) * 307, 10000, mode)
    else:
        resident_cap = _share(res, double, income, mode, scaled=True)
    other_cap = (_share(paid, double, source, mode, scaled=True) if state == "WI" else IntVal(paid))
    if not row["explicit"]:
        other_cap = _share(nr, double, source, mode, scaled=(state == "WI"))
    fields = _allocation(IntVal(res), IntVal(nr), resident_cap, other_cap, IntVal(paid), mutant=mutant)
    values = concrete_values(fields)
    if values["credit"]:
        values.update(concrete_values(dict(residentCap=resident_cap, otherCap=other_cap)))
    return values


def _bun(payload):
    try:
        completed = subprocess.run(["bun", str(Path(__file__).with_name("bun_sync_state_ostc.js"))],
                                   input=json.dumps(payload), cwd=ROOT, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"OSTC Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"OSTC Bun replay failed: {completed.stderr}")
    return json.loads(completed.stdout)


def replay_state_ostc():
    vectors = [
        dict(resident=res, nonresident=nr, mode=mode, double=d, explicit=e, fraction=f)
        for res, nr in (("NC", "SC"), ("PA", "NY"), ("WI", "NY"))
        for mode in ROUNDING_MODES
        for d, e, f in ((0, True, 2), (450_050, True, 2), (1_250_049, True, 1),
                        (3_000_000, False, 1), (5_500_100, False, 1), (5_500_100, True, 8))
    ]
    facts = _bun(dict(op="facts", vectors=vectors))
    if len(facts) != len(vectors):
        raise CheckError(3, "OSTC incomplete facts")
    rows = [dict(vector=vector, expected=_expected(fact)) for vector, fact in zip(vectors, facts, strict=True)]
    for mutant in ("resident", "other"):
        if not any(_expected(fact, mutant)["credit"] != row["expected"]["credit"]
                   for fact, row in zip(facts, rows, strict=True)):
            raise CheckError(3, f"OSTC replay does not distinguish {mutant} cap mutant")
    if _bun(dict(op="check", rows=rows)) != len(vectors):
        raise CheckError(3, "OSTC incomplete engine comparisons")
    print(f"  State OSTC replay: {len(vectors)} full-return cases")
