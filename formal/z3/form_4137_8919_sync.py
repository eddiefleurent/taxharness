"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/form-4137-8919.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import OASDI_BASES, ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove


def _eval_owner_4137_8919(
    active,
    has_4137,
    has_8919,
    wage_base,
    w2_b3,
    w2_b7,
    w2_rrta,
    cash,
    reported,
    allocated,
    under20,
    wages8919,
    mode: str,
    mutant: str | None = None,
):
    w2_base = _line_nonneg(_line_nonneg(w2_b3, mode) + _line_nonneg(w2_b7, mode) + _line_nonneg(w2_rrta, mode), mode)
    l1 = _line_nonneg(cash, mode)
    l2 = _line_nonneg(reported, mode)
    l3 = _max0(l1 - l2)
    alloc_l = _line_nonneg(allocated, mode)
    l4 = _line_nonneg(l3 + alloc_l, mode)
    l5 = _line_nonneg(under20, mode)
    l6 = l4 if mutant == "drop_under20" else _max0(l4 - l5)
    w8919_l6 = _line_nonneg(wages8919, mode)

    l8_4 = w2_base
    l9_4 = _max0(wage_base - l8_4)
    l10_4 = If(has_4137, l6 if mutant == "drop_ss_cap" else _min2(l6, l9_4), IntVal(0))
    l11_4 = _round_nonneg(l10_4 * 62, 1000, mode)
    l12_4 = _round_nonneg(l6 * 145, 10000, mode)
    l13_4 = l11_4 + l12_4

    l8_8 = w2_base if mutant == "skip_4137_in_8919_base" else _line_nonneg(w2_base + l10_4, mode)
    l9_8 = _max0(wage_base - l8_8)
    l10_8 = If(has_8919, w8919_l6 if mutant == "drop_ss_cap" else _min2(w8919_l6, l9_8), IntVal(0))
    l11_8 = _round_nonneg(l10_8 * 62, 1000, mode)
    l12_8 = _round_nonneg(w8919_l6 * 145, 10000, mode)
    l13_8 = l11_8 + l12_8

    inc4 = If(And(active, has_4137), l4, IntVal(0))
    inc8 = If(And(active, has_8919), w8919_l6, IntVal(0))
    return dict(
        l1=If(And(active, has_4137), l1, IntVal(0)),
        l2=If(And(active, has_4137), l2, IntVal(0)),
        l3=If(And(active, has_4137), l3, IntVal(0)),
        l4=inc4,
        l5=If(And(active, has_4137), l5, IntVal(0)),
        l6=If(And(active, has_4137), l6, IntVal(0)),
        l8_4=If(And(active, has_4137), l8_4, IntVal(0)),
        l9_4=If(And(active, has_4137), l9_4, IntVal(0)),
        l10_4=If(And(active, has_4137), l10_4, IntVal(0)),
        l11_4=If(And(active, has_4137), l11_4, IntVal(0)),
        l12_4=If(And(active, has_4137), l12_4, IntVal(0)),
        l13_4=If(And(active, has_4137), l13_4, IntVal(0)),
        w6_8=inc8,
        l8_8=If(And(active, has_8919), l8_8, IntVal(0)),
        l9_8=If(And(active, has_8919), l9_8, IntVal(0)),
        l10_8=If(And(active, has_8919), l10_8, IntVal(0)),
        l11_8=If(And(active, has_8919), l11_8, IntVal(0)),
        l12_8=If(And(active, has_8919), l12_8, IntVal(0)),
        l13_8=If(And(active, has_8919), l13_8, IntVal(0)),
        income=inc4 + inc8,
        w2Base=w2_base,
    )


