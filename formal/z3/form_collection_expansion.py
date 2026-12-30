"""Z3 proofs and Bun sync replay for src/tax/form-collection-expansion.ts."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not, Or

from common import CheckError, ROOT, expect_counterexample, prove

DEBT_LIMIT_DEFAULT = 75_000_000
DEBT_LIMIT_MFS = 37_500_000
ILLNESS_NONE, ILLNESS_TERMINAL, ILLNESS_CHRONIC = 0, 1, 2
_ILLNESS_NAMES = {0: "none", 1: "terminally_ill", 2: "chronically_ill"}
_ILLNESS_CODES = {v: k for k, v in _ILLNESS_NAMES.items()}


def _z3_sum(vals):
    return sum(vals, IntVal(0))


def _fold_1098_model(
    b1s, b6s, b2s, b5s, b10s, is_mfs, has_sch_a, lump_sum,
    ent_int, ent_bal, has_pre, pre_bal, has_post, post_bal, ent_pmi, ent_tax, mutant=None,
):
    n = len(b1s)
    if n == 0:
        return dict(
            present=has_sch_a, filled=BoolVal(False),
            mortgageInterestCents=ent_int, mortgageAverageBalanceCents=ent_bal,
            mortgageInsurancePremiumsCents=ent_pmi, realEstateTaxesCents=ent_tax,
            warnLimit=BoolVal(False), warnBalanceNote=BoolVal(False), warnMismatch=BoolVal(False),
        ), BoolVal(True)
    m_int = _z3_sum(b1s) if mutant == "drop_points" else _z3_sum(b1s) + _z3_sum(b6s)
    b2 = _z3_sum(b2s)
    b5 = _z3_sum(b5s)
    ptax = _z3_sum(b10s)
    has_totals = Or(m_int > 0, b2 > 0, b5 > 0, ptax > 0)
    limit = IntVal(DEBT_LIMIT_MFS) if is_mfs else IntVal(DEBT_LIMIT_DEFAULT)
    bal_note = And(has_totals, Or(BoolVal(n > 1), b2 >= limit if mutant == "limit_ge" else b2 > limit))
    lump_preserve = And(has_totals, Not(has_sch_a), lump_sum > 0)
    has_split = Or(has_pre, has_post)
    cur_bal = If(has_split, pre_bal + post_bal, ent_bal)
    disagrees = Or(
        And(ent_int > 0, ent_int != m_int),
        And(ent_tax > 0, ptax > 0, ent_tax != ptax),
        And(ent_pmi > 0, ent_pmi != b5),
        And(cur_bal > 0, cur_bal != b2),
    )
    can_fill = And(has_totals, Not(lump_preserve))
    f_int = And(can_fill, ent_int == 0, m_int > 0)
    f_bal = And(can_fill, cur_bal == 0, BoolVal(True) if mutant == "ignore_split_balance" else Not(has_split), b2 > 0)
    f_pmi = And(can_fill, ent_pmi == 0, b5 > 0)
    f_tax = And(can_fill, ent_tax == 0, ptax > 0)
    any_fill = Or(f_int, f_bal, f_pmi, f_tax)
    out_int = If(f_int, m_int, ent_int)
    out_bal = If(f_bal, b2, ent_bal)
    out_pmi = If(f_pmi, b5, ent_pmi)
    out_tax = If(f_tax, ptax, ent_tax)
    out_present = Or(has_sch_a, any_fill)
    warn_mismatch = If(lump_preserve, BoolVal(True), And(can_fill, disagrees))
    fields = dict(
        present=out_present, filled=any_fill,
        mortgageInterestCents=out_int, mortgageAverageBalanceCents=out_bal,
        mortgageInsurancePremiumsCents=out_pmi, realEstateTaxesCents=out_tax,
        warnLimit=has_totals, warnBalanceNote=bal_note, warnMismatch=warn_mismatch,
    )
    law = And(
        Implies(Not(has_totals), And(Not(any_fill), Not(warn_mismatch), out_present == has_sch_a)),
        Implies(lump_preserve, And(Not(out_present), warn_mismatch, Not(any_fill))),
        Implies(ent_int > 0, out_int == ent_int),
        Implies(ent_bal > 0, out_bal == ent_bal),
        Implies(ent_pmi > 0, out_pmi == ent_pmi),
        Implies(ent_tax > 0, out_tax == ent_tax),
        Implies(And(can_fill, ptax == 0, ent_int == 0, ent_pmi == 0, cur_bal == 0), Not(warn_mismatch)),
        Implies(has_split, Not(f_bal)),
        Implies(And(can_fill, ent_int == 0, m_int > 0), out_int == _z3_sum(b1s) + _z3_sum(b6s)),
        Implies(And(can_fill, Not(has_split), ent_bal == 0, b2 > 0), out_bal == b2),
        Implies(And(can_fill, ent_pmi == 0, b5 > 0), out_pmi == b5),
        Implies(And(can_fill, ent_tax == 0, ptax > 0), out_tax == ptax),
        Implies(And(has_totals, has_sch_a, ent_int == m_int, ent_tax == ptax, ent_pmi == b5, cur_bal == b2), And(Not(warn_mismatch), Not(any_fill))),
        Implies(And(has_totals, BoolVal(n == 1), b2 == limit), Not(bal_note)),
        Implies(And(has_totals, Or(BoolVal(n > 1), b2 > limit)), bal_note),
    )
    return fields, law


def _fold_iso_model(bargains, incompletes, explicit_iso, mutant=None):
    if not bargains:
        return dict(
            isoBargainElementCents=explicit_iso,
            warnIncomplete=BoolVal(False), warnMismatch=BoolVal(False),
        ), BoolVal(True)
    iso_sum = _z3_sum(bargains)
    warn_inc = Or(*incompletes)
    out_iso = iso_sum if mutant == "overwrite_explicit" else If(explicit_iso == 0, iso_sum, explicit_iso)
    warn_mis = And(explicit_iso != 0, explicit_iso != iso_sum)
    fields = dict(isoBargainElementCents=out_iso, warnIncomplete=warn_inc, warnMismatch=warn_mis)
    law = And(
        Implies(explicit_iso == 0, And(out_iso == iso_sum, Not(warn_mis))),
        Implies(explicit_iso > 0, out_iso == explicit_iso),
        Implies(And(explicit_iso > 0, explicit_iso != iso_sum), warn_mis),
        Implies(And(explicit_iso > 0, explicit_iso == iso_sum), Not(warn_mis)),
    )
    return fields, law


def _fold_1099c_model(
    amounts, interests, liables, is_bankruptcies, fmvs, has_f982, ent_debt,
    b_t11, b_ins, b_farm, b_real, b_res, b_stu, mutant=None,
):
    if not amounts:
        return dict(
            present=has_f982, filled=BoolVal(False), canceledDebtCents=ent_debt, title11Bankruptcy=b_t11,
            warnNonrecourse=BoolVal(False), warnRecourse=BoolVal(False), warnBox3=BoolVal(False),
            warnMixed=BoolVal(False), warnMismatch=BoolVal(False), warnInsolvency=BoolVal(False),
        ), BoolVal(True)
    is_nr = [And(Not(li), fmv > 0) for li, fmv in zip(liables, fmvs, strict=True)]
    is_rec = [And(li, fmv > 0) for li, fmv in zip(liables, fmvs, strict=True)]
    is_cod = [Not(nr) for nr in is_nr]
    warn_nr = Or(*is_nr)
    warn_rec = Or(*is_rec)
    has_explicit_debt = And(has_f982, ent_debt != 0)
    has_box3 = Or(*[And(cod, b3 > 0) for cod, b3 in zip(is_cod, interests, strict=True)])
    debt_sum = _z3_sum(amounts) if mutant == "include_nonrecourse" else _z3_sum(
        [If(cod, amt, IntVal(0)) for cod, amt in zip(is_cod, amounts, strict=True)]
    )
    interest_unadjusted = Not(has_explicit_debt) if mutant == "autofill_hides_box3" else Or(
        Not(has_explicit_debt), ent_debt == debt_sum
    )
    warn_box3 = And(interest_unadjusted, has_box3)
    has_bk = Or(*[And(cod, bk) for cod, bk in zip(is_cod, is_bankruptcies, strict=True)])
    all_bk = And(*[Implies(cod, bk) for cod, bk in zip(is_cod, is_bankruptcies, strict=True)])
    warn_mixed = And(has_bk, Not(all_bk))
    base_excl = Or(b_t11, b_ins, b_farm, b_real, b_res, b_stu)
    fill = And(Not(has_explicit_debt), debt_sum > 0)
    new_t11 = Or(b_t11, all_bk if mutant == "ignore_base_excl" else And(Not(base_excl), all_bk))
    out_present = Or(has_f982, fill)
    out_debt = If(fill, debt_sum, ent_debt)
    out_t11 = If(fill, new_t11, b_t11)
    warn_mis = And(has_explicit_debt, ent_debt != debt_sum)
    out_excl = Or(out_t11, b_ins, b_farm, b_real, b_res, b_stu)
    warn_insolv = And(out_present, out_debt > 0, Not(out_excl))
    fields = dict(
        present=out_present, filled=fill, canceledDebtCents=out_debt, title11Bankruptcy=out_t11,
        warnNonrecourse=warn_nr, warnRecourse=warn_rec, warnBox3=warn_box3,
        warnMixed=warn_mixed, warnMismatch=warn_mis, warnInsolvency=warn_insolv,
    )
    law = And(
        Implies(And(*is_nr), And(debt_sum == 0, warn_nr, Not(warn_rec), Not(warn_box3), Not(warn_mixed))),
        Implies(And(*is_nr, Not(has_f982)), And(Not(out_present), Not(fill), Not(warn_insolv))),
        Implies(warn_rec, Or(*is_rec)),
        Implies(And(has_box3, Or(Not(has_explicit_debt), ent_debt == debt_sum)), warn_box3),
        Implies(And(has_explicit_debt, ent_debt != debt_sum), Not(warn_box3)),
        Implies(And(has_bk, Not(all_bk)), And(warn_mixed, Implies(And(fill, Not(b_t11)), Not(out_t11)))),
        Implies(And(fill, base_excl, Not(b_t11)), Not(out_t11)),
        Implies(And(fill, Not(base_excl), all_bk), And(out_t11, Not(warn_insolv))),
        Implies(And(has_f982, ent_debt > 0), And(out_debt == ent_debt, out_t11 == b_t11, Not(fill), warn_mis == (ent_debt != debt_sum))),
        Implies(And(Not(has_f982), debt_sum > 0, Not(all_bk)), warn_insolv),
        Implies(And(Not(has_f982), debt_sum == 0), And(Not(out_present), Not(fill), Not(warn_insolv))),
    )
    return fields, law


def _fold_1099ltc_model(
    b1s, b2s, quals, terms, chrons, pdiems, reimbs,
    has_adb, ent_gross, has_ent_gltc, ent_gltc, has_ent_qltc, ent_qltc, has_ent_adb, ent_adb,
    base_illness, base_per_diem, base_rcvd, mutant=None,
):
    if not b1s:
        return dict(
            present=has_adb, filled=BoolVal(False), grossBenefitsReceivedCents=ent_gross,
            grossLtcPaymentsCents=ent_gltc, qualifiedLtcPaymentsCents=ent_qltc,
            acceleratedDeathBenefitsCents=ent_adb, illnessStatus=base_illness,
            isPerDiem=base_per_diem, form1099LtcReceived=base_rcvd,
            warnNonqual=BoolVal(False), warnMixedIllness=BoolVal(False),
            warnMixedPay=BoolVal(False), warnMismatch=BoolVal(False),
        ), BoolVal(True)
    gltc = _z3_sum(b1s)
    qltc = _z3_sum([If(q, b1, IntVal(0)) for b1, q in zip(b1s, quals, strict=True)])
    adb_sum = _z3_sum(b2s)
    gross = gltc if mutant == "drop_adb_box2" else gltc + adb_sum
    has_nonqual = Or(*[And(b1 > 0, Not(q)) for b1, q in zip(b1s, quals, strict=True)])
    complete_override = And(
        has_adb,
        ent_gross > 0,
        has_ent_gltc,
        has_ent_qltc,
        has_ent_adb,
        ent_qltc <= ent_gltc,
        ent_qltc + ent_adb == ent_gross,
    )
    warn_nonqual = has_nonqual if mutant == "always_warn_nonqual" else And(has_nonqual, Not(complete_override))
    has_term = Or(*terms)
    has_chron = Or(*chrons)
    all_term_only = And(*[And(t, Not(c)) for t, c in zip(terms, chrons, strict=True)])
    all_chron_only = And(*[And(c, Not(t)) for t, c in zip(terms, chrons, strict=True)])
    ill = If(
        all_term_only, IntVal(ILLNESS_TERMINAL),
        If(all_chron_only, IntVal(ILLNESS_CHRONIC), IntVal(ILLNESS_NONE)),
    )
    warn_mix_ill = And(Not(all_term_only), Not(all_chron_only), Or(has_term, has_chron))
    has_pd = Or(*pdiems)
    has_re = Or(*reimbs)
    warn_mix_pay = And(has_pd, has_re)
    is_pd = has_pd if mutant == "ignore_reimbursed" else And(has_pd, Not(has_re))
    has_amounts = And(
        has_adb,
        Or(ent_gross > 0, And(has_ent_gltc, ent_gltc > 0), And(has_ent_qltc, ent_qltc > 0), And(has_ent_adb, ent_adb > 0)),
    )
    bd_dis = Or(
        And(has_ent_gltc, ent_gltc != gltc),
        And(has_ent_qltc, ent_qltc != qltc),
        And(has_ent_adb, ent_adb != adb_sum),
    )
    warn_mis = And(has_amounts, Or(ent_gross != gross, bd_dis))
    fill = And(Not(has_amounts), gross > 0)
    out_present = Or(has_adb, fill)
    out_gross = If(fill, gross, ent_gross)
    out_gltc = If(fill, gltc, ent_gltc)
    out_qltc = If(fill, qltc, ent_qltc)
    out_adb = If(fill, adb_sum, ent_adb)
    out_ill = If(fill, If(base_illness != ILLNESS_NONE, base_illness, ill), base_illness)
    out_pd = If(fill, Or(base_per_diem, is_pd), base_per_diem)
    out_rcvd = If(fill, BoolVal(True), base_rcvd)
    fields = dict(
        present=out_present, filled=fill, grossBenefitsReceivedCents=out_gross,
        grossLtcPaymentsCents=out_gltc, qualifiedLtcPaymentsCents=out_qltc,
        acceleratedDeathBenefitsCents=out_adb, illnessStatus=out_ill,
        isPerDiem=out_pd, form1099LtcReceived=out_rcvd,
        warnNonqual=warn_nonqual, warnMixedIllness=warn_mix_ill,
        warnMixedPay=warn_mix_pay, warnMismatch=warn_mis,
    )
    law = And(
        qltc <= gltc,
        Implies(fill, And(out_gross == gltc + adb_sum, out_rcvd)),
        Implies(has_amounts, And(out_gross == ent_gross, out_gltc == ent_gltc, out_qltc == ent_qltc, out_adb == ent_adb, out_ill == base_illness, out_pd == base_per_diem, out_rcvd == base_rcvd, Not(fill))),
        Implies(And(has_amounts, ent_gross == gross, Not(bd_dis)), Not(warn_mis)),
        Implies(And(Not(has_amounts), gross == 0), And(Not(fill), out_present == has_adb)),
        Implies(And(fill, base_illness != ILLNESS_NONE), out_ill == base_illness),
        Implies(And(fill, all_term_only, base_illness == ILLNESS_NONE), out_ill == ILLNESS_TERMINAL),
        Implies(And(fill, all_chron_only, base_illness == ILLNESS_NONE), out_ill == ILLNESS_CHRONIC),
        Implies(And(fill, warn_mix_ill, base_illness == ILLNESS_NONE), out_ill == ILLNESS_NONE),
        Implies(warn_mix_pay, Not(is_pd)),
        Implies(And(has_nonqual, complete_override), And(Not(warn_nonqual), warn_mis)),
        Implies(And(has_nonqual, Not(complete_override)), warn_nonqual),
    )
    return fields, law


def prove_form_collection_expansion() -> None:
    # 1. foldForm1098s (2 records across non-MFS and MFS debt limits)
    b1a, b1b, b6a, b6b, b2a, b2b, b5a, b5b, b10a, b10b = [Int(f"f98_{k}") for k in range(10)]
    lump, ei, eb, pre, post, epmi, etax = [Int(f"f98e_{k}") for k in range(7)]
    hsa, hpre, hpost = Bool("f98_hsa"), Bool("f98_hpre"), Bool("f98_hpost")
    dom98 = [
        *[And(v >= 0, v <= 100_000_000) for v in (b1a, b1b, b6a, b6b, b2a, b2b, b5a, b5b, b10a, b10b, lump, ei, eb, pre, post, epmi, etax)],
        Implies(Not(hsa), And(ei == 0, eb == 0, Not(hpre), pre == 0, Not(hpost), post == 0, epmi == 0, etax == 0)),
    ]
    for is_mfs in (False, True):
        lbl = "mfs" if is_mfs else "single"
        _, law = _fold_1098_model([b1a, b1b], [b6a, b6b], [b2a, b2b], [b5a, b5b], [b10a, b10b], is_mfs, hsa, lump, ei, eb, hpre, pre, hpost, post, epmi, etax)
        prove(f"form-collection foldForm1098s ({lbl})", [*dom98, Not(law)])
        _, law1 = _fold_1098_model([b1a], [b6a], [b2a], [b5a], [b10a], is_mfs, hsa, lump, ei, eb, hpre, pre, hpost, post, epmi, etax)
        prove(f"form-collection foldForm1098s single-record ({lbl})", [*dom98, Not(law1)])
        for m in ("drop_points", "ignore_split_balance"):
            _, bad = _fold_1098_model([b1a, b1b], [b6a, b6b], [b2a, b2b], [b5a, b5b], [b10a, b10b], is_mfs, hsa, lump, ei, eb, hpre, pre, hpost, post, epmi, etax, mutant=m)
            expect_counterexample(f"form-collection foldForm1098s {m} ({lbl})", [*dom98, Not(bad)])
        _, bad_lim = _fold_1098_model([b1a], [b6a], [b2a], [b5a], [b10a], is_mfs, hsa, lump, ei, eb, hpre, pre, hpost, post, epmi, etax, mutant="limit_ge")
        expect_counterexample(f"form-collection foldForm1098s limit_ge ({lbl})", [*dom98, Not(bad_lim)])

    # 2. foldIsoExercises
    i1, i2, eiso = Int("iso_1"), Int("iso_2"), Int("iso_e")
    inc1, inc2 = Bool("iso_inc1"), Bool("iso_inc2")
    dom_iso = [And(v >= 0, v <= 50_000_000) for v in (i1, i2, eiso)]
    _, law_iso = _fold_iso_model([i1, i2], [inc1, inc2], eiso)
    prove("form-collection foldIsoExercises", [*dom_iso, Not(law_iso)])
    _, bad_iso = _fold_iso_model([i1, i2], [inc1, inc2], eiso, mutant="overwrite_explicit")
    expect_counterexample("form-collection foldIsoExercises overwrite_explicit", [*dom_iso, Not(bad_iso)])

    # 3. foldForm1099Cs + hasForm982Exclusion
    c1, c2, ec = Int("c99_1"), Int("c99_2"), Int("c99_e")
    b3_1, b3_2, fmv1, fmv2 = Int("c99_b3_1"), Int("c99_b3_2"), Int("c99_fmv1"), Int("c99_fmv2")
    li1, li2, bk1, bk2, hf982 = Bool("c99_li1"), Bool("c99_li2"), Bool("c99_bk1"), Bool("c99_bk2"), Bool("c99_h")
    bt11, bins, bfarm, breal, bres, bstu = [Bool(f"c99_x{k}") for k in range(6)]
    dom_c = [
        *[And(v >= 0, v <= 50_000_000) for v in (c1, c2, ec, b3_1, b3_2, fmv1, fmv2)],
        Implies(Not(hf982), And(ec == 0, Not(bt11), Not(bins), Not(bfarm), Not(breal), Not(bres), Not(bstu))),
    ]
    _, law_c = _fold_1099c_model(
        [c1, c2], [b3_1, b3_2], [li1, li2], [bk1, bk2], [fmv1, fmv2], hf982, ec, bt11, bins, bfarm, breal, bres, bstu,
    )
    prove("form-collection foldForm1099Cs", [*dom_c, Not(law_c)])
    for m in ("ignore_base_excl", "include_nonrecourse", "autofill_hides_box3"):
        _, bad_c = _fold_1099c_model(
            [c1, c2], [b3_1, b3_2], [li1, li2], [bk1, bk2], [fmv1, fmv2], hf982, ec, bt11, bins, bfarm, breal, bres, bstu, mutant=m,
        )
        expect_counterexample(f"form-collection foldForm1099Cs {m}", [*dom_c, Not(bad_c)])

    # 4. foldForm1099Ltcs + hasAdbBenefitAmounts
    l1a, l1b, l2a, l2b, eg, egl, eql, ead, bill = [Int(f"ltc_{k}") for k in range(9)]
    q1, q2, t1, t2, ch1, ch2, pd1, pd2, re1, re2 = [Bool(f"ltc_b{k}") for k in range(10)]
    hadb, hegl, heql, head, bpd, brc = [Bool(f"ltc_e{k}") for k in range(6)]
    dom_l = [
        *[And(v >= 0, v <= 50_000_000) for v in (l1a, l1b, l2a, l2b, eg, egl, eql, ead)],
        bill >= 0, bill <= 2,
        Implies(Not(hadb), And(eg == 0, Not(hegl), egl == 0, Not(heql), eql == 0, Not(head), ead == 0, bill == 0, Not(bpd), Not(brc))),
    ]
    _, law_l = _fold_1099ltc_model(
        [l1a, l1b], [l2a, l2b], [q1, q2], [t1, t2], [ch1, ch2], [pd1, pd2], [re1, re2],
        hadb, eg, hegl, egl, heql, eql, head, ead, bill, bpd, brc,
    )
    prove("form-collection foldForm1099Ltcs", [*dom_l, Not(law_l)])
    for m in ("drop_adb_box2", "ignore_reimbursed", "always_warn_nonqual"):
        _, bad_l = _fold_1099ltc_model(
            [l1a, l1b], [l2a, l2b], [q1, q2], [t1, t2], [ch1, ch2], [pd1, pd2], [re1, re2],
            hadb, eg, hegl, egl, heql, eql, head, ead, bill, bpd, brc, mutant=m,
        )
        expect_counterexample(f"form-collection foldForm1099Ltcs {m}", [*dom_l, Not(bad_l)])


def replay_form_collection_expansion() -> None:
    from form_collection_expansion_sync import form_collection_expansion_sync_cases, form_collection_expansion_sync_expected

    cases = form_collection_expansion_sync_cases()
    payload = [{"case": c, "expected": form_collection_expansion_sync_expected(c)} for c in cases]
    runner = Path(__file__).with_name("bun_sync_form_collection_expansion.js")
    try:
        result = subprocess.run(
            ["bun", str(runner)],
            input=json.dumps(payload),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"form-collection-expansion Bun replay failed: {exc}") from exc
    if result.returncode or result.stdout.strip() != str(len(cases)):
        raise CheckError(3, f"form-collection-expansion engine drift: {result.stderr or result.stdout}")
    print(f"  form-collection-expansion replay: {len(cases)} engine cases")
