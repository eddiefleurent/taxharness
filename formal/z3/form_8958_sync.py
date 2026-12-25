"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/form-8958.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import _line_nonneg, _max0, _min2, concrete_values, expect_counterexample, prove

CATEGORIES = (
    ("wages", 1), ("interest", 2), ("dividends", 3), ("stateTaxRefund", 4),
    ("selfEmployment", 5), ("capitalGains", 6), ("pension", 7), ("rentsRoyalties", 8),
    ("seTaxDeduction", 9), ("seTax", 10), ("taxesWithheld", 11),
)


def _trunc_div2_z3(x):
    return If(x >= 0, x / 2, -((-x) / 2))


def form_8958_full_model(
    applies,
    has_form,
    confirmed,
    cat_specs,
    oth0_pres, oth0_tot, oth0_tp, oth0_sp,
    oth1_pres, oth1_tot, oth1_tp, oth1_sp,
    rep_other,
    rep_total_inc,
    rep_withheld,
    rep_state_refund,
    mutant: str | None = None,
):
    se_err = BoolVal(False)
    total_amt = IntVal(0)
    total_tp = IntVal(0)
    total_sp = IntVal(0)
    line_count = IntVal(0)
    missing_count = IntVal(0)
    unbal_count = IntVal(0)
    line_num_sig = IntVal(0)
    discrep_sum = IntVal(0)
    bal_all = BoolVal(True)

    for idx, (cat_name, line_no) in enumerate(CATEGORIES):
        has_own, tp_sep, sp_sep, comm, has_dir, d_tot, d_tp, d_sp, rep_amt = cat_specs[idx]
        if cat_name in ("seTax", "seTaxDeduction") and mutant != "allow_se_community":
            se_err = Or(se_err, And(has_own, comm != 0))
        sp_half = _trunc_div2_z3(comm)
        alloc_tp = tp_sep + sp_half if mutant == "drop_odd_cent" else tp_sep + comm - sp_half
        alloc_sp = sp_sep + sp_half
        alloc_tot = tp_sep + sp_sep + comm

        has_row = Or(has_own, has_dir)
        r_tot = If(has_own, alloc_tot, d_tot)
        r_tp = If(has_own, alloc_tp, d_tp)
        r_sp = If(has_own, alloc_sp, d_sp)
        disc = (r_tp + r_sp) - r_tot
        row_bal = disc == 0

        total_amt = total_amt + If(has_row, r_tot, IntVal(0))
        total_tp = total_tp + If(has_row, r_tp, IntVal(0))
        total_sp = total_sp + If(has_row, r_sp, IntVal(0))
        line_count = line_count + If(has_row, IntVal(1), IntVal(0))
        discrep_sum = discrep_sum + If(has_row, disc, IntVal(0))
        bal_all = And(bal_all, Or(Not(has_row), row_bal))
        unbal_count = unbal_count + If(And(has_row, Not(row_bal)), IntVal(1), IntVal(0))
        line_num_sig = line_num_sig + If(has_row, IntVal(line_no * (idx + 1)), IntVal(0))
        miss_i = And(Or(has_own, rep_amt != 0), Or(Not(has_row), r_tp != rep_amt))
        if mutant != "drop_reconciliation":
            missing_count = missing_count + If(miss_i, IntVal(1), IntVal(0))

    d0 = (oth0_tp + oth0_sp) - oth0_tot
    d1 = (oth1_tp + oth1_sp) - oth1_tot
    b0 = Or(Not(oth0_pres), d0 == 0)
    b1 = Or(Not(oth1_pres), d1 == 0)
    oth_unbal = Or(And(oth0_pres, d0 != 0), And(oth1_pres, d1 != 0))
    unbal_count = unbal_count + If(oth_unbal, IntVal(1), IntVal(0))
    bal_all = And(bal_all, b0, b1)
    oth_cnt = If(oth0_pres, IntVal(1), IntVal(0)) + If(oth1_pres, IntVal(1), IntVal(0))
    line_count = line_count + oth_cnt
    line_num_sig = line_num_sig + oth_cnt * IntVal(12 * 13)
    total_amt = total_amt + If(oth0_pres, oth0_tot, IntVal(0)) + If(oth1_pres, oth1_tot, IntVal(0))
    oth_tp_sum = If(oth0_pres, oth0_tp, IntVal(0)) + If(oth1_pres, oth1_tp, IntVal(0))
    total_tp = total_tp + oth_tp_sum
    total_sp = total_sp + If(oth0_pres, oth0_sp, IntVal(0)) + If(oth1_pres, oth1_sp, IntVal(0))
    discrep_sum = discrep_sum + If(oth0_pres, d0, IntVal(0)) + If(oth1_pres, d1, IntVal(0))

    miss_other = And(rep_other != 0, Or(oth_cnt == 0, oth_tp_sum != rep_other))
    if mutant != "drop_reconciliation":
        missing_count = missing_count + If(miss_other, IntVal(1), IntVal(0))

    has_activity = Or(rep_total_inc != 0, rep_withheld != 0, rep_state_refund != 0, rep_other != 0)
    covers = And(missing_count == 0, Or(line_count > 0, Not(has_activity)))
    eff_conf = BoolVal(True) if mutant == "drop_confirmed_gate" else confirmed
    is_complete = And(bal_all, eff_conf, covers)

    active = And(applies, has_form)
    ok = And(active, Not(se_err))
    fields = dict(
        present=active,
        seGuardError=And(active, se_err),
        lineCount=If(ok, line_count, IntVal(0)),
        lineNumSig=If(ok, line_num_sig, IntVal(0)),
        totalAmountCents=If(ok, total_amt, IntVal(0)),
        totalTaxpayerAllocatedCents=If(ok, total_tp, IntVal(0)),
        totalSpouseAllocatedCents=If(ok, total_sp, IntVal(0)),
        discrepancySumCents=If(ok, discrep_sum, IntVal(0)),
        allRowsBalanced=And(ok, bal_all),
        unbalancedLineCount=If(ok, unbal_count, IntVal(0)),
        missingCategoryCount=If(ok, missing_count, IntVal(0)),
        coversReportedIncome=And(ok, covers),
        spouseAllocationConfirmed=And(ok, confirmed),
        isComplete=And(ok, is_complete),
        warnAttach=And(ok, is_complete),
        allLabelsNonEmpty=ok,
    )

    w_own, w_tp, w_sp, w_cm, _, _, _, _, w_rep = cat_specs[0]
    se_own, _, _, se_cm, _, _, _, _, _ = cat_specs[9]
    sed_own, _, _, sed_cm, _, _, _, _, _ = cat_specs[8]
    law = And(
        Implies(Not(active), And(Not(fields["seGuardError"]), Not(fields["isComplete"]), Not(fields["warnAttach"]))),
        Implies(And(active, Or(And(se_own, se_cm != 0), And(sed_own, sed_cm != 0))), fields["seGuardError"]),
        Implies(
            ok,
            And(
                Implies(And(w_own, w_cm % 2 == 1), (w_tp + w_cm - _trunc_div2_z3(w_cm)) + (w_sp + _trunc_div2_z3(w_cm)) == w_tp + w_sp + w_cm),
                Implies(And(w_own, w_tp + w_cm - _trunc_div2_z3(w_cm) != w_rep), missing_count >= 1),
                Implies(missing_count > 0, Not(is_complete)),
                Implies(Not(confirmed), Not(is_complete)),
                Implies(Not(bal_all), Not(is_complete)),
                Implies(bal_all, total_tp + total_sp == total_amt),
                fields["warnAttach"] == fields["isComplete"],
            ),
        ),
    )
    return fields, law


