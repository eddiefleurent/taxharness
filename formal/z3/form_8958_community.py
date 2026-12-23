"""Form 8958 multi-category community property allocation and reconciliation Z3 model."""

from __future__ import annotations

from z3 import And, If, Implies, IntVal, Or


def _alloc_8958(tp_sep, sp_sep, comm, drop_odd):
    sp_half = comm / 2
    tp = (tp_sep + sp_half) if drop_odd else (tp_sep + comm - sp_half)
    sp = sp_sep + sp_half
    tot = tp_sep + sp_sep + comm
    return tot, tp, sp, tp + sp - tot


def form_8958(xs, mode, broken, p):
    (
        w_tp, w_sp, w_comm, i_tp, i_sp, i_comm,
        se_tp, se_sp, se_comm, sed_tp, sed_sp, sed_comm,
        oth_tot, oth_tp, oth_sp, oth_pres,
        rep_w, rep_i, rep_se, rep_sed, rep_oth, confirmed,
    ) = xs
    drop_odd = broken is True or broken == "odd_cent"
    drop_rec = broken == "reconciliation"
    drop_se_guard = broken == "se_guard"

    se_err = IntVal(0) if drop_se_guard else If(Or(se_comm > 0, sed_comm > 0), IntVal(1), IntVal(0))
    w_tot, w_t, w_s, w_d = _alloc_8958(w_tp, w_sp, w_comm, drop_odd)
    i_tot, i_t, i_s, i_d = _alloc_8958(i_tp, i_sp, i_comm, drop_odd)
    se_tot, se_t, se_s, se_d = _alloc_8958(se_tp, se_sp, se_comm, False)
    sed_tot, sed_t, sed_s, sed_d = _alloc_8958(sed_tp, sed_sp, sed_comm, False)

    o_tot = If(oth_pres == 1, oth_tot, IntVal(0))
    o_t = If(oth_pres == 1, oth_tp, IntVal(0))
    o_s = If(oth_pres == 1, oth_sp, IntVal(0))
    o_bal = Or(oth_pres == 0, oth_tp + oth_sp == oth_tot)

    miss_w = If(w_t != rep_w, IntVal(1), IntVal(0))
    miss_i = If(i_t != rep_i, IntVal(1), IntVal(0))
    miss_se = If(se_t != rep_se, IntVal(1), IntVal(0))
    miss_sed = If(sed_t != rep_sed, IntVal(1), IntVal(0))
    miss_o = If(And(rep_oth != 0, Or(oth_pres == 0, oth_tp != rep_oth)), IntVal(1), IntVal(0))
    miss_cnt = IntVal(0) if drop_rec else (miss_w + miss_i + miss_se + miss_sed + miss_o)

    num_lines = (
        If(w_tot > 0, IntVal(1), IntVal(0))
        + If(i_tot > 0, IntVal(1), IntVal(0))
        + If(se_tot > 0, IntVal(1), IntVal(0))
        + If(sed_tot > 0, IntVal(1), IntVal(0))
        + If(oth_pres == 1, IntVal(1), IntVal(0))
    )
    all_bal = And(w_d == 0, i_d == 0, se_d == 0, sed_d == 0, o_bal)
    covers = And(miss_cnt == 0, Or(num_lines > 0, And(rep_w + rep_i + rep_oth == 0, rep_oth == 0)))
    complete = If(And(all_bal, confirmed == 1, covers), IntVal(1), IntVal(0))

    tot_all = If(se_err == 1, IntVal(0), w_tot + i_tot + se_tot + sed_tot + o_tot)
    tp_all = If(se_err == 1, IntVal(0), w_t + i_t + se_t + sed_t + o_t)
    sp_all = If(se_err == 1, IntVal(0), w_s + i_s + se_s + sed_s + o_s)
    fields = dict(
        seGuardError=se_err,
        totalAmountCents=tot_all,
        totalTaxpayerAllocatedCents=tp_all,
        totalSpouseAllocatedCents=sp_all,
        discrepancyCents=If(se_err == 1, IntVal(0), w_d),
        missingCategoryCount=If(se_err == 1, IntVal(0), miss_cnt),
        allRowsBalanced=If(se_err == 1, IntVal(0), If(all_bal, IntVal(1), IntVal(0))),
        coversReportedIncome=If(se_err == 1, IntVal(0), If(covers, IntVal(1), IntVal(0))),
        isComplete=If(se_err == 1, IntVal(0), complete),
    )
    law = And(
        Implies(Or(se_comm > 0, sed_comm > 0), se_err == 1),
        Implies(And(se_comm == 0, sed_comm == 0), se_err == 0),
        Implies(
            se_err == 0,
            And(
                w_t + w_s == w_tot,
                w_d == 0,
                i_t + i_s == i_tot,
                Implies(w_comm % 2 == 1, w_t - w_tp == w_s - w_sp + 1),
                Implies(w_comm % 2 == 0, w_t - w_tp == w_s - w_sp),
                Implies(w_t != rep_w, miss_cnt >= 1),
                Implies(i_t != rep_i, miss_cnt >= 1),
                Implies(And(rep_oth != 0, Or(oth_pres == 0, oth_tp != rep_oth)), miss_cnt >= 1),
                Implies(miss_cnt > 0, complete == 0),
                Implies(And(oth_pres == 1, oth_tp + oth_sp != oth_tot), complete == 0),
                Implies(confirmed == 0, complete == 0),
            ),
        ),
    )
    return fields, law