def form_4137_8919_full_model(
    is_joint,
    wage_base_raw,
    has_4137,
    has_8919,
    has_spouse_signal,
    pw_b3, pw_b7, pw_rrta,
    sw_b3, sw_b7, sw_rrta,
    p_cash, p_rep, p_alloc, p_u20, p_w8919,
    s_cash, s_rep, s_alloc, s_u20, s_w8919,
    p_entries, p_named_entries, s_entries, s_named_entries,
    mode: str,
    mutant: str | None = None,
):
    wb = _line_nonneg(wage_base_raw, mode)
    any_form = Or(has_4137, has_8919)
    sp_present = has_spouse_signal if mutant == "drop_nonjoint_spouse_gate" else And(is_joint, has_spouse_signal)
    owner_count = If(sp_present, IntVal(2), IntVal(1))

    p = _eval_owner_4137_8919(
        BoolVal(True), has_4137, has_8919, wb, pw_b3, pw_b7, pw_rrta, p_cash, p_rep, p_alloc, p_u20, p_w8919, mode, mutant=mutant,
    )
    s = _eval_owner_4137_8919(
        sp_present, has_4137, has_8919, wb, sw_b3, sw_b7, sw_rrta, s_cash, s_rep, s_alloc, s_u20, s_w8919, mode, mutant=mutant,
    )

    tips_income = _line_nonneg(p["income"] + s["income"], mode)
    f4_total = _line_nonneg(p["l13_4"] + s["l13_4"], mode)
    f4_ss = _line_nonneg(p["l11_4"] + s["l11_4"], mode)
    f4_med = _line_nonneg(p["l12_4"] + s["l12_4"], mode)
    f4_med_tips = _line_nonneg(p["l6"] + s["l6"], mode)
    f4_unrep = _line_nonneg(p["l4"] + s["l4"], mode)

    f8_total = _line_nonneg(p["l13_8"] + s["l13_8"], mode)
    f8_ss = _line_nonneg(p["l11_8"] + s["l11_8"], mode)
    f8_med = _line_nonneg(p["l12_8"] + s["l12_8"], mode)
    f8_wages = _line_nonneg(p["w6_8"] + s["w6_8"], mode)
    f8_ss_wages = _line_nonneg(p["l10_8"] + s["l10_8"], mode)

    entry_count = If(has_8919, p_entries + If(sp_present, s_entries, IntVal(0)), IntVal(0))
    named_count = If(has_8919, p_named_entries + If(sp_present, s_named_entries, IntVal(0)), IntVal(0))

    fields = dict(
        tipsIncomeCents=tips_income,
        hasForm4137=has_4137,
        hasForm8919=has_8919,
        owners4137Count=If(has_4137, owner_count, IntVal(0)),
        owners8919Count=If(has_8919, owner_count, IntVal(0)),
        f4TotalTaxCents=If(has_4137, f4_total, IntVal(0)),
        f4SsTaxCents=If(has_4137, f4_ss, IntVal(0)),
        f4MedicareTaxCents=If(has_4137, f4_med, IntVal(0)),
        f4MedicareTipsCents=If(has_4137, f4_med_tips, IntVal(0)),
        f4UnreportedIncomeCents=If(has_4137, f4_unrep, IntVal(0)),
        f4PrimaryLine3=p["l3"],
        f4PrimaryLine6=p["l6"],
        f4PrimaryLine9=p["l9_4"],
        f4PrimaryLine10=p["l10_4"],
        f4SpouseLine10=s["l10_4"],
        f8TotalTaxCents=If(has_8919, f8_total, IntVal(0)),
        f8SsTaxCents=If(has_8919, f8_ss, IntVal(0)),
        f8MedicareTaxCents=If(has_8919, f8_med, IntVal(0)),
        f8TotalWagesCents=If(has_8919, f8_wages, IntVal(0)),
        f8SsTaxableWagesCents=If(has_8919, f8_ss_wages, IntVal(0)),
        f8PrimaryLine8=p["l8_8"],
        f8PrimaryLine9=p["l9_8"],
        f8PrimaryLine10=p["l10_8"],
        f8SpouseLine10=s["l10_8"],
        f8EntryCount=entry_count,
        f8NamedEntryCount=named_count,
        byOwnerPrimary=If(any_form, p["l10_4"] + p["l10_8"], IntVal(0)),
        byOwnerSpouse=If(any_form, s["l10_4"] + s["l10_8"], IntVal(0)),
    )

    law = And(
        Implies(Not(any_form), And(tips_income == 0, fields["byOwnerPrimary"] == 0, fields["byOwnerSpouse"] == 0)),
        Implies(Not(is_joint), And(fields["f4SpouseLine10"] == 0, fields["f8SpouseLine10"] == 0, fields["byOwnerSpouse"] == 0)),
        p["l10_4"] >= 0,
        p["l10_8"] >= 0,
        p["l10_4"] + p["l10_8"] <= _max0(wb - p["w2Base"]),
        s["l10_4"] + s["l10_8"] <= _max0(wb - s["w2Base"]),
        Implies(has_4137, p["l6"] <= p["l4"] - If(p["l4"] >= p["l5"], p["l5"], p["l4"])),
        fields["byOwnerPrimary"] == p["l10_4"] + p["l10_8"],
        fields["byOwnerSpouse"] == s["l10_4"] + s["l10_8"],
    )
    return fields, law