def prove_form_8958_sync() -> None:
    w_tp, w_sp, w_cm, w_rep, se_cm, sed_cm, o_tot, o_tp, o_sp, r_oth = Ints(
        "f58_wtp f58_wsp f58_wcm f58_wrep f58_secm f58_sedcm f58_otot f58_otp f58_osp f58_roth"
    )
    app, hf, conf, w_own, se_own, sed_own, o_pres = (Bool(f"f58_b{k}") for k in range(7))
    zero_cat = (BoolVal(False), IntVal(0), IntVal(0), IntVal(0), BoolVal(False), IntVal(0), IntVal(0), IntVal(0), IntVal(0))
    specs = [zero_cat] * len(CATEGORIES)
    specs[0] = (w_own, w_tp, w_sp, w_cm, BoolVal(False), IntVal(0), IntVal(0), IntVal(0), w_rep)
    specs[8] = (sed_own, IntVal(0), IntVal(0), sed_cm, BoolVal(False), IntVal(0), IntVal(0), IntVal(0), IntVal(0))
    specs[9] = (se_own, IntVal(0), IntVal(0), se_cm, BoolVal(False), IntVal(0), IntVal(0), IntVal(0), IntVal(0))
    dom = [And(x >= -1_000_000, x <= 1_000_000) for x in (w_tp, w_sp, w_cm, w_rep, se_cm, sed_cm, o_tot, o_tp, o_sp, r_oth)]
    args = (app, hf, conf, specs, o_pres, o_tot, o_tp, o_sp, BoolVal(False), IntVal(0), IntVal(0), IntVal(0), r_oth, w_rep + r_oth, IntVal(0), IntVal(0))
    _, law = form_8958_full_model(*args)
    prove("form-8958 full", [*dom, Not(law)])
    for mut in ("drop_odd_cent", "allow_se_community", "drop_reconciliation", "drop_confirmed_gate"):
        _, bad = form_8958_full_model(*args, mutant=mut)
        expect_counterexample(f"form-8958 full {mut}", [*dom, Not(bad)])


