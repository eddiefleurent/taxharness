"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/core/section-501c18d.ts."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not

from common import (
    ROOT,
    ROUNDING_MODES,
    CheckError,
    _line_nonneg,
    _max0,
    _min2,
    concrete_values,
    expect_counterexample,
    prove,
    z3_apply,
)

SECTION_501C18D_ANNUAL_LIMIT_CENTS = 700_000


def _owner_block(employers: list[tuple[object, object]], excess, mode: str, mutant: str | None = None):
    owner_contrib = IntVal(0)
    owner_comp = IntVal(0)
    owner_limit = IntVal(0)
    eligible_sum = IntVal(0)
    for wages, contrib in employers:
        has_c = contrib > 0
        limit = z3_apply(wages, IntVal(1), IntVal(4), mode)
        emp_eligible = contrib if mutant == "drop_25_pct_cap" else _min2(contrib, limit)
        owner_contrib = owner_contrib + If(has_c, contrib, IntVal(0))
        owner_comp = owner_comp + If(has_c, wages, IntVal(0))
        owner_limit = owner_limit + If(has_c, limit, IntVal(0))
        eligible_sum = eligible_sum + If(has_c, emp_eligible, IntVal(0))
    after_excess = _max0(owner_contrib - excess)
    capped = eligible_sum if mutant == "drop_7000_cap" else _min2(eligible_sum, IntVal(SECTION_501C18D_ANNUAL_LIMIT_CENTS))
    owner_ded = capped if mutant == "drop_excess_offset" else _min2(capped, after_excess)
    return owner_contrib, owner_comp, owner_limit, owner_ded


def _section_501c18d_model(
    p_employers: list[tuple[object, object]],
    s_employers: list[tuple[object, object]],
    includes_spouse,
    p_excess,
    s_excess,
    mode: str,
    use_line: bool = True,
    mutant: str | None = None,
):
    pc, pw, pl, pd = _owner_block(p_employers, p_excess, mode, mutant)
    sc, sw, sl, sd = _owner_block(s_employers, s_excess, mode, mutant)
    contributions = pc + If(includes_spouse, sc, IntVal(0))
    compensation = pw + If(includes_spouse, sw, IntVal(0))
    comp_limit = pl + If(includes_spouse, sl, IntVal(0))
    pre_round = pd + If(includes_spouse, sd, IntVal(0))
    ded = _line_nonneg(pre_round, mode) if use_line else pre_round
    annual_cap = If(includes_spouse, IntVal(2 * SECTION_501C18D_ANNUAL_LIMIT_CENTS), IntVal(SECTION_501C18D_ANNUAL_LIMIT_CENTS))
    max_after_excess = _max0(pc - p_excess) + If(includes_spouse, _max0(sc - s_excess), IntVal(0))
    law = And(
        contributions >= 0,
        pre_round >= 0,
        ded >= 0,
        pre_round <= contributions,
        pre_round <= comp_limit,
        pre_round <= annual_cap,
        pre_round <= max_after_excess,
        Implies(Not(includes_spouse), And(contributions == pc, pre_round == pd)),
        Implies(contributions == 0, And(pre_round == 0, ded == 0)),
    )
    fields = dict(
        contributionsCents=contributions,
        compensationCents=compensation,
        compensationLimitCents=comp_limit,
        preRoundingDeductionCents=pre_round,
        deductionCents=ded,
        schedule1Line24fCents=ded,
    )
    return fields, law


def prove_section_501c18d() -> None:
    for mode in ROUNDING_MODES:
        inc = Bool(f"s501_inc_{mode}")
        w1, c1 = Int(f"s501_w1_{mode}"), Int(f"s501_c1_{mode}")
        w2, c2 = Int(f"s501_w2_{mode}"), Int(f"s501_c2_{mode}")
        sw1, sc1 = Int(f"s501_sw1_{mode}"), Int(f"s501_sc1_{mode}")
        pe, se = Int(f"s501_pe_{mode}"), Int(f"s501_se_{mode}")
        pre = [
            w1 >= 0, w1 <= 10_000_000, c1 >= 0, c1 <= 2_000_000,
            w2 >= 0, w2 <= 10_000_000, c2 >= 0, c2 <= 2_000_000,
            sw1 >= 0, sw1 <= 10_000_000, sc1 >= 0, sc1 <= 2_000_000,
            pe >= 0, pe <= 2_000_000, se >= 0, se <= 2_000_000,
        ]
        _, law = _section_501c18d_model([(w1, c1), (w2, c2)], [(sw1, sc1)], inc, pe, se, mode)
        prove(f"Section 501(c)(18)(D) evaluateSection501c18d ({mode})", [*pre, Not(law)])
        for mutant in ("drop_25_pct_cap", "drop_7000_cap", "drop_excess_offset"):
            _, mlaw = _section_501c18d_model([(w1, c1), (w2, c2)], [(sw1, sc1)], inc, pe, se, mode, True, mutant)
            expect_counterexample(f"Section 501(c)(18)(D) {mutant} ({mode})", [*pre, Not(mlaw)])