def prove_form_4137_8919_sync() -> None:
    iv = Ints("t_pb3 t_pb7 t_prr t_sb3 t_sb7 t_srr t_pc t_pr t_pa t_pu t_pw t_sc t_sr t_sa t_su t_sw")
    bv = [Bool(f"t_b{k}") for k in range(4)]
    dom = [And(x >= 0, x <= 25_000_000) for x in iv]
    for mode in ROUNDING_MODES:
        args = (
            bv[0], IntVal(OASDI_BASES[2025]), bv[1], bv[2], bv[3],
            *iv, IntVal(1), IntVal(1), IntVal(1), IntVal(0), mode,
        )
        _, law = form_4137_8919_full_model(*args)
        prove(f"form-4137-8919 full {mode}", [*dom, Not(law)])
        for mut in ("skip_4137_in_8919_base", "drop_under20", "drop_ss_cap", "drop_nonjoint_spouse_gate"):
            _, bad = form_4137_8919_full_model(*args, mutant=mut)
            expect_counterexample(f"form-4137-8919 full {mode} {mut}", [*dom, Not(bad)])


def form_4137_8919_sync_cases() -> list[dict]:
    base = [
        # Neither form
        {"year": 2025, "status": "single"},
        # Form 4137 singleton only: each of the 4 fields > 0 independently + 1-cent + zero singleton
        {"year": 2025, "status": "single", "f4137": {"cash": 1, "rep": 0, "u20": 0, "alloc": 0}},
        {"year": 2025, "status": "single", "f4137": {"cash": 100_000, "rep": 0, "u20": 0, "alloc": 0}},
        {"year": 2025, "status": "single", "f4137": {"cash": 0, "rep": 50_000, "u20": 0, "alloc": 0}},
        {"year": 2025, "status": "single", "f4137": {"cash": 0, "rep": 0, "u20": 10_000, "alloc": 0}},
        {"year": 2025, "status": "single", "f4137": {"cash": 0, "rep": 0, "u20": 0, "alloc": 25_000}},
        {"year": 2025, "status": "single", "f4137": {"cash": 0, "rep": 0, "u20": 0, "alloc": 0}},
        # Form 4137 singleton + employers array combined, cash < rep, line4 < u20, rounding half-dollar
        {
            "year": 2025, "status": "single",
            "w2s": [
                {"owner": "primary", "b3": 17_000_000, "b7": 200_000, "rrta": 100_000},
                {"owner": "primary", "b3": 50_000},
            ],
            "f4137": {
                "owner": "primary", "cash": 300_050, "rep": 100_000, "u20": 50_050, "alloc": 100_000,
                "employers": [{"owner": "primary", "cash": 200_000, "rep": 50_000, "u20": 10_000, "alloc": 20_000}],
            },
        },
        {
            "year": 2025, "status": "single",
            "f4137": {"cash": 100_000, "rep": 300_000, "u20": 200_000, "alloc": 50_000},
        },
        # Form 8919 only: singleton (with/without name, missing reasonCode, missing totalWagesCents), employers vs entries
        {"year": 2025, "status": "single", "f8919": {"wages": 500_000, "code": "G", "name": "Acme"}},
        {"year": 2025, "status": "single", "f8919": {"wages": 500_000, "code": "H"}},
        {"year": 2025, "status": "single", "f8919": {"wages": 500_000}},
        {"year": 2025, "status": "single", "f8919": {"code": "G"}},
        {
            "year": 2025, "status": "single",
            "f8919": {
                "employers": [{"owner": "primary", "wages": 400_050, "code": "A", "name": "Emp1"}],
                "entries": [{"owner": "primary", "wages": 999_000, "code": "C"}],
            },
        },
        {
            "year": 2025, "status": "single",
            "f8919": {
                "employers": [],
                "entries": [{"owner": "primary", "wages": 300_000, "code": "C", "name": "Entry1"}],
            },
        },
        # Both forms coordinating OASDI cap (w2 + 4137 consumes cap before 8919)
        {
            "year": 2025, "status": "single",
            "w2s": [{"owner": "primary", "b3": 17_200_000, "b7": 100_000, "rrta": 50_000}],
            "f4137": {"cash": 300_000, "rep": 50_000, "u20": 10_000, "alloc": 20_000},
            "f8919": {"wages": 400_000, "code": "G", "name": "Co"},
        },
        # W-2 already exceeds OASDI cap
        {
            "year": 2025, "status": "single",
            "w2s": [{"owner": "primary", "b3": 18_000_000}],
            "f4137": {"cash": 200_000, "rep": 0, "u20": 0, "alloc": 0},
            "f8919": {"wages": 200_000, "code": "G"},
        },
        # Non-joint with spouse entries (ignored / non-joint gate)
        {
            "year": 2025, "status": "single",
            "f4137": {"owner": "spouse", "cash": 200_000, "rep": 0, "u20": 0, "alloc": 0},
            "f8919": {"owner": "spouse", "wages": 300_000, "code": "G"},
        },
        # MFJ without any spouse entries (1 owner only)
        {
            "year": 2025, "status": "mfj",
            "f4137": {"owner": "primary", "cash": 200_000, "rep": 0, "u20": 0, "alloc": 0},
            "f8919": {"owner": "primary", "wages": 300_000, "code": "G"},
        },
        # MFJ with spouse signal in EACH of the 5 distinct ownersPresent branches!
        {
            "year": 2025, "status": "mfj",
            "w2s": [{"owner": "spouse", "b3": 17_500_000}],
            "f4137": {"employers": [{"owner": "spouse", "cash": 200_000, "rep": 0, "u20": 0, "alloc": 0}]},
        },
        {
            "year": 2025, "status": "mfj",
            "f4137": {"owner": "spouse", "cash": 150_000, "rep": 20_000, "u20": 0, "alloc": 0},
        },
        {
            "year": 2025, "status": "mfj",
            "f8919": {"employers": [{"owner": "spouse", "wages": 250_000, "code": "A", "name": "SpEmp"}]},
        },
        {
            "year": 2025, "status": "mfj",
            "f8919": {"entries": [{"owner": "spouse", "wages": 180_000, "code": "H"}]},
        },
        {
            "year": 2025, "status": "mfj",
            "w2s": [{"owner": "primary", "b3": 17_400_000}, {"owner": "spouse", "b3": 17_300_000}],
            "f4137": {"owner": "primary", "cash": 200_000, "rep": 0, "u20": 0, "alloc": 0},
            "f8919": {"owner": "spouse", "wages": 400_000, "code": "G", "name": "SpCo"},
        },
    ]
    return [{"mode": mode, **r} for mode in ROUNDING_MODES for r in base]