def form_8958_sync_cases() -> list[dict]:
    all_11_rows = {
        "wages": {"totalCents": 100_000, "taxpayerCents": 50_000, "spouseCents": 50_000},
        "interest": {"totalCents": 20_000, "taxpayerCents": 10_000, "spouseCents": 10_000},
        "dividends": {"totalCents": 30_000, "taxpayerCents": 15_000, "spouseCents": 15_000},
        "stateTaxRefund": {"totalCents": 4_000, "taxpayerCents": 2_000, "spouseCents": 2_000},
        "selfEmployment": {"totalCents": 80_000, "taxpayerCents": 40_000, "spouseCents": 40_000},
        "capitalGains": {"totalCents": 12_000, "taxpayerCents": 6_000, "spouseCents": 6_000},
        "pension": {"totalCents": 18_000, "taxpayerCents": 9_000, "spouseCents": 9_000},
        "rentsRoyalties": {"totalCents": 24_000, "taxpayerCents": 12_000, "spouseCents": 12_000},
        "seTaxDeduction": {"totalCents": 6_000, "taxpayerCents": 6_000, "spouseCents": 0},
        "seTax": {"totalCents": 12_000, "taxpayerCents": 12_000, "spouseCents": 0},
        "taxesWithheld": {"totalCents": 16_000, "taxpayerCents": 8_000, "spouseCents": 8_000},
    }
    all_11_rep = {
        "wagesCents": 50_000, "taxableInterestCents": 10_000, "ordinaryDividendsCents": 15_000,
        "stateTaxRefundCents": 2_000, "scheduleCNetProfitCents": 30_000, "scheduleFNetProfitCents": 10_000,
        "allowableCapitalGainLossCents": 6_000, "taxableIraAndPensionCents": 9_000,
        "scheduleEOrdinaryIncomeCents": 12_000, "deductibleHalfSeTaxCents": 6_000, "seTaxCents": 12_000,
        "totalWithheldCents": 8_000, "otherReportedIncomeCents": 5_000, "totalIncomeCents": 149_000,
    }
    return [
        # Direct evaluateForm8958: !applies, !form8958, complete all 11 + otherItems (killing all 11 line numbers + line 12!)
        {"kind": "direct", "applies": False, "form": {"spouseAllocationConfirmed": True}, "reported": all_11_rep},
        {"kind": "direct", "applies": True, "form": None, "reported": all_11_rep},
        {
            "kind": "direct", "applies": True,
            "form": {
                "spouseAllocationConfirmed": True,
                **all_11_rows,
                "otherItems": [{"label": "Misc", "totalCents": 10_000, "taxpayerCents": 5_000, "spouseCents": 5_000}],
            },
            "reported": all_11_rep,
        },
        # Direct without scheduleFNetProfitCents (tests ?? 0 in line 5)
        {
            "kind": "direct", "applies": True,
            "form": {"spouseAllocationConfirmed": True, "selfEmployment": {"totalCents": 60_000, "taxpayerCents": 30_000, "spouseCents": 30_000}},
            "reported": {"scheduleCNetProfitCents": 30_000, "totalIncomeCents": 30_000},
        },
        # Ownership allocation: odd positive community (10_001 -> tp 5_001, sp 5_000), odd NEGATIVE community (-3 -> tp -2, sp -1 via Math.trunc!)
        {
            "kind": "direct", "applies": True,
            "form": {
                "spouseAllocationConfirmed": True,
                "ownershipItems": [
                    {"category": "wages", "ownership": "taxpayer", "amountCents": 1_000},
                    {"category": "wages", "ownership": "spouse", "amountCents": 2_000},
                    {"category": "wages", "ownership": "community", "amountCents": 10_001},
                    {"category": "capitalGains", "ownership": "community", "amountCents": -3},
                ],
            },
            "reported": {"wagesCents": 6_001, "allowableCapitalGainLossCents": -2, "totalIncomeCents": 5_999},
        },
        # SE tax community guard throws RangeError (both seTax and seTaxDeduction), separate SE succeeds
        {
            "kind": "direct", "applies": True,
            "form": {"spouseAllocationConfirmed": True, "ownershipItems": [{"category": "seTax", "ownership": "community", "amountCents": 100}]},
            "reported": {},
        },
        {
            "kind": "direct", "applies": True,
            "form": {"spouseAllocationConfirmed": True, "ownershipItems": [{"category": "seTaxDeduction", "ownership": "community", "amountCents": 100}]},
            "reported": {},
        },
        {
            "kind": "direct", "applies": True,
            "form": {"spouseAllocationConfirmed": True, "ownershipItems": [{"category": "seTax", "ownership": "taxpayer", "amountCents": 500}]},
            "reported": {"seTaxCents": 500},
        },
        # Unbalanced lines (named + two duplicate unbalanced otherItems deduplicated to 1 line 12!) & unconfirmed
        {
            "kind": "direct", "applies": True,
            "form": {
                "spouseAllocationConfirmed": False,
                "wages": {"totalCents": 10_000, "taxpayerCents": 6_000, "spouseCents": 5_000},
                "otherItems": [
                    {"label": "A", "totalCents": 100, "taxpayerCents": 60, "spouseCents": 50},
                    {"label": "B", "totalCents": 200, "taxpayerCents": 100, "spouseCents": 50},
                ],
            },
            "reported": {"wagesCents": 6_000, "otherReportedIncomeCents": 160, "totalIncomeCents": 6_160},
        },
        # Missing categories: reported nonzero with no row, allocated with mismatched reported, otherReported with no otherItems vs mismatched sum
        {
            "kind": "direct", "applies": True,
            "form": {"spouseAllocationConfirmed": True, "ownershipItems": [{"category": "wages", "ownership": "community", "amountCents": 10_000}]},
            "reported": {"wagesCents": 4_000, "taxableInterestCents": 500, "otherReportedIncomeCents": 200, "totalIncomeCents": 4_700},
        },
        {
            "kind": "direct", "applies": True,
            "form": {
                "spouseAllocationConfirmed": True,
                "otherItems": [{"label": "A", "totalCents": 500, "taxpayerCents": 200, "spouseCents": 300}],
            },
            "reported": {"otherReportedIncomeCents": 250, "totalIncomeCents": 250},
        },
        # Empty lines with each of the 4 hasReportedActivity disjuncts isolated, plus truly empty return
        {"kind": "direct", "applies": True, "form": {"spouseAllocationConfirmed": True}, "reported": {}},
        {"kind": "direct", "applies": True, "form": {"spouseAllocationConfirmed": True}, "reported": {"totalIncomeCents": 100}},
        {"kind": "direct", "applies": True, "form": {"spouseAllocationConfirmed": True}, "reported": {"totalWithheldCents": 100}},
        {"kind": "direct", "applies": True, "form": {"spouseAllocationConfirmed": True}, "reported": {"stateTaxRefundCents": 100}},
        {"kind": "direct", "applies": True, "form": {"spouseAllocationConfirmed": True}, "reported": {"otherReportedIncomeCents": 100}},
        # evaluateForm8958FromEngine: non-community state (NY), non-MFS (single CA), MFS CA unconfirmed 1099-G (including undefined box2), MFS CA confirmed state refund worksheet (subtracts confirmedTaxableRefund from otherReportedIncomeCents!)
        {
            "kind": "engine", "mode": "cents", "status": "mfs", "state": "NY",
            "form": {"spouseAllocationConfirmed": True, "wages": {"totalCents": 10_000, "taxpayerCents": 5_000, "spouseCents": 5_000}},
            "wages": 5_000, "withheld": 0, "g1099": [],
        },
        {
            "kind": "engine", "mode": "cents", "status": "single", "state": "CA",
            "form": {"spouseAllocationConfirmed": True, "wages": {"totalCents": 10_000, "taxpayerCents": 5_000, "spouseCents": 5_000}},
            "wages": 5_000, "withheld": 0, "g1099": [],
        },
        {
            "kind": "engine", "mode": "cents", "status": "mfs", "state": "CA",
            "form": {
                "spouseAllocationConfirmed": True,
                "wages": {"totalCents": 20_000, "taxpayerCents": 10_000, "spouseCents": 10_000},
                "stateTaxRefund": {"totalCents": 4_000, "taxpayerCents": 2_000, "spouseCents": 2_000},
                "selfEmployment": {"totalCents": 8_000, "taxpayerCents": 4_000, "spouseCents": 4_000},
                "otherItems": [{"label": "Other", "totalCents": 2_000, "taxpayerCents": 1_200, "spouseCents": 800}],
            },
            "wages": 10_000, "withheld": 0, "g1099": [2_000, None],
            "schC": 4_000, "otherInc": 1_000, "f4797": -300, "ssTax": 500, "totInc": 15_200,
        },
        {
            "kind": "engine", "mode": "wholeDollar", "status": "mfs", "state": "CA",
            "form": {
                "spouseAllocationConfirmed": True,
                "stateTaxRefund": {"totalCents": 1_000, "taxpayerCents": 600, "spouseCents": 400},
                "selfEmployment": {"totalCents": 10_000, "taxpayerCents": 5_000, "spouseCents": 5_000},
                "otherItems": [{"label": "Other", "totalCents": 2_000, "taxpayerCents": 900, "spouseCents": 1_100}],
            },
            "wages": 0, "withheld": 0, "g1099": [1_550],
            "confirmedRefund": {"itemized": True, "saltPaid": 1_000_000, "saltCap": 1_000_000, "excess": 600},
            "schC": 3_000, "schF": 2_000, "otherInc": 1_500, "f4797": 0, "ssTax": 0, "totInc": 6_500,
        },
    ]


