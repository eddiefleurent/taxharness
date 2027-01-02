"""One ordinary resident claimant and one nonresident source: NC/SC, PA/NY, WI/NY, OH/NY, KY/NY, GA/NY, MO/NY, CA/WA.

The proof starts at the worksheet-cap seam, not at the gross-income or
state-tax computation. Real return facts and independent cap arithmetic
feed the same allocation AST during replay, including WA's excise-only
exclusion under Quinn v. State (EXCISE_ONLY_OSTC_EXCLUDED_SOURCES). No
reverse-credit/border exceptions or other state credits are represented in
that seam; the kernel rows in state_ostc_cases.py cover those directly.
"""

import json
import subprocess
from pathlib import Path

from z3 import And, If, Implies, Ints, IntVal, Not, Or

from state_anchor_definitions import STATE_OSTC_ANCHORS
from state_ostc_cases import cases as kernel_cases
from state_ostc_pairs import credits_expected, drafts_expected, shares_expected
from anchors import AnchorDrift, check_snippets
from common import (
    ROOT, ROUNDING_MODES, CheckError, _max0, _min2, _round_nonneg, concrete_values,
    expect_counterexample, prove, read,
)


def _allocation(res, nr, res_cap, other_cap, paid, excise_excluded=IntVal(0), mutant=None):
    # With one pair both ledgers are initially the full respective tax.
    raw_credit = _max0(_min2(_min2(res if mutant == 'resident' else res_cap, paid if mutant == 'other' else other_cap), _min2(res, paid)))
    credit = If(And(excise_excluded == 1, mutant != 'excise'), IntVal(0), raw_credit)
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
    def excise_law(model):
        return And(model["credit"] == 0, model["residentNet"] == res,
                   model["nonresidentNet"] == nr, model["combined"] == res + nr)
    inputs = (res, nr, resident_cap, other_cap, paid)
    nonnegative = [x >= 0 for x in inputs]
    domain = [*nonnegative, paid <= nr]
    prove("two-state OSTC cap and conservation", [*domain, Not(law(_allocation(*inputs)))])
    prove("two-state OSTC conservation on evidenced-paid basis",
          [*nonnegative, Not(law(_allocation(res, paid, resident_cap, other_cap, paid), paid))])
    prove("two-state OSTC excise-only source exclusion",
          [*nonnegative, Not(excise_law(_allocation(*inputs, excise_excluded=IntVal(1))))])
    num, den, scale, q, rem = Ints("ostc_num ostc_den ostc_scale ostc_q ostc_rem")
    prove("Ohio IT RC truncated share drops the remainder and never exceeds the exact share",
          [num >= 0, den > 0, scale > 0, num * scale == den * q + rem, rem >= 0, rem < den,
           Not(And(den * q <= num * scale, den * (q + 1) > num * scale, Implies(num <= den, And(q >= 0, q <= scale))))])
    agg_cap, cap1, cap2, rem_claim = Ints("ostc_agg_cap ostc_cap1 ostc_cap2 ostc_rem_claim")
    agg_total = _max0(_min2(_min2(agg_cap, cap1 + cap2), rem_claim))
    c1 = _min2(cap1, agg_total)
    c2 = agg_total - c1
    prove("two-state aggregate OSTC conservation and per-state cap bounds",
          [agg_cap >= 0, cap1 >= 0, cap2 >= 0, rem_claim >= 0,
           Not(And(c1 >= 0, c1 <= cap1, c2 >= 0, c2 <= cap2, c1 + c2 == agg_total,
                   agg_total <= agg_cap, agg_total <= cap1 + cap2, agg_total <= rem_claim))])
    left, net, raw = Ints("ostc_left ostc_ptet_net ostc_credit")
    room = _max0(left + net)
    used = _min2(left, _max0(raw - _max0(net)))
    ledger = [left >= 0, raw >= 0, raw <= room]
    prove("entity-level tax is credited before individual tax and the individual ledger never goes negative",
          [*ledger, Not(And(used >= 0, used <= left, used <= raw, raw - used <= _max0(net), Implies(raw <= net, used == 0)))])
    expect_counterexample("OSTC charges the individual ledger for entity-level tax",
                          [*ledger, Not(raw - _min2(left, raw) >= _min2(raw, _max0(net)))])
    flat_cap, first, second = Ints("ostc_flat_cap ostc_flat_first ostc_flat_second")
    first_credit = _min2(first, flat_cap)
    second_credit = _min2(second, flat_cap - first_credit)
    prove("flat-rate credits for several states never exceed the resident tax on all taxable income",
          [flat_cap >= 0, first >= 0, second >= 0,
           Not(And(first_credit >= 0, second_credit >= 0, first_credit + second_credit <= flat_cap))])
    expect_counterexample("OSTC flat-rate credits skip the running total",
                          [flat_cap >= 0, first >= 0, second >= 0, Not(first_credit + _min2(second, flat_cap) <= flat_cap)])
    expect_counterexample("OSTC omits resident worksheet cap",
                          [*domain, res == 200, nr == 150, resident_cap == 50, other_cap == 150, paid == nr,
                           Not(law(_allocation(*inputs, mutant="resident")))])
    # Positive liability and a genuine overlap-side cap; validator can reach
    # this condition through WI's proration of explicit supported tax paid.
    expect_counterexample("OSTC omits prorated other-state cap",
                          [*domain, paid == nr, other_cap > 0, other_cap < paid,
                           resident_cap > other_cap, res > other_cap, Not(law(_allocation(*inputs, mutant="other")))])
    expect_counterexample("OSTC ignores excise-only source exclusion",
                          [*domain, res > 0, nr > 0, paid > 0, resident_cap > 0, other_cap > 0,
                           Not(excise_law(_allocation(*inputs, excise_excluded=IntVal(1), mutant="excise")))])