def _owner(x) -> str:
    return "spouse" if x == "spouse" else "primary"


def _collect_4137(f4, owner: str):
    if not f4:
        return (0, 0, 0, 0)
    rows = [e for e in (f4.get("employers") or []) if _owner(e.get("owner")) == owner]
    c, r, u, a = f4.get("cash", 0), f4.get("rep", 0), f4.get("u20", 0), f4.get("alloc", 0)
    if (c + r + u + a) > 0 and _owner(f4.get("owner")) == owner:
        rows.append({"cash": c, "rep": r, "u20": u, "alloc": a})
    return (
        sum(x.get("cash", 0) for x in rows),
        sum(x.get("rep", 0) for x in rows),
        sum(x.get("alloc", 0) for x in rows),
        sum(x.get("u20", 0) for x in rows),
    )


def _collect_8919(f8, owner: str):
    if not f8:
        return (0, 0, 0)
    emps = f8.get("employers")
    arr = emps if emps else (f8.get("entries") or [])
    rows = [e for e in arr if _owner(e.get("owner")) == owner]
    if "wages" in f8 and "code" in f8 and _owner(f8.get("owner")) == owner:
        rows.append({"wages": f8["wages"], "code": f8["code"], "name": f8.get("name")})
    return (
        sum(x["wages"] for x in rows),
        len(rows),
        sum(1 for x in rows if x.get("name")),
    )