def _engine_reported_z3(case: dict) -> tuple[bool, dict]:
    applies = case["status"] == "mfs" and case["state"] == "CA"
    mode = case.get("mode", "cents")
    raw_g = IntVal(sum(x for x in (case.get("g1099") or []) if x is not None))
    gross_refund = _line_nonneg(raw_g, mode)
    conf = case.get("confirmedRefund")
    if conf:
        salt_exc = _max0(IntVal(conf["saltPaid"]) - IntVal(conf["saltCap"]))
        taxable_raw = (
            IntVal(0)
            if not conf["itemized"]
            else If(raw_g <= 0, IntVal(0), _min2(_min2(_max0(raw_g - salt_exc), IntVal(conf["excess"])), raw_g))
        )
        confirmed_refund = _line_nonneg(taxable_raw, mode)
        state_refund = confirmed_refund
        other_sub = confirmed_refund
    else:
        state_refund = gross_refund
        other_sub = IntVal(0)
    other_rep = IntVal(case.get("otherInc", 0) + case.get("f4797", 0) + case.get("ssTax", 0)) - other_sub
    return applies, {
        "wagesCents": IntVal(case.get("wages", 0)),
        "taxableInterestCents": IntVal(case.get("interest", 0)),
        "ordinaryDividendsCents": IntVal(case.get("dividends", 0)),
        "stateTaxRefundCents": state_refund,
        "scheduleCNetProfitCents": IntVal(case.get("schC", 0)),
        "scheduleFNetProfitCents": IntVal(case.get("schF", 0)),
        "allowableCapitalGainLossCents": IntVal(case.get("capGain", 0)),
        "taxableIraAndPensionCents": IntVal(case.get("pension", 0)),
        "scheduleEOrdinaryIncomeCents": IntVal(case.get("schE", 0)),
        "deductibleHalfSeTaxCents": IntVal(case.get("halfSe", 0)),
        "seTaxCents": IntVal(case.get("seTax", 0)),
        "totalWithheldCents": IntVal(case.get("withheld", 0)),
        "otherReportedIncomeCents": other_rep,
        "totalIncomeCents": IntVal(case.get("totInc", 0)),
    }


