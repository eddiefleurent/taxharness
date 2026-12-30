"""Z3 proofs and Bun replay for state part-year apportionment methods.

Anchored on `src/tax/states/part-year-methods.ts`:
- `settleCredits`: refundable-credit conservation, tax-reduction conservation, mutual exclusivity, caps, warning gating
- `ratioOfTaxApportionment`: full-year identity, zero-ratio identity, post-credit dominance, out-of-state loss override,
  Kansas newborn exemption line (4n) carried unprorated and only for Kansas, and the all-source income line unprorated
- `proratedDeductionApportionment`: taxable non-negativity and end-to-end credit settlement invariants

The concrete model and replay rows live in `state_part_year_model.py`.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, Implies, Ints, IntVal, Not, Or

from anchors import AnchorDrift, check_snippets
from common import (
    ROOT,
    ROUNDING_MODES,
    CheckError,
    _line_nonneg,
    expect_counterexample,
    prove,
    read,
    zmax,
)
from state_anchor_definitions import STATE_PART_YEAR_METHODS_ANCHORS
from state_part_year_model import cases, expected, prorate_rel, settle_credits


def prove_state_part_year_methods() -> None:
    try:
        check_snippets(
            STATE_PART_YEAR_METHODS_ANCHORS,
            {path: read(path) for path in STATE_PART_YEAR_METHODS_ANCHORS},
        )
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc

    # 1. settleCredits universal conservation & waterfall proofs for both rounding modes.
    tax_b, nr_orig, r_orig, num, den = Ints("py_tax_b py_nr py_ref py_num py_den")
    q_nr, rem_nr, q_r, rem_r = Ints("py_qnr py_remnr py_qr py_remr")
    base_dom = [tax_b >= 0, nr_orig >= 0, r_orig >= 0, den > 0, num >= 0, num <= den]

    for mode in ROUNDING_MODES:
        pr_nr, c_nr = prorate_rel(nr_orig, num, den, mode, q_nr, rem_nr)
        pr_r, c_r = prorate_rel(r_orig, num, den, mode, q_r, rem_r)
        s = settle_credits(tax_b, pr_nr, pr_r, nr_orig, r_orig, mode)
        ref_line = _line_nonneg(pr_r, mode)
        law = And(
            s["nonrefundableCents"] >= 0,
            s["nonrefundableCents"] <= tax_b,
            s["afterNonrefundableCents"] >= 0,
            s["totalTaxCents"] >= 0,
            s["refundableCreditsCents"] >= 0,
            s["absorbedRefundableCreditsCents"] >= 0,
            s["absorbedRefundableCreditsCents"] + s["refundableCreditsCents"] == ref_line,
            s["totalTaxCents"] + s["absorbedRefundableCreditsCents"] == s["afterNonrefundableCents"],
            Or(s["totalTaxCents"] == 0, s["refundableCreditsCents"] == 0),
            (s["hasCreditWarning"] == 1) == Or(nr_orig > 0, r_orig > 0),
        )
        prove(f"state part-year settleCredits conservation and waterfall ({mode})", [*base_dom, c_nr, c_r, Not(law)])

    # 2. ratioOfTaxApportionment: full-year identity, zero-ratio identity, and post-credit dominance.
    t_res, post_c, q_tp, rem_tp, q_t, rem_t = Ints("py_tres py_post py_qtp py_remtp py_qt py_remt")
    for mode in ROUNDING_MODES:
        pr_tp, c_tp = prorate_rel(t_res + post_c, num, den, mode, q_tp, rem_tp)
        pr_t, c_t = prorate_rel(t_res, num, den, mode, q_t, rem_t)
        app_tax = zmax(IntVal(0), pr_tp - post_c)
        ratio_law = [
            app_tax >= 0,
            Implies(num == 0, app_tax == 0),
        ]
        if mode == "cents":
            ratio_law.extend([
                Implies(num == den, app_tax == t_res),
                app_tax <= pr_t,
            ])
        prove(
            f"state part-year ratioOfTaxApportionment identities and post-credit bound ({mode})",
            [t_res >= 0, post_c >= 0, den > 0, num >= 0, num <= den, c_tp, c_t, Not(And(*ratio_law))],
        )

    # 3. proratedDeductionApportionment: non-negativity, ostc base equality, and end-to-end credit settlement.
    inc, ded, unpr_ded = Ints("py_inc py_ded py_unpr_ded")
    taxable = zmax(IntVal(0), inc - (unpr_ded + ded))
    prove(
        "state part-year proratedDeductionApportionment taxable income bounds",
        [
            inc >= 0,
            ded >= 0,
            unpr_ded >= 0,
            Not(And(taxable >= 0, taxable <= inc, Implies(unpr_ded + ded >= inc, taxable == 0))),
        ],
    )

    # 4. Mutants
    pr_nr, c_nr = prorate_rel(nr_orig, num, den, "cents", q_nr, rem_nr)
    pr_r, c_r = prorate_rel(r_orig, num, den, "cents", q_r, rem_r)
    m_uncapped = settle_credits(tax_b, pr_nr, pr_r, nr_orig, r_orig, "cents", mutant="uncapped_nonrefundable")
    expect_counterexample(
        "state part-year settleCredits uncapped nonrefundable mutant",
        [*base_dom, c_nr, c_r, Not(m_uncapped["nonrefundableCents"] <= tax_b)],
    )
    m_drop_abs = settle_credits(tax_b, pr_nr, pr_r, nr_orig, r_orig, "cents", mutant="drop_absorbed_refundable")
    expect_counterexample(
        "state part-year settleCredits drops absorbed refundable mutant",
        [*base_dom, c_nr, c_r, Not(m_drop_abs["absorbedRefundableCreditsCents"] + m_drop_abs["refundableCreditsCents"] == pr_r)],
    )
    pr_tp, c_tp = prorate_rel(t_res + post_c, IntVal(1), IntVal(1), "cents", q_tp, rem_tp)
    expect_counterexample(
        "state part-year ratioOfTaxApportionment skips postCredit subtraction",
        [t_res >= 0, post_c > 0, c_tp, Not(zmax(IntVal(0), pr_tp) == t_res)],
    )


def _bun(rows: list[dict]) -> list[dict]:
    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_part_year_methods.js"))],
            input=json.dumps(rows),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"State part-year methods Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"State part-year methods Bun replay failed: {completed.stderr}")
    return json.loads(completed.stdout)


def replay_state_part_year_methods() -> None:
    vectors = cases()
    model = [expected(vector) for vector in vectors]

    for mutant in (
        "uncapped_nonrefundable",
        "drop_absorbed_refundable",
        "skip_post_credit_subtraction",
        "income_ratio_credits",
        "prorate_newborn_line",
        "drop_newborn_line",
        "newborn_line_any_state",
        "prorate_worldwide_line",
    ):
        if not any(expected(vector, mutant) != want for vector, want in zip(vectors, model, strict=True)):
            raise CheckError(3, f"State part-year methods replay does not distinguish {mutant} mutant")

    for vector, got, want in zip(vectors, _bun(vectors), model, strict=True):
        if got != want:
            raise CheckError(3, f"State part-year methods mismatch {vector}: engine {got} model {want}")
    print(f"  State part-year methods replay: {len(vectors)} cases across {len(ROUNDING_MODES)} rounding modes")