def section_501c18d_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for mode in ROUNDING_MODES:
        cases.extend([
            dict(mode=mode, includesSpouse=False, omitLine=False, w2s=[], excess=None),
            dict(
                mode=mode,
                includesSpouse=False,
                omitLine=False,
                w2s=[dict(owner="primary", employer="Acme", wages=2_000_000, box12=[dict(code="D", amountCents=500_000)])],
                excess=None,
            ),
            dict(
                mode=mode,
                includesSpouse=False,
                omitLine=False,
                w2s=[
                    dict(owner="primary", employer="  Acme ", wages=1_000_000, box12=[dict(code="h", amountCents=200_000)]),
                    dict(owner="primary", employer="ACME", wages=1_000_000, box12=[dict(code="H", amountCents=400_000)]),
                ],
                excess=None,
            ),
            dict(
                mode=mode,
                includesSpouse=False,
                omitLine=True,
                w2s=[dict(owner="primary", employer="Union", wages=5_000_000, box12=[dict(code="H", amountCents=850_000)])],
                excess=dict(primary=200_000),
            ),
            dict(
                mode=mode,
                includesSpouse=False,
                omitLine=False,
                w2s=[dict(owner="primary", employer="Union", wages=5_000_000, box12=[dict(code="H", amountCents=300_000)])],
                excess=dict(primary=dict(section501c18dExcessCents=450_000)),
            ),
            dict(
                mode=mode,
                includesSpouse=False,
                omitLine=False,
                w2s=[
                    dict(owner="primary", employer="PlanA", wages=2_000_000, box12=[dict(code="H", amountCents=400_000)]),
                    dict(owner="spouse", employer="SpouseCo", wages=4_000_000, box12=[dict(code="H", amountCents=600_000)]),
                ],
                excess=None,
            ),
            dict(
                mode=mode,
                includesSpouse=True,
                omitLine=False,
                w2s=[
                    dict(owner="primary", employer="PlanA", wages=2_000_002, box12=[dict(code="H", amountCents=500_050)]),
                    dict(owner="primary", employer="PlanB", wages=1_600_000, box12=[dict(code="H", amountCents=350_000)]),
                    dict(owner="primary", employer="NoH", wages=3_000_000, box12=[]),
                    dict(owner="spouse", employer="SpouseCo", wages=4_000_000, box12=[dict(code="H", amountCents=900_000)]),
                ],
                excess=dict(primary=dict(section501c18dExcessCents=50_000), spouse=dict(section501c18dExcessCents=250_000)),
            ),
        ])
    return cases


def _group_owner_employers(w2s: list[dict], owner: str) -> list[tuple[object, object]]:
    grouped: dict[str, list[int]] = {}
    for w2 in w2s:
        if w2["owner"] != owner:
            continue
        name = w2["employer"].strip().upper()
        row = grouped.setdefault(name, [0, 0])
        row[0] += w2["wages"]
        for entry in w2.get("box12", []):
            if entry["code"].strip().upper() == "H":
                row[1] += entry["amountCents"]
    return [(IntVal(w), IntVal(c)) for w, c in grouped.values()]


def _extract_excess(excess: dict | None, owner: str) -> int:
    if not excess or owner not in excess:
        return 0
    val = excess[owner]
    return val if isinstance(val, int) else val.get("section501c18dExcessCents", 0)


def section_501c18d_sync_expected(case: dict) -> dict | None:
    p_emps = _group_owner_employers(case["w2s"], "primary")
    s_emps = _group_owner_employers(case["w2s"], "spouse")
    fields, _ = _section_501c18d_model(
        p_emps,
        s_emps,
        BoolVal(case["includesSpouse"]),
        IntVal(_extract_excess(case["excess"], "primary")),
        IntVal(_extract_excess(case["excess"], "spouse")),
        case["mode"],
        use_line=not case["omitLine"],
    )
    vals = concrete_values(fields)
    return None if vals["contributionsCents"] == 0 else vals


def replay_section_501c18d() -> None:
    cases = section_501c18d_sync_cases()
    runner = Path(__file__).with_name("bun_sync_section_501c18d.js")
    try:
        result = subprocess.run(
            ["bun", str(runner)],
            input=json.dumps(cases),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"section-501c18d Bun replay failed: {exc}") from exc
    if result.returncode:
        raise CheckError(3, f"section-501c18d Bun replay failed: {result.stderr or result.stdout}")
    rows = json.loads(result.stdout)
    if len(rows) != len(cases):
        raise CheckError(3, f"section-501c18d incomplete replay: {len(rows)} of {len(cases)} rows")
    for case, got in zip(cases, rows, strict=True):
        want = section_501c18d_sync_expected(case)
        if json.dumps(got, sort_keys=True) != json.dumps(want, sort_keys=True):
            raise CheckError(3, f"section-501c18d engine drift {case}: engine {got} model {want}")
    print(f"  section-501c18d replay: {len(cases)} engine cases")