def form_8958_sync_expected(case: dict) -> dict:
    if case["kind"] == "engine":
        applies, rep = _engine_reported_z3(case)
    else:
        applies = bool(case["applies"])
        rep = {k: IntVal(v) for k, v in case["reported"].items()}
    form = case.get("form")
    own_items = (form or {}).get("ownershipItems") or []
    z0 = IntVal(0)
    rep_map = {
        "wages": rep.get("wagesCents", z0),
        "interest": rep.get("taxableInterestCents", z0),
        "dividends": rep.get("ordinaryDividendsCents", z0),
        "stateTaxRefund": rep.get("stateTaxRefundCents", z0),
        "selfEmployment": rep.get("scheduleCNetProfitCents", z0) + rep.get("scheduleFNetProfitCents", z0),
        "capitalGains": rep.get("allowableCapitalGainLossCents", z0),
        "pension": rep.get("taxableIraAndPensionCents", z0),
        "rentsRoyalties": rep.get("scheduleEOrdinaryIncomeCents", z0),
        "seTaxDeduction": rep.get("deductibleHalfSeTaxCents", z0),
        "seTax": rep.get("seTaxCents", z0),
        "taxesWithheld": rep.get("totalWithheldCents", z0),
    }
    cat_specs = []
    for cat_name, _ in CATEGORIES:
        items = [x for x in own_items if x["category"] == cat_name]
        direct = (form or {}).get(cat_name)
        cat_specs.append((
            BoolVal(len(items) > 0),
            IntVal(sum(x["amountCents"] for x in items if x["ownership"] == "taxpayer")),
            IntVal(sum(x["amountCents"] for x in items if x["ownership"] == "spouse")),
            IntVal(sum(x["amountCents"] for x in items if x["ownership"] == "community")),
            BoolVal(direct is not None),
            IntVal((direct or {}).get("totalCents", 0)),
            IntVal((direct or {}).get("taxpayerCents", 0)),
            IntVal((direct or {}).get("spouseCents", 0)),
            rep_map[cat_name],
        ))
    others = (form or {}).get("otherItems") or []
    o0 = others[0] if len(others) > 0 else None
    o1 = others[1] if len(others) > 1 else None
    fields, _ = form_8958_full_model(
        BoolVal(applies),
        BoolVal(form is not None),
        BoolVal(bool(form and form.get("spouseAllocationConfirmed") is True)),
        cat_specs,
        BoolVal(o0 is not None), IntVal((o0 or {}).get("totalCents", 0)), IntVal((o0 or {}).get("taxpayerCents", 0)), IntVal((o0 or {}).get("spouseCents", 0)),
        BoolVal(o1 is not None), IntVal((o1 or {}).get("totalCents", 0)), IntVal((o1 or {}).get("taxpayerCents", 0)), IntVal((o1 or {}).get("spouseCents", 0)),
        rep.get("otherReportedIncomeCents", z0),
        rep.get("totalIncomeCents", z0),
        rep.get("totalWithheldCents", z0),
        rep.get("stateTaxRefundCents", z0),
    )
    v = concrete_values(fields)
    for k in ("present", "seGuardError", "allRowsBalanced", "coversReportedIncome", "spouseAllocationConfirmed", "isComplete", "warnAttach", "allLabelsNonEmpty"):
        v[k] = bool(v[k])
    return v
