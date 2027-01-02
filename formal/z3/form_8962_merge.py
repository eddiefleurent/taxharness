"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/form-8962-merge.ts."""

from __future__ import annotations

from pathlib import Path

from z3 import And, If, Implies, Int, IntVal, Not, Or

from common import _min2, concrete_values, expect_counterexample, prove
from graduated_replay import replay_bun_cases

ZERO_MONTH = dict(enrollmentPremiumsCents=0, slcspCents=0, aptcCents=0)

MSG_SPECIAL = (
    "Additional Form 1095-A amounts were not applied. Review shared policy allocations "
    "and marriage-year calculations on Form 8962 before filing."
)
MSG_REPEATED = (
    "Overlapping Form 1095-A policies could be repeated submissions. "
    "Submit all policies together against a clean Form 8962."
)
MSG_MONTHS_VS_ANNUAL = (
    "New Form 1095-A reports annual totals while the return already has monthly Form 8962 entries. "
    "Kept existing monthly entries; review Form 8962 before filing."
)
MSG_ANNUAL_VS_MONTHS = (
    "New Form 1095-A reports monthly entries while the return already has annual Form 8962 totals. "
    "Kept existing annual totals; review Form 8962 before filing."
)
MSG_ANNUAL_DIFF = (
    "New Form 1095-A reports different annual totals than the return's existing Form 8962. "
    "Kept existing Form 8962 values; review Form 8962 before filing."
)


def _is_zero_z3(enr, slcsp, aptc):
    return And(enr == 0, slcsp == 0, aptc == 0)


def _same_z3(e1, s1, a1, e2, s2, a2):
    return And(e1 == e2, s1 == s2, a1 == a2)


def _month_merge_model(e1, s1, a1, e2, s2, a2, mutant: str | None = None):
    z1 = _is_zero_z3(e1, s1, a1)
    z2 = _is_zero_z3(e2, s2, a2)
    same = _same_z3(e1, s1, a1, e2, s2, a2)
    keep = Or(z2, same)
    take_next = And(Not(keep), z1)
    overlap = And(Not(keep), Not(z1))

    ov_e = e1 + e2
    ov_a = a2 if mutant == "overwrite_aptc" else a1 + a2
    ov_s = (s1 + s2) if mutant == "sum_slcsp" else If(s1 != 0, s1, s2)

    out_e = If(keep, e1, If(take_next, e2, ov_e))
    out_s = If(keep, s1, If(take_next, s2, ov_s))
    out_a = If(keep, a1, If(take_next, a2, ov_a))
    filled = Not(keep)

    law = And(
        Implies(keep, And(out_e == e1, out_s == s1, out_a == a1, Not(filled), Not(overlap))),
        Implies(take_next, And(out_e == e2, out_s == s2, out_a == a2, filled, Not(overlap))),
        Implies(overlap, And(out_e == e1 + e2, out_a == a1 + a2, out_s == If(s1 != 0, s1, s2), filled)),
        Implies(And(overlap, s1 != 0, s2 != 0), out_s == s1),
    )
    return dict(
        enrollmentPremiumsCents=out_e,
        slcspCents=out_s,
        aptcCents=out_a,
        filled=filled,
        overlap=overlap,
    ), law


def _length_model(len_b, len_i, mutant: str | None = None):
    mx = If(len_b >= len_i, len_b, len_i)
    out = mx if mutant == "drop_cap_12" else _min2(IntVal(12), mx)
    law = And(out >= 0, out <= 12, Implies(And(len_b <= 12, len_i <= 12), out == mx))
    return dict(length=out), law


def prove_form_8962_merge() -> None:
    e1, s1, a1, e2, s2, a2 = Int("m_e1"), Int("m_s1"), Int("m_a1"), Int("m_e2"), Int("m_s2"), Int("m_a2")
    pre = [x >= 0 for x in (e1, s1, a1, e2, s2, a2)] + [x <= 10_000_000 for x in (e1, s1, a1, e2, s2, a2)]
    _, law = _month_merge_model(e1, s1, a1, e2, s2, a2)
    prove("Form 8962 month merge", [*pre, Not(law)])
    for mut in ("sum_slcsp", "overwrite_aptc"):
        _, m_law = _month_merge_model(e1, s1, a1, e2, s2, a2, mut)
        expect_counterexample(f"Form 8962 month merge {mut}", [*pre, Not(m_law)])

    lb, li = Int("m_lb"), Int("m_li")
    pre_l = [lb >= 0, lb <= 24, li >= 0, li <= 24]
    _, l_law = _length_model(lb, li)
    prove("Form 8962 month array length cap", [*pre_l, Not(l_law)])
    _, lm_law = _length_model(lb, li, "drop_cap_12")
    expect_counterexample("Form 8962 month length drop_cap_12", [*pre_l, Not(lm_law)])


