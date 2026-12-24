"""Extracted helpers for cases."""

from __future__ import annotations

from z3 import BoolVal, Ints, IntVal, Not, is_true, sat, simplify
from common import (
    CheckError, ROUNDING_MODES, _line_nonneg, concrete_cents, solve,
)
from credit_waterfall import credit_waterfall_expected, credit_waterfall_model
from eic import eic_model
from form_2210 import form_2210_model
from form_6251 import AMT_PARAMS, form_6251_expected, form_6251_model
from form_8839 import ADOPTION_PARAMS, form_8839_model
from form_8962 import form_8962_expected, form_8962_model
from form_8995a import qbi_z3
from qdcg import qdcg_expected, qdcg_model
from schedule_d import schedule_d_model


def _require_sat(name: str, res) -> None:
    if res != sat:
        raise CheckError(1, f"required branch witness {name} is not sat: {res}")


def _require_predicate(name: str, mode: str, exprs: list) -> None:
    for expr in exprs:
        if not is_true(simplify(expr)):
            raise CheckError(1, f"required branch witness {name} predicate fails in mode {mode}")


def extract_z3_witnesses(tables: list[dict]) -> dict[str, list[dict]]:
    """Query Z3 for concrete branch-covering witnesses to replay directly against src/tax/."""
    out: dict[str, list[dict]] = {
        "qdcg": [], "qbi": [], "carry": [], "form6251": [], "form2210": [],
        "form8839": [], "eic": [], "creditWaterfall": [],
    }
    t26_mfs = next(t for t in tables if t["year"] == 2026 and t["status"] == "mfs")
    t25_mfj = next(t for t in tables if t["year"] == 2025 and t["status"] == "mfj")

    ti, g = Ints("wqTi wqG")
    for mode in ROUNDING_MODES:
        o_vals = [IntVal(e) for e in t26_mfs["ordinary"]]
        l_vals = [IntVal(e) for e in t26_mfs["ltcg"]]
        m_open = qdcg_model(ti, g, o_vals, l_vals, mode, clamp=False)
        res, slv = solve([ti >= 0, ti <= 30_000_000, g > 0, g <= ti, m_open["income"] > m_open["regular"]])
        if res == sat:
            mdl = slv.model()
            ti_v = mdl.eval(ti, model_completion=True).as_long()
            g_v = mdl.eval(g, model_completion=True).as_long()
            mc = qdcg_model(IntVal(ti_v), IntVal(g_v), o_vals, l_vals, mode, clamp=False)
            _require_predicate("qdcg clamp", mode, [mc["income"] > mc["regular"]])
            out["qdcg"].append({
                "year": 2026, "status": "mfs", "mode": mode, "ti": ti_v, "ncg": g_v,
            })

        else:
            _require_sat("required witness: qdcg clamp", res)
    ti_q, sc_q, pr_q, wg_q = Ints("wqbiTi wqbiSc wqbiPr wqbiWg")
    q_case = {
        "taxable": ti_q, "gain": IntVal(0), "scheduleC": sc_q, "halfSe": IntVal(0),
        "prior": pr_q, "wages": wg_q, "ubia": IntVal(0), "reit": IntVal(0),
        "threshold": IntVal(t25_mfj["threshold"]), "phase": IntVal(t25_mfj["phase"]),
        "sstb": BoolVal(True), "matPart": BoolVal(False),
    }
    qm = qbi_z3(q_case, "cents")
    qm_wd = qbi_z3(q_case, "wholeDollar")
    res, slv = solve([
        ti_q > t25_mfj["threshold"], ti_q < t25_mfj["threshold"] + t25_mfj["phase"],
        sc_q > 0, sc_q <= 10_000_000, pr_q > 0, pr_q <= 500_000, wg_q > 0, wg_q <= 5_000_000,
        qm["phased"] > 0, qm["deduction"] > 0, qm_wd["phased"] > 0, qm_wd["deduction"] > 0,
    ])
    if res == sat:
        mdl = slv.model()
        ti_v = mdl.eval(ti_q, model_completion=True).as_long()
        sc_v = mdl.eval(sc_q, model_completion=True).as_long()
        pr_v = mdl.eval(pr_q, model_completion=True).as_long()
        wg_v = mdl.eval(wg_q, model_completion=True).as_long()
        for mode in ROUNDING_MODES:
            qc = {
                "taxable": IntVal(ti_v), "gain": IntVal(0), "scheduleC": IntVal(sc_v), "halfSe": IntVal(0),
                "prior": IntVal(pr_v), "wages": IntVal(wg_v), "ubia": IntVal(0), "reit": IntVal(0),
                "threshold": IntVal(t25_mfj["threshold"]), "phase": IntVal(t25_mfj["phase"]),
                "sstb": BoolVal(True), "matPart": BoolVal(False),
            }
            qmc = qbi_z3(qc, mode)
            _require_predicate("qbi sstb-phasein", mode, [qmc["phased"] > 0, qmc["deduction"] > 0])
            out["qbi"].append({
                "year": 2025, "status": "mfj", "mode": mode,
                "taxable": ti_v, "gain": 0, "scheduleC": sc_v, "halfSe": 0,
                "prior": pr_v, "wages": wg_v, "ubia": 0, "reit": 0, "sstb": True, "matPart": False,
                "threshold": t25_mfj["threshold"], "phase": t25_mfj["phase"],
            })

    else:
        _require_sat("required witness: qbi sstb-phasein", res)
    st_w, lt_w, ti_w = Ints("wsdSt wsdLt wsdTi")
    sdm = schedule_d_model(st_w, lt_w, ti_w, IntVal(150_000))
    res, slv = solve([
        st_w < 0, lt_w < 0, st_w >= -500_000, lt_w >= -500_000, ti_w >= -200_000, ti_w <= 200_000,
        sdm["used"] > 0, sdm["used"] < 150_000, sdm["st"] > 0, sdm["lt"] > 0,
    ])
    if res == sat:
        mdl = slv.model()
        st_v = mdl.eval(st_w, model_completion=True).as_long()
        lt_v = mdl.eval(lt_w, model_completion=True).as_long()
        ti_v2 = mdl.eval(ti_w, model_completion=True).as_long()
        sdc = schedule_d_model(IntVal(st_v), IntVal(lt_v), IntVal(ti_v2), IntVal(150_000))
        _require_predicate("schedule-d carryforward", "cents",
                             [sdc["used"] > 0, sdc["used"] < 150_000, sdc["st"] > 0, sdc["lt"] > 0])
        out["carry"].append({
            "year": 2026, "status": "mfs", "mode": "cents",
            "st": st_v, "lt": lt_v, "ti": ti_v2, "cap": 150_000,
        })

    else:
        _require_sat("required witness: schedule-d carryforward", res)
    base_ex, phase_thr, r28_thr, pct = AMT_PARAMS[(2026, "mfs")]
    tib_w, reg_w = Ints("w6251Tib w6251Reg")
    m6251 = form_6251_model(
        IntVal(0), IntVal(0), tib_w, tib_w, IntVal(0), IntVal(0),
        IntVal(base_ex), IntVal(phase_thr), IntVal(r28_thr), pct,
        (IntVal(t26_mfs["ltcg"][0]), IntVal(t26_mfs["ltcg"][1])),
        IntVal(0), reg_w, IntVal(0), "cents", married_separate=True,
    )
    m6251_wd = form_6251_model(IntVal(0), IntVal(0), tib_w, tib_w, IntVal(0), IntVal(0), IntVal(base_ex), IntVal(phase_thr), IntVal(r28_thr), pct, (IntVal(t26_mfs["ltcg"][0]), IntVal(t26_mfs["ltcg"][1])), IntVal(0), reg_w, IntVal(0), "wholeDollar", married_separate=True)
    # Both modes constrained in one query (see _require_predicate below).
    res, slv = solve([
        tib_w >= 0, tib_w <= 100_000_000, reg_w >= 0, reg_w <= 40_000_000,
        m6251["mfsHighIncomeAdjustmentCents"] > 0, m6251_wd["mfsHighIncomeAdjustmentCents"] > 0,
        m6251["mfsHighIncomeAdjustmentCents"] < base_ex, m6251_wd["mfsHighIncomeAdjustmentCents"] < base_ex,
        m6251["amtCents"] > 0, m6251_wd["amtCents"] > 0,
    ])
    if res == sat:
        mdl = slv.model()
        tib_v = mdl.eval(tib_w, model_completion=True).as_long()
        reg_v = mdl.eval(reg_w, model_completion=True).as_long()
        for mode in ROUNDING_MODES:
            mc = form_6251_model(
                IntVal(0), IntVal(0), IntVal(tib_v), IntVal(tib_v), IntVal(0), IntVal(0),
                IntVal(base_ex), IntVal(phase_thr), IntVal(r28_thr), pct,
                (IntVal(t26_mfs["ltcg"][0]), IntVal(t26_mfs["ltcg"][1])),
                IntVal(0), IntVal(reg_v), IntVal(0), mode, married_separate=True,
            )
            _require_predicate("form6251 mfs-high-income", mode, [
                mc["mfsHighIncomeAdjustmentCents"] > 0,
                mc["mfsHighIncomeAdjustmentCents"] < base_ex,
                mc["amtCents"] > 0,
            ])
            out["form6251"].append({
                "year": 2026, "status": "mfs", "mode": mode,
                "iso": 0, "priorMtc": 0, "tiBeforeFloor": tib_v, "ti": tib_v,
                "ncg": 0, "deductionUsed": "itemized", "deduction": 0, "saltCapped": 0,
                "ftc": 0, "taxAfterFtc": reg_v, "ctcOdc": 0,
            })

    else:
        _require_sat("required witness: form6251 mfs-high-income", res)
    base_ex_s, phase_thr_s, r28_thr_s, pct_s = AMT_PARAMS[(2025, "single")]
    t25_single = next(t for t in tables if t["year"] == 2025 and t["status"] == "single")
    tib_a, reg_a, mtc_a, aptc_a = Ints("w6251AptcTib w6251AptcReg w6251AptcMtc w6251Aptc")
    m6251_aptc = form_6251_model(
        IntVal(0), mtc_a, tib_a, tib_a, IntVal(0), IntVal(0),
        IntVal(base_ex_s), IntVal(phase_thr_s), IntVal(r28_thr_s), pct_s,
        (IntVal(t25_single["ltcg"][0]), IntVal(t25_single["ltcg"][1])),
        IntVal(0), reg_a, IntVal(0), "cents", excess_aptc=aptc_a,
    )
    m6251_aptc_wd = form_6251_model(IntVal(0), mtc_a, tib_a, tib_a, IntVal(0), IntVal(0), IntVal(base_ex_s), IntVal(phase_thr_s), IntVal(r28_thr_s), pct_s, (IntVal(t25_single["ltcg"][0]), IntVal(t25_single["ltcg"][1])), IntVal(0), reg_a, IntVal(0), "wholeDollar", excess_aptc=aptc_a)
    res, slv = solve([
        tib_a >= base_ex_s, tib_a <= 30_000_000, reg_a >= 0, reg_a <= 10_000_000,
        mtc_a >= 100_000, mtc_a <= 1_000_000, aptc_a >= 100_000, aptc_a <= 2_000_000,
        m6251_aptc["amtCents"] > 0, m6251_aptc_wd["amtCents"] > 0,
        m6251_aptc["priorYearAmtCreditUsedCents"] > 0, m6251_aptc_wd["priorYearAmtCreditUsedCents"] > 0,
    ])
    if res == sat:
        mdl = slv.model()
        tib_v = mdl.eval(tib_a, model_completion=True).as_long()
        reg_v = mdl.eval(reg_a, model_completion=True).as_long()
        mtc_v = mdl.eval(mtc_a, model_completion=True).as_long()
        aptc_v = mdl.eval(aptc_a, model_completion=True).as_long()
        for mode in ROUNDING_MODES:
            mc = form_6251_model(
                IntVal(0), IntVal(mtc_v), IntVal(tib_v), IntVal(tib_v), IntVal(0), IntVal(0),
                IntVal(base_ex_s), IntVal(phase_thr_s), IntVal(r28_thr_s), pct_s,
                (IntVal(t25_single["ltcg"][0]), IntVal(t25_single["ltcg"][1])),
                IntVal(0), IntVal(reg_v), IntVal(0), mode, excess_aptc=IntVal(aptc_v),
            )
            _require_predicate("form6251 simultaneous-amt-aptc-mtc", mode, [
                mc["amtCents"] > 0, mc["priorYearAmtCreditUsedCents"] > 0,
            ])
            out["form6251"].append({
                "year": 2025, "status": "single", "mode": mode,
                "iso": 0, "priorMtc": mtc_v, "tiBeforeFloor": tib_v, "ti": tib_v,
                "ncg": 0, "deductionUsed": "itemized", "deduction": 0, "saltCapped": 0,
                "ftc": 0, "taxAfterFtc": reg_v, "ctcOdc": 0, "excessAptc": aptc_v,
            })

    else:
        _require_sat("required witness: form6251 simultaneous-amt-aptc-mtc", res)
    pagi_w, ptax_w, ttax_w, wh_w = Ints("w2210Pagi w2210Ptax w2210Ttax w2210Wh")
    m2210 = form_2210_model(
        ttax_w, IntVal(0), IntVal(0), ptax_w, pagi_w, IntVal(7_500_000), wh_w, IntVal(0), "wholeDollar",
    )
    m2210_c = form_2210_model(ttax_w, IntVal(0), IntVal(0), ptax_w, pagi_w, IntVal(7_500_000), wh_w, IntVal(0), "cents")
    res, slv = solve([
        pagi_w < -50, pagi_w >= -500_000, ptax_w > 0, ptax_w <= 1_000_000,
        ttax_w >= 200_000, ttax_w <= 2_000_000, wh_w >= 0, wh_w <= 1_000_000,
        Not(m2210["safeHarborMet"]), m2210["shortfallCents"] > 0,
        Not(m2210_c["safeHarborMet"]), m2210_c["shortfallCents"] > 0,
    ])
    if res == sat:
        mdl = slv.model()
        ttax_v = mdl.eval(ttax_w, model_completion=True).as_long()
        ptax_v = mdl.eval(ptax_w, model_completion=True).as_long()
        pagi_v = mdl.eval(pagi_w, model_completion=True).as_long()
        wh_v = mdl.eval(wh_w, model_completion=True).as_long()
        for mode in ROUNDING_MODES:
            mc = form_2210_model(
                IntVal(ttax_v), IntVal(0), IntVal(0), IntVal(ptax_v), IntVal(pagi_v),
                IntVal(7_500_000), IntVal(wh_v), IntVal(0), mode,
            )
            _require_predicate("form2210 negative-prior-agi", mode, [
                Not(mc["safeHarborMet"]), mc["shortfallCents"] > 0, IntVal(pagi_v) < 0,
            ])
            out["form2210"].append({
                "year": 2026, "status": "mfs", "mode": mode,
                "totalTax": ttax_v, "actc": 0, "excessSs": 0,
                "priorTax": ptax_v, "priorAgi": pagi_v, "withheld": wh_v, "estimated": 0,
            })

    else:
        _require_sat("required witness: form2210 negative-prior-agi", res)
    # Form 8839 witness: 2025 single with lapsing 5-year-old carryforward and partial MAGI phaseout.
    a_max, a_start, a_end, _ = ADOPTION_PARAMS[2025]
    magi_w, cf_w, q_w, tl_w = Ints("w8839Magi w8839Cf w8839Q w8839Tl")
    m8839 = form_8839_model(
        [(IntVal(2020), cf_w, BoolVal(True))],
        [(BoolVal(False), IntVal(0), IntVal(0), q_w, BoolVal(False))],
        magi_w, tl_w, 2025, "single", "cents",
    )
    m8839_wd = form_8839_model([(IntVal(2020), cf_w, BoolVal(True))], [(BoolVal(False), IntVal(0), IntVal(0), q_w, BoolVal(False))], magi_w, tl_w, 2025, "single", "wholeDollar")
    res, slv = solve([
        magi_w > a_start, magi_w < a_end, cf_w >= 100_000, cf_w <= 600_000,
        q_w >= 600_000, q_w <= a_max, tl_w >= 50_000, tl_w <= 400_000,
        m8839["lapsedCarryforwardCents"] > 0, m8839_wd["lapsedCarryforwardCents"] > 0,
        m8839["refundableCreditCents"] > 0, m8839_wd["refundableCreditCents"] > 0,
        m8839["carryforwardOutCents"] > 0, m8839_wd["carryforwardOutCents"] > 0,
    ])
    if res == sat:
        mdl = slv.model()
        magi_v = mdl.eval(magi_w, model_completion=True).as_long()
        cf_v = mdl.eval(cf_w, model_completion=True).as_long()
        q_v = mdl.eval(q_w, model_completion=True).as_long()
        tl_v = mdl.eval(tl_w, model_completion=True).as_long()
        for mode in ROUNDING_MODES:
            mc = form_8839_model(
                [(IntVal(2020), IntVal(cf_v), BoolVal(True))],
                [(BoolVal(False), IntVal(0), IntVal(0), IntVal(q_v), BoolVal(False))],
                IntVal(magi_v), IntVal(tl_v), 2025, "single", mode,
            )
            _require_predicate("form8839 lapsing-carryforward", mode, [
                mc["lapsedCarryforwardCents"] > 0, mc["refundableCreditCents"] > 0,
                mc["carryforwardOutCents"] > 0,
            ])
            out["form8839"].append({
                "year": 2025, "status": "single", "mode": mode, "magi": magi_v, "taxLimit": tl_v,
                "carryforwards": [{"originYear": 2020, "amountCents": cf_v, "fromPriorJointReturn": True}],
                "children": [{"id": "w1", "qualifiedExpensesCents": q_v, "priorYearExpensesCents": 0, "specialNeedsFinalized": False}],
            })

    else:
        _require_sat("required witness: form8839 lapsing-carryforward", res)
    # Schedule EIC witness: 2025 MFJ tier 2 in wholeDollar partial phaseout.
    e_w, agi_e = Ints("wEicE wEicAgi")
    meic = eic_model(
        IntVal(2), BoolVal(True), BoolVal(True), BoolVal(False), BoolVal(False),
        e_w, IntVal(0), agi_e, IntVal(0), 2025, "mfj", "wholeDollar",
    )
    meic_c = eic_model(IntVal(2), BoolVal(True), BoolVal(True), BoolVal(False), BoolVal(False), e_w, IntVal(0), agi_e, IntVal(0), 2025, "mfj", "cents")
    res, slv = solve([
        e_w >= 2_000_000, e_w <= 5_000_000, agi_e > 3_047_000, agi_e < 6_443_000,
        meic["creditCents"] > 0, meic_c["creditCents"] > 0,
        meic["phaseoutReductionCents"] > 0, meic_c["phaseoutReductionCents"] > 0,
    ])
    if res == sat:
        mdl = slv.model()
        e_v = mdl.eval(e_w, model_completion=True).as_long()
        agi_v = mdl.eval(agi_e, model_completion=True).as_long()
        for mode in ROUNDING_MODES:
            mc = eic_model(
                IntVal(2), BoolVal(True), BoolVal(True), BoolVal(False), BoolVal(False),
                IntVal(e_v), IntVal(0), IntVal(agi_v), IntVal(0), 2025, "mfj", mode,
            )
            _require_predicate("eic wholeDollar phaseout", mode, [
                mc["creditCents"] > 0, mc["phaseoutReductionCents"] > 0,
            ])
            out["eic"].append({
                "year": 2025, "status": "mfj", "mode": mode, "qualifyingChildrenCount": 2,
                "earnedIncomeCents": e_v, "agiCents": agi_v, "investmentIncomeCents": 0,
                "combatPayCents": 0, "electNontaxableCombatPay": False,
                "allRequiredSsnsValidForEmployment": True, "meetsAgeAndResidencyRules": True,
                "mfsSeparatedSpouseException": False,
            })

    else:
        _require_sat("required witness: eic wholeDollar phaseout", res)
    # Credit waterfall witness: solve directly over the replayable return inputs
    # (primary wages, ISO bargain element, prior-year MTC available, and the
    # Form 8962 annual enrollment/SLCSP/APTC amounts), composing the proven
    # QDCG, Form 6251, Form 8962, and credit-waterfall models. The witness case
    # below is built from the extracted solver-model values for those inputs --
    # no hard-coded fixture is substituted for the model.
    pw_c, iso_c, mtc_c, enr_c, slcsp_c, aptc_in_c = Ints("wCwPw wCwIso wCwMtc wCwEnr wCwSlcsp wCwAptcIn")
    std_s = t25_single["stdDed"]
    # Composed evaluator per mode with production line rounding on W-2 wages and
    # prior AMT credit; BOTH modes constrained in the single query below so any
    # solver model satisfies both modes on the first attempt (see below check).
    cw_by_mode = {}
    for _mode in ROUNDING_MODES:
        _pw = _line_nonneg(pw_c, _mode)
        _mtc = _line_nonneg(mtc_c, _mode)
        _reg = qdcg_model(_pw - IntVal(std_s), IntVal(0), [IntVal(e) for e in t25_single["ordinary"]], [IntVal(e) for e in t25_single["ltcg"]], _mode)
        _m6251 = form_6251_model(iso_c, _mtc, _pw - IntVal(std_s), _pw - IntVal(std_s), IntVal(0), IntVal(std_s), IntVal(base_ex_s), IntVal(phase_thr_s), IntVal(r28_thr_s), pct_s, (IntVal(t25_single["ltcg"][0]), IntVal(t25_single["ltcg"][1])), IntVal(0), _reg["incomeTaxCents"], IntVal(0), _mode)
        _m8962 = form_8962_model(2025, "single", "contiguous", IntVal(1), _pw, IntVal(0), IntVal(0), BoolVal(False), _mode, nontaxable_ss=IntVal(0), annual=(enr_c, slcsp_c, aptc_in_c))
        _mcw = credit_waterfall_model(_reg["incomeTaxCents"], _m6251["tentativeMinimumTaxCents"], _m8962["excessAptcRepaymentCents"], IntVal(40_000), IntVal(0), IntVal(0), IntVal(50_000), IntVal(50_000), IntVal(150_000), _mtc)
        cw_by_mode[_mode] = (_m6251, _m8962, _mcw)
    res, slv = solve([
        pw_c >= 11_000_000, pw_c <= 13_000_000, iso_c >= 3_000_000, iso_c <= 5_000_000,
        mtc_c >= 200_000, mtc_c <= 400_000, enr_c >= 400_000, enr_c <= 800_000,
        slcsp_c >= 300_000, slcsp_c <= 700_000, aptc_in_c >= 700_000, aptc_in_c <= 1_100_000,
        *[c for _m6251, _m8962, _mcw in cw_by_mode.values() for c in (
            _m6251["amtCents"] >= 100_000, _m8962["excessAptcRepaymentCents"] >= 100_000,
            _mcw["priorYearAmtCreditUsedCents"] >= 100_000,
        )],
    ])
    _require_sat("required witness: creditWaterfall simultaneous-amt-aptc-mtc", res)
    mdl = slv.model()
    pw_v = mdl.eval(pw_c, model_completion=True).as_long()
    iso_v = mdl.eval(iso_c, model_completion=True).as_long()
    mtc_v = mdl.eval(mtc_c, model_completion=True).as_long()
    enr_v = mdl.eval(enr_c, model_completion=True).as_long()
    slcsp_v = mdl.eval(slcsp_c, model_completion=True).as_long()
    aptc_in_v = mdl.eval(aptc_in_c, model_completion=True).as_long()
    for mode in ROUNDING_MODES:
        cw_case = {
            "year": 2025, "status": "single", "mode": mode,
            "primaryWages": pw_v, "spouseWages": 0,
            "isoBargainElementCents": iso_v, "priorYearAmtCreditCents": mtc_v,
            "dependentCareExpensesCents": 200_000,
            "educationStudents": [
                {"id": "cw-s1", "creditType": "llc", "qualifiedExpensesCents": 1_200_000, "meetsAotcEligibility": True},
            ],
            "saversContributionsCents": 200_000, "dependentOthers": 1,
            "mortgageInterestPaidCents": 250_000, "certificateCreditRatePercent": 20,
            "adoptionCarryforwards": [{"originYear": 2024, "amountCents": 150_000, "fromPriorJointReturn": True}],
            "form8962": {
                "familySize": 1, "region": "contiguous", "dependentModifiedAgiCents": 0,
                "mfsDomesticAbuseOrAbandonmentException": False,
                "annual": {"enrollmentPremiumsCents": enr_v, "slcspCents": slcsp_v, "aptcCents": aptc_in_v},
            },
            "simultaneousAmtAptcMtcWitness": True,
        }
        composed = credit_waterfall_expected(cw_case, t25_single)
        # Concrete lined wages/prior credit, matching the per-mode composition.
        lined = concrete_cents({"pw": _line_nonneg(IntVal(pw_v), mode), "mtc": _line_nonneg(IntVal(mtc_v), mode)})
        pw_l, mtc_l = lined["pw"], lined["mtc"]
        ti_wit = pw_l - std_s
        reg_wit = qdcg_expected(ti_wit, 0, t25_single["ordinary"], t25_single["ltcg"], mode)["incomeTaxCents"]
        amt_wit = form_6251_expected({
            "year": 2025, "status": "single", "mode": mode, "iso": iso_v, "priorMtc": mtc_l,
            "tiBeforeFloor": ti_wit, "ti": ti_wit, "ncg": 0, "deductionUsed": "standard",
            "deduction": std_s, "saltCapped": 0, "ftc": 0,
            "taxAfterFtc": reg_wit, "ctcOdc": 0,
        }, t25_single["ltcg"])
        aptc_wit = form_8962_expected({
            "year": 2025, "status": "single", "mode": mode, "region": "contiguous", "familySize": 1,
            "agi": pw_l, "taxExemptInt": 0, "depMagi": 0, "mfsException": False, "nontaxableSs": 0,
            "annual": {"enrollmentPremiumsCents": enr_v, "slcspCents": slcsp_v, "aptcCents": aptc_in_v},
        })
        amt_cents = amt_wit["amtCents"] if amt_wit else 0
        aptc_cents = aptc_wit["excessAptcRepaymentCents"]
        if not (
            amt_cents > 0 and aptc_cents > 0
            and composed["amtCents"] == amt_cents
            and composed["excessAptcRepaymentCents"] == aptc_cents
            and composed["priorYearMinTaxCreditCents"] > 0
            and composed["mortgageInterestCreditCents"] > 0
        ):
            raise CheckError(
                1,
                f"required witness creditWaterfall simultaneous-amt-aptc-mtc predicate fails in mode {mode}: "
                f"amt={amt_wit} aptc={aptc_cents} composed={composed}",
            )
        out["creditWaterfall"].append(cw_case)
    return out