def _share(amount, double, income, mode, scaled=False, truncated=False):
    if amount <= 0 or double <= 0 or income <= 0:
        return IntVal(0)
    if double >= income:
        return IntVal(amount)
    if scaled:
        numerator = IntVal(double) * 10000 / IntVal(income) if truncated else _round_nonneg(IntVal(double) * 10000, income, "cents")
        denominator = 10000
    else:
        numerator, denominator = IntVal(double), income
    return _min2(IntVal(amount), _round_nonneg(IntVal(amount) * numerator, denominator, mode))


def _own_form_cap(row):
    """2025 caps that are not a four-digit share of the tax: KY Worksheet A, GA IT-511, MO-CR line 8."""
    res, income, taxable, double, mode = (row[k] for k in ("res", "income", "taxable", "double", "mode"))
    if double <= 0:
        return IntVal(0)
    if row["resident"] == "KY":
        without = _round_nonneg(IntVal(max(0, taxable - double)) * 4, 100, mode)
        return _min2(IntVal(res), _round_nonneg(IntVal(taxable) * 4, 100, mode) - without)
    if row["resident"] == "GA":
        taxed = min(double, income)
        share = _round_nonneg(IntVal(income - taxable) * taxed, income, mode)
        return _min2(IntVal(res), _round_nonneg(_max0(taxed - share) * 519, 10_000, mode))
    percent = _round_nonneg(IntVal(min(double, income)) * 100, income, "cents")
    return _min2(IntVal(res), _round_nonneg(IntVal(res) * percent, 100, mode))


def _expected(row, mutant=None):
    res, nr, income, taxable, source = (row[k] for k in ("res", "nr", "income", "taxable", "source"))
    double, mode, state, paid = (row[k] for k in ("double", "mode", "resident", "paid"))
    excise_excluded = IntVal(1 if row["nonresident"] == "WA" else 0)
    if not 0 <= paid <= nr:
        raise CheckError(3, "OSTC replay outside paid <= modeled nonresident liability domain")
    if state == "PA":
        resident_cap = _round_nonneg(IntVal(min(double, taxable)) * 307, 10000, mode)
    elif state == "IN":
        resident_cap = _round_nonneg(IntVal(min(double, taxable)) * 300, 10000, mode)
    elif state in ("KY", "GA", "MO") and mutant != "own_form":
        resident_cap = _own_form_cap(row)
    else:
        # Ohio IT RC line 4: "Carry to four digits without rounding."
        resident_cap = _share(res, double, income, mode, scaled=True, truncated=state == "OH" and mutant != "ohio_rounds")
    other_cap = (_share(paid, double, source, mode, scaled=True) if state == "WI" else IntVal(paid))
    if not row["explicit"]:
        other_cap = _share(nr, double, source, mode, scaled=(state == "WI"))
    fields = _allocation(IntVal(res), IntVal(nr), resident_cap, other_cap, IntVal(paid),
                         excise_excluded=excise_excluded, mutant=mutant)
    values = concrete_values(fields)
    if values["credit"]:
        values.update(concrete_values(dict(residentCap=resident_cap, otherCap=other_cap)))
    return values


RUNNER = Path(__file__).with_name("bun_sync_state_ostc.js")
KERNEL_RUNNER = Path(__file__).with_name("bun_sync_state_ostc_kernels.js")