def _m(e: int, s: int, a: int) -> dict:
    return dict(enrollmentPremiumsCents=e, slcspCents=s, aptcCents=a)


def form_8962_merge_sync_cases() -> list[dict]:
    m1 = _m(50_000, 60_000, 30_000)
    m2 = _m(40_000, 55_000, 20_000)
    m0 = _m(0, 0, 0)
    m_only_e = _m(10_000, 0, 0)
    m_only_s = _m(0, 10_000, 0)
    m_only_a = _m(0, 0, 10_000)
    cases: list[dict] = [
        dict(base=None, incoming=dict(annual=m1)),
        dict(base=dict(annual=m1), incoming=None),
        dict(base=None, incoming=None),
        # Special allocation / marriage flags on base and incoming
        dict(base=dict(annual=m1, sharedPolicyAllocation=dict(policyNumber="P1")), incoming=dict(annual=m2)),
        dict(base=dict(annual=m1), incoming=dict(annual=m2, sharedPolicyAllocation=dict(policyNumber="P2"))),
        dict(base=dict(annual=m1, sharedPolicyAllocations=[dict(policyNumber="P1")]), incoming=dict(annual=m2)),
        dict(base=dict(annual=m1, sharedPolicyAllocations=[]), incoming=dict(annual=m1)),
        dict(base=dict(annual=m1), incoming=dict(annual=m2, alternativeMarriageCalculation=dict(marriedMonth=6))),
        dict(base=dict(annual=m1, alternativeMarriageYear=True), incoming=dict(annual=m2)),
        # Monthly + Monthly
        dict(base=dict(months=[m1, m0]), incoming=dict(months=[m0, m2])),
        dict(base=dict(months=[m1, m2]), incoming=dict(months=[m1, m2])),
        dict(base=dict(months=[m1]), incoming=dict(months=[m1, m2, m0])),
        dict(base=dict(months=[m1, m2, m0]), incoming=dict(months=[m1])),
        dict(base=dict(months=[m1, m0]), incoming=dict(months=[m2, m0]), distinctFiles=False),
        dict(base=dict(months=[m1, m0]), incoming=dict(months=[m2, m0]), distinctFiles=True),
        dict(base=dict(months=[m_only_e, m_only_s, m_only_a]), incoming=dict(months=[m_only_s, m_only_a, m_only_e]), distinctFiles=True),
        dict(base=dict(months=[m1] * 14), incoming=dict(months=[m1] * 14)),
        dict(base=dict(months=[m0] * 13), incoming=dict(months=[m1] * 13)),
        dict(base=dict(months=[m1, m0]), incoming=dict(months=[m2, m0]), distinctFiles=False, passCallback=False),
        dict(base=dict(months=[m1, m0]), incoming=dict(months=[m2, m0])),
        dict(base=dict(months=[m1, m0]), incoming=dict(months=[m2, m0]), distinctFiles=True, passCallback=False),
        # Monthly vs Annual
        dict(base=dict(months=[m1]), incoming=dict(annual=m2)),
        dict(base=dict(months=[m1]), incoming=dict(annual=m0)),
        dict(base=dict(annual=m1), incoming=dict(months=[m2])),
        dict(base=dict(annual=m1), incoming=dict(months=[m0, m0])),
        dict(base=dict(annual=m1), incoming=dict(months=[m0, m_only_s])),
        # Annual + Annual
        dict(base=dict(annual=m1), incoming=dict(annual=m0)),
        dict(base=dict(annual=m1), incoming=dict(annual=m1)),
        dict(base=dict(annual=m0), incoming=dict(annual=m2)),
        dict(base=dict(annual=m1), incoming=dict(annual=m2)),
        dict(base=dict(annual=m_only_e), incoming=dict(annual=m_only_s)),
        dict(base=dict(annual=m_only_e), incoming=dict(annual=m_only_a)),
        dict(base=dict(annual=m_only_s), incoming=dict(annual=m_only_a)),
        # Partial / empty forms
        dict(base=dict(familySize=2), incoming=dict(months=[m1])),
        dict(base=dict(familySize=2), incoming=dict(annual=m1)),
        dict(base=dict(), incoming=dict(annual=m0)),
        dict(base=dict(familySize=2), incoming=dict(familySize=3)),
        dict(base=dict(months=[m1]), incoming=dict(familySize=2)),
        dict(base=dict(annual=m1), incoming=dict(familySize=2)),
    ]
    return cases


def _is_zero_month(m: dict | None) -> bool:
    return m is None or (m["enrollmentPremiumsCents"] == 0 and m["slcspCents"] == 0 and m["aptcCents"] == 0)


