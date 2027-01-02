"""Z3 proofs and Bun replay for state U.S. Treasury mutual fund asset threshold rules.

Anchored on `src/tax/states/treasury-dividends.ts`:
- 50% quarterly asset threshold enforcement in CA, CT, and NY, and 80% in NJ
- Per-fund eligibility, boundary `>= threshold` allowance, and `< threshold` disallowance
- Backward-compatible preservation + unverified warning when asset percent is omitted
- Direct 1099-INT Box 3 Treasury interest always remains exempt
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, If, Implies, Ints, IntVal, Not, Or

from anchors import AnchorDrift, check_snippets
from common import ROOT, ROUNDING_MODES, CheckError, concrete_values, expect_counterexample, prove, read, z3_line, zmax
from state_anchor_definitions import STATE_TREASURY_DIVIDENDS_ANCHORS

STATE_THRESHOLD_BP: dict[str, int] = {"CA": 5000, "CT": 5000, "NJ": 8000, "NY": 5000}
THRESHOLD_STATES = frozenset(STATE_THRESHOLD_BP)
THRESHOLD_BP = 5000


def _fund_deductible(raw_div, has_pct, pct_bp, has_threshold, threshold_bp=IntVal(THRESHOLD_BP), mutant: str | None = None):
    amt = zmax(IntVal(0), raw_div)
    if mutant == "skip_threshold":
        return amt, IntVal(0), IntVal(0)
    below = pct_bp <= threshold_bp if mutant == "strict_gt_threshold" else pct_bp < threshold_bp
    if mutant == "disallow_unverified":
        ded = If(And(has_threshold == 1, Or(has_pct == 0, below)), IntVal(0), amt)
    else:
        ded = If(And(has_threshold == 1, has_pct == 1, below), IntVal(0), amt)
    dis = If(And(amt > 0, has_threshold == 1, has_pct == 1, below), IntVal(1), IntVal(0))
    unv = If(And(amt > 0, has_threshold == 1, has_pct == 0), IntVal(1), IntVal(0))
    return ded, dis, unv


def _summary_model(
    int_forms,
    div_forms,
    fallback_div,
    has_threshold,
    helper: str,
    mode: str,
    threshold_bp=IntVal(THRESHOLD_BP),
    mutant: str | None = None,
):
    ord_sum = sum((f[0] for f in int_forms), IntVal(0))
    box3_sum = sum((f[1] for f in int_forms), IntVal(0))
    if div_forms:
        splits = [_fund_deductible(a, hp, bp, has_threshold, threshold_bp=threshold_bp, mutant=mutant) for a, hp, bp in div_forms]
        ded_div = sum((s[0] for s in splits), IntVal(0))
        has_dis = If(sum((s[1] for s in splits), IntVal(0)) > 0, IntVal(1), IntVal(0))
        has_unv = If(sum((s[2] for s in splits), IntVal(0)) > 0, IntVal(1), IntVal(0))
    else:
        fb = zmax(IntVal(0), fallback_div)
        ded_div = fb
        has_dis = IntVal(0)
        has_unv = If(And(fb > 0, has_threshold == 1), IntVal(1), IntVal(0))
    if helper == "income":
        total = z3_line(box3_sum + ded_div, mode)
    else:
        int_part = z3_line(ord_sum + box3_sum, mode) - z3_line(ord_sum, mode)
        total = int_part + z3_line(ded_div, mode)
    return {
        "treasuryCents": total,
        "hasDisallowedWarning": has_dis,
        "hasUnverifiedWarning": has_unv,
    }


def prove_state_treasury_dividends() -> None:
    try:
        check_snippets(
            STATE_TREASURY_DIVIDENDS_ANCHORS,
            {path: read(path) for path in STATE_TREASURY_DIVIDENDS_ANCHORS},
        )
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc

    div1, div2, box3, hp1, bp1, bp2, ht, tbp = Ints("td_div1 td_div2 td_box3 td_hp1 td_bp1 td_bp2 td_ht td_tbp")
    domain = [
        div1 >= 0,
        div2 >= 0,
        box3 >= 0,
        Or(hp1 == 0, hp1 == 1),
        Or(ht == 0, ht == 1),
        Or(tbp == 5000, tbp == 8000),
        bp1 >= 0,
        bp1 <= 10000,
        bp2 >= 0,
        bp2 <= 10000,
    ]

    ded1, dis1, unv1 = _fund_deductible(div1, hp1, bp1, ht, threshold_bp=tbp)
    ded2, _, _ = _fund_deductible(div1, IntVal(1), bp2, ht, threshold_bp=tbp)
    prove(
        "state treasury dividends threshold, boundary, and monotonicity",
        [
            *domain,
            Not(
                And(
                    ded1 >= 0,
                    ded1 <= div1,
                    Implies(ht == 0, And(ded1 == div1, dis1 == 0, unv1 == 0)),
                    Implies(And(ht == 1, hp1 == 0), And(ded1 == div1, dis1 == 0, Implies(div1 > 0, unv1 == 1))),
                    Implies(And(ht == 1, hp1 == 1, bp1 < tbp), And(ded1 == 0, unv1 == 0, Implies(div1 > 0, dis1 == 1))),
                    Implies(And(ht == 1, hp1 == 1, bp1 >= tbp), And(ded1 == div1, dis1 == 0, unv1 == 0)),
                    Implies(And(hp1 == 1, bp1 <= bp2), ded1 <= ded2),
                )
            ),
        ],
    )

    for helper in ("obligation", "income"):
        for mode in ROUNDING_MODES:
            res = _summary_model([(IntVal(0), box3)], [(div1, IntVal(1), bp1)], IntVal(0), ht, helper, mode, threshold_bp=tbp)
            direct_only = _summary_model([(IntVal(0), box3)], [], IntVal(0), ht, helper, mode, threshold_bp=tbp)
            prove(
                f"state treasury dividends preserves direct Box 3 exemption ({helper}, {mode})",
                [
                    *domain,
                    Not(
                        And(
                            res["treasuryCents"] >= direct_only["treasuryCents"],
                            Implies(And(ht == 1, bp1 < tbp), res["treasuryCents"] == direct_only["treasuryCents"]),
                        )
                    ),
                ],
            )

    expect_counterexample(
        "state treasury dividends skips threshold",
        [div1 > 0, Or(tbp == 5000, tbp == 8000), bp1 < tbp, bp1 >= 0, Not(_fund_deductible(div1, IntVal(1), bp1, IntVal(1), threshold_bp=tbp, mutant="skip_threshold")[0] == 0)],
    )
    expect_counterexample(
        "state treasury dividends uses strict >threshold boundary",
        [div1 > 0, Or(tbp == 5000, tbp == 8000), Not(_fund_deductible(div1, IntVal(1), tbp, IntVal(1), threshold_bp=tbp, mutant="strict_gt_threshold")[0] == div1)],
    )
    expect_counterexample(
        "state treasury dividends disallows omitted asset percent",
        [div1 > 0, Or(tbp == 5000, tbp == 8000), Not(_fund_deductible(div1, IntVal(0), IntVal(0), IntVal(1), threshold_bp=tbp, mutant="disallow_unverified")[0] == div1)],
    )


def expected(vec: dict, mutant: str | None = None) -> dict[str, int]:
    thresh_bp = STATE_THRESHOLD_BP.get(vec["state"], 0)
    ht = IntVal(1 if thresh_bp > 0 else 0)
    ints = [(IntVal(f["box1InterestCents"]), IntVal(f["box3UsTreasuryInterestCents"])) for f in vec["form1099Ints"]]
    divs = [
        (
            IntVal(f["usTreasuryDividendCents"]),
            IntVal(1 if "usTreasuryFundAssetPercent" in f else 0),
            IntVal(round(f.get("usTreasuryFundAssetPercent", 0) * 100)),
        )
        for f in vec["form1099Divs"]
    ]
    return concrete_values(
        _summary_model(
            ints,
            divs,
            IntVal(vec.get("fallbackDividendCents", 0)),
            ht,
            vec["helper"],
            vec["mode"],
            threshold_bp=IntVal(thresh_bp),
            mutant=mutant,
        )
    )


def _bun(payload: dict) -> object:
    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_treasury_dividends.js"))],
            input=json.dumps(payload),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"State treasury dividends Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"State treasury dividends Bun replay failed: {completed.stderr}")
    return json.loads(completed.stdout)


def cases() -> list[dict]:
    scenarios = (
        dict(label="ca_below_50_with_direct_box3", state="CA", helper="obligation", fallbackDividendCents=0, form1099Ints=[dict(box1InterestCents=10_040, box3UsTreasuryInterestCents=50_060)], form1099Divs=[dict(usTreasuryDividendCents=300_000, usTreasuryFundAssetPercent=49.99)]),
        dict(label="ny_exact_50_boundary", state="NY", helper="obligation", fallbackDividendCents=0, form1099Ints=[dict(box1InterestCents=0, box3UsTreasuryInterestCents=25_050)], form1099Divs=[dict(usTreasuryDividendCents=200_040, usTreasuryFundAssetPercent=50)]),
        dict(label="ct_mixed_funds_and_omitted", state="CT", helper="income", fallbackDividendCents=0, form1099Ints=[dict(box1InterestCents=0, box3UsTreasuryInterestCents=40_000)], form1099Divs=[dict(usTreasuryDividendCents=120_000, usTreasuryFundAssetPercent=30), dict(usTreasuryDividendCents=80_000, usTreasuryFundAssetPercent=60), dict(usTreasuryDividendCents=50_000)]),
        dict(label="ca_fallback_no_divs", state="CA", helper="obligation", fallbackDividendCents=90_000, form1099Ints=[], form1099Divs=[]),
        dict(label="nj_below_80_with_direct_box3", state="NJ", helper="income", fallbackDividendCents=0, form1099Ints=[dict(box1InterestCents=10_040, box3UsTreasuryInterestCents=50_060)], form1099Divs=[dict(usTreasuryDividendCents=2_000_000, usTreasuryFundAssetPercent=79.99)]),
        dict(label="nj_exact_80_boundary", state="NJ", helper="income", fallbackDividendCents=0, form1099Ints=[dict(box1InterestCents=0, box3UsTreasuryInterestCents=25_050)], form1099Divs=[dict(usTreasuryDividendCents=2_000_000, usTreasuryFundAssetPercent=80)]),
        dict(label="nj_mixed_funds_and_omitted", state="NJ", helper="obligation", fallbackDividendCents=0, form1099Ints=[dict(box1InterestCents=0, box3UsTreasuryInterestCents=40_000)], form1099Divs=[dict(usTreasuryDividendCents=120_000, usTreasuryFundAssetPercent=60), dict(usTreasuryDividendCents=80_000, usTreasuryFundAssetPercent=85), dict(usTreasuryDividendCents=50_000)]),
        dict(label="il_non_threshold_sub_50", state="IL", helper="obligation", fallbackDividendCents=0, form1099Ints=[], form1099Divs=[dict(usTreasuryDividendCents=150_000, usTreasuryFundAssetPercent=20)]),
    )
    vectors = [dict(mode=mode, **sc) for mode in ROUNDING_MODES for sc in scenarios]
    for state in sorted(STATE_THRESHOLD_BP):
        pct_at = STATE_THRESHOLD_BP[state] // 100
        for pct in (pct_at - 1, pct_at):
            vectors.append(dict(state=state, mode="cents", helper="income", fallbackDividendCents=0, form1099Ints=[],
                                form1099Divs=[dict(usTreasuryDividendCents=1, usTreasuryFundAssetPercent=pct),
                                              dict(usTreasuryDividendCents=0)]))
    for state, divs in (("IL", [dict(usTreasuryDividendCents=-1)]), ("NY", [])):
        vectors.append(dict(state=state, mode="cents", helper="obligation", form1099Ints=[], form1099Divs=divs))
    return vectors


def replay_state_treasury_dividends() -> None:
    vectors = cases()
    rows = [dict(vector=v, expected=expected(v)) for v in vectors]

    for mutant in ("skip_threshold", "strict_gt_threshold", "disallow_unverified"):
        if not any(expected(v, mutant) != row["expected"] for v, row in zip(vectors, rows, strict=True)):
            raise CheckError(3, f"State treasury dividends replay does not distinguish {mutant} mutant")

    checked = _bun(dict(rows=rows))
    if checked != [row["expected"] for row in rows]:
        raise CheckError(3, f"State treasury dividends incomplete replay: {checked} != {len(rows)}")
    print(f"  State treasury dividends replay: {len(rows)} cases across {len(ROUNDING_MODES)} rounding modes")