def _bun(payload, runner=RUNNER):
    try:
        completed = subprocess.run(["bun", str(runner)],
                                   input=json.dumps(payload), cwd=ROOT, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"OSTC Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"OSTC Bun replay failed: {completed.stderr}")
    return json.loads(completed.stdout)


def _replay_kernels():
    models = {"stateOstcDrafts": drafts_expected, "stateOstcShares": shares_expected, "stateOstcCredits": credits_expected}
    rows = kernel_cases()
    want = {key: [models[key](row) for row in rows[key]] for key in models}
    for key, mutant in (
        ("stateOstcShares", "round_truncated_share"), ("stateOstcCredits", "ignore_claim_ledger"), ("stateOstcCredits", "ignore_flat_ledger"),
        ("stateOstcCredits", "skip_border_worksheet"), ("stateOstcCredits", "ignore_reverse_agreement"),
    ):
        if all(models[key](row, mutant) == model for row, model in zip(rows[key], want[key], strict=True)):
            raise CheckError(3, f"OSTC kernel replay does not distinguish {mutant}")
    actual = _bun(rows, KERNEL_RUNNER)
    for key, cases in rows.items():
        for row, got, model in zip(cases, actual[key], want[key], strict=True):
            if got != model:
                raise CheckError(3, f"OSTC kernel mismatch {row}: engine {got} model {model}")
    print(f"  State OSTC kernel replay: {sum(map(len, rows.values()))} worksheet, base and multi-state rows")


def replay_state_ostc():
    _replay_kernels()
    vectors = [
        dict(resident=res, nonresident=nr, mode=mode, double=d, explicit=e, fraction=f)
        for res, nr in (("NC", "SC"), ("PA", "NY"), ("WI", "NY"))
        for mode in ROUNDING_MODES
        for d, e, f in ((0, True, 2), (450_050, True, 2), (1_250_049, True, 1),
                        (3_000_000, False, 1), (5_500_100, False, 1), (5_500_100, True, 8))
    ] + [
        dict(resident="OH", nonresident="NY", mode=mode, double=d, explicit=e, fraction=1)
        for mode in ROUNDING_MODES
        for d, e in ((0, True), (1_250_900, False), (3_000_999, False), (5_500_100, True))
    ] + [
        dict(resident=res, nonresident="NY", mode=mode, double=d, explicit=False, fraction=1)
        for res in ("KY", "GA", "MO")
        for mode in ROUNDING_MODES
        for d in (0, 1_250_900, 3_000_999, 5_500_100)
    ] + [
        dict(resident="CA", nonresident="WA", mode=mode, double=d, explicit=e, fraction=1)
        for mode in ROUNDING_MODES
        for d, e in ((40_000_000, True), (40_000_000, False))
    ] + [
        dict(resident=res, nonresident="NY", mode=mode, double=5_500_100, explicit=False, fraction=1, defaultPath=True)
        for res in ("IN", "PA")
        for mode in ROUNDING_MODES
    ]
    facts = _bun(dict(op="facts", vectors=vectors))
    if len(facts) != len(vectors):
        raise CheckError(3, "OSTC incomplete facts")
    rows = [dict(vector=vector, expected=_expected(fact)) for vector, fact in zip(vectors, facts, strict=True)]
    for mutant in ("resident", "other", "excise", "ohio_rounds", "own_form"):
        if not any(_expected(fact, mutant)["credit"] != row["expected"]["credit"]
                   for fact, row in zip(facts, rows, strict=True)):
            raise CheckError(3, f"OSTC replay does not distinguish {mutant} cap mutant")
    if _bun(dict(op="check", rows=rows)) != len(vectors):
        raise CheckError(3, "OSTC incomplete engine comparisons")
    shares = [
        dict(amount=amount, double=double, income=income, mode=mode,
             expected=concrete_values(dict(tax=_share(amount, double, income, mode, scaled=True)))["tax"])
        for mode in ROUNDING_MODES
        for amount, double, income in ((0, 100, 200), (314_200, 0, 10_924_000), (342_900, 6_800_000, 10_924_000),
                                       (585_143, 6_603_200, 12_604_500), (99_950, 900, 800))
    ]
    if _bun(dict(op="check_share", rows=shares)) != len(shares):
        raise CheckError(3, "OSTC incomplete share comparisons")
    if _bun(dict(op="check_disjoint_wages", modes=list(ROUNDING_MODES))) != len(ROUNDING_MODES):
        raise CheckError(3, "OSTC disjoint part-year wage replay failed")
    if _bun(dict(op="check_wa_invariance", modes=list(ROUNDING_MODES))) != len(ROUNDING_MODES):
        raise CheckError(3, "OSTC WA nonresident invariance check failed")
    if _bun(dict(op="check_va_ar_forms", modes=list(ROUNDING_MODES))) != len(ROUNDING_MODES):
        raise CheckError(3, "OSTC VA Schedule OSC and AR aggregate AR1000TC replay failed")
    if _bun(dict(op="check_flat_default_forms", modes=list(ROUNDING_MODES))) != len(ROUNDING_MODES):
        raise CheckError(3, "OSTC IN/PA default-path flat-rate multi-state replay failed")
    if _bun(dict(op="check_wa_resident_ostc", modes=list(ROUNDING_MODES))) != len(ROUNDING_MODES):
        raise CheckError(3, "OSTC WA resident capital gains credit replay failed")
    print(f"  State OSTC replay: {len(vectors)} full-return cases + {len(ROUNDING_MODES)} WA/VA/AR/IN/PA form cases")