def _same_month(a: dict | None, b: dict | None) -> bool:
    a0 = a or ZERO_MONTH
    b0 = b or ZERO_MONTH
    return (
        a0["enrollmentPremiumsCents"] == b0["enrollmentPremiumsCents"]
        and a0["slcspCents"] == b0["slcspCents"]
        and a0["aptcCents"] == b0["aptcCents"]
    )


def _has_special(form: dict) -> bool:
    return bool(
        form.get("sharedPolicyAllocation")
        or form.get("sharedPolicyAllocations")
        or form.get("alternativeMarriageCalculation")
        or form.get("alternativeMarriageYear")
    )


def _form_8962_merge_core(case: dict) -> dict:
    base = case.get("base")
    incoming = case.get("incoming")
    distinct = bool(case.get("distinctFiles", False))
    cb = case.get("passCallback", True)
    conflicts: list[str] = []

    def emit(msg: str) -> None:
        if cb:
            conflicts.append(msg)

    if not incoming:
        return dict(merged=base, conflicts=conflicts)
    if not base:
        return dict(merged=incoming, conflicts=conflicts)
    if _has_special(base) or _has_special(incoming):
        emit(MSG_SPECIAL)
        return dict(merged=base, conflicts=conflicts)

    if base.get("months") is not None and incoming.get("months") is not None:
        bm = base["months"]
        im = incoming["months"]
        length = concrete_values(_length_model(IntVal(len(bm)), IntVal(len(im)))[0])["length"]
        months: list[dict] = []
        filled = False
        conf_months: list[int] = []
        for i in range(length):
            ex = bm[i] if i < len(bm) else ZERO_MONTH
            nx = im[i] if i < len(im) else ZERO_MONTH
            fields, _ = _month_merge_model(
                IntVal(ex["enrollmentPremiumsCents"]),
                IntVal(ex["slcspCents"]),
                IntVal(ex["aptcCents"]),
                IntVal(nx["enrollmentPremiumsCents"]),
                IntVal(nx["slcspCents"]),
                IntVal(nx["aptcCents"]),
            )
            vals = concrete_values(fields)
            months.append(
                dict(
                    enrollmentPremiumsCents=vals["enrollmentPremiumsCents"],
                    slcspCents=vals["slcspCents"],
                    aptcCents=vals["aptcCents"],
                )
            )
            if vals["filled"]:
                filled = True
            if vals["overlap"]:
                conf_months.append(i + 1)
        if conf_months:
            if not distinct:
                emit(MSG_REPEATED)
                return dict(merged=base, conflicts=conflicts)
            emit(
                f"Form 1095-A policies overlap in month(s) {', '.join(str(m) for m in conf_months)}. "
                "Added columns A and C and used one column B benchmark. Verify the SLCSP, especially for "
                "different states or marriage, and check for corrected or shared policies before filing."
            )
        return dict(merged=({**base, "months": months} if filled else base), conflicts=conflicts)

    if base.get("months") is not None and incoming.get("annual") is not None:
        if not _is_zero_month(incoming["annual"]):
            emit(MSG_MONTHS_VS_ANNUAL)
        return dict(merged=base, conflicts=conflicts)

    if base.get("annual") is not None and incoming.get("months") is not None:
        if any(not _is_zero_month(m) for m in incoming["months"]):
            emit(MSG_ANNUAL_VS_MONTHS)
        return dict(merged=base, conflicts=conflicts)

    if base.get("annual") is not None and incoming.get("annual") is not None:
        if _is_zero_month(incoming["annual"]) or _same_month(base["annual"], incoming["annual"]):
            return dict(merged=base, conflicts=conflicts)
        if _is_zero_month(base["annual"]):
            return dict(merged={**base, "annual": incoming["annual"]}, conflicts=conflicts)
        emit(MSG_ANNUAL_DIFF)
        return dict(merged=base, conflicts=conflicts)

    if base.get("months") is None and incoming.get("months") is not None:
        return dict(merged={**base, "months": incoming["months"]}, conflicts=conflicts)
    if base.get("annual") is None and incoming.get("annual") is not None:
        return dict(merged={**base, "annual": incoming["annual"]}, conflicts=conflicts)
    return dict(merged=base, conflicts=conflicts)


def form_8962_merge_sync_expected(case: dict) -> dict:
    out = _form_8962_merge_core(case)
    m = out["merged"]
    return {**out, "mergedKeys": sorted(m.keys()) if m is not None else []}


def replay_form_8962_merge() -> None:
    replay_bun_cases(
        Path(__file__).with_name("bun_sync_form_8962_merge.js"),
        form_8962_merge_sync_cases(),
        form_8962_merge_sync_expected,
        "form-8962-merge",
    )