def form_4137_8919_sync_expected(case: dict) -> dict:
    f4 = case.get("f4137")
    f8 = case.get("f8919")
    w2s = case.get("w2s") or []
    is_joint = case["status"] == "mfj"
    has_sp = bool(
        (f4 and any(_owner(e.get("owner")) == "spouse" for e in (f4.get("employers") or [])))
        or (f4 and _owner(f4.get("owner")) == "spouse")
        or (f8 and any(_owner(e.get("owner")) == "spouse" for e in (f8.get("employers") or [])))
        or (f8 and any(_owner(e.get("owner")) == "spouse" for e in (f8.get("entries") or [])))
        or (f8 and _owner(f8.get("owner")) == "spouse")
    )

    def _w2_sum(owner: str, key: str) -> int:
        return sum(w.get(key, 0) for w in w2s if _owner(w.get("owner")) == owner)

    pc, pr, pa, pu = _collect_4137(f4, "primary")
    sc, sr, sa, su = _collect_4137(f4, "spouse")
    pw8, pe_cnt, pe_named = _collect_8919(f8, "primary")
    sw8, se_cnt, se_named = _collect_8919(f8, "spouse")

    fields, _ = form_4137_8919_full_model(
        BoolVal(is_joint),
        IntVal(OASDI_BASES[case["year"]]),
        BoolVal(f4 is not None),
        BoolVal(f8 is not None),
        BoolVal(has_sp),
        IntVal(_w2_sum("primary", "b3")), IntVal(_w2_sum("primary", "b7")), IntVal(_w2_sum("primary", "rrta")),
        IntVal(_w2_sum("spouse", "b3")), IntVal(_w2_sum("spouse", "b7")), IntVal(_w2_sum("spouse", "rrta")),
        IntVal(pc), IntVal(pr), IntVal(pa), IntVal(pu), IntVal(pw8),
        IntVal(sc), IntVal(sr), IntVal(sa), IntVal(su), IntVal(sw8),
        IntVal(pe_cnt), IntVal(pe_named), IntVal(se_cnt), IntVal(se_named),
        case["mode"],
    )
    v = concrete_values(fields)
    v["hasForm4137"] = bool(v["hasForm4137"])
    v["hasForm8919"] = bool(v["hasForm8919"])
    return v
