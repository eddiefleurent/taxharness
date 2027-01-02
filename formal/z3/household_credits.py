"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/household-credits.ts."""

from __future__ import annotations

from pathlib import Path

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not

from common import CheckError, _line_nonneg, _max0, concrete_values, expect_counterexample, prove
from eic import EIC_DISQUAL_NAMES, eic_model
from form_8863 import form_8863_model
from form_8962 import form_8962_model
from graduated_replay import replay_bun_cases
from household_credits_cases import household_credits_sync_cases


def _ptc_wrapper_model(
    has_form,
    primary_claimable,
    aptc_cents,
    agi,
    ss_gross,
    ss_taxable,
    tax_exempt_int,
    sec911,
    mutant: str | None = None,
):
    nt_ss = (ss_gross - ss_taxable) if mutant == "drop_ss_floor" else _max0(ss_gross - ss_taxable)
    hh_inc = agi + tax_exempt_int + nt_ss + sec911
    blocked = And(has_form, primary_claimable)
    active = And(has_form, Not(primary_claimable))
    repay_msg = And(blocked, aptc_cents > 0)
    law = And(
        nt_ss >= 0,
        Implies(Not(has_form), And(Not(blocked), Not(active))),
        Implies(blocked, Not(active)),
        Implies(ss_taxable >= ss_gross, nt_ss == 0),
        Implies(active, hh_inc == agi + tax_exempt_int + _max0(ss_gross - ss_taxable) + sec911),
    )
    return dict(nontaxableSs=nt_ss, householdIncome=hh_inc, blocked=blocked, active=active, repayMsg=repay_msg), law


def _eic_wrapper_model(
    includes_spouse,
    sched_c_spouse,
    include_medicaid,
    wages,
    disability,
    pri_med,
    sp_med,
    sched_c,
    sched_f,
    half_se,
    tax_int,
    exempt_int,
    ord_div,
    cap_gain,
    s1231_gain,
    sched_e_inv,
    childless,
    has_pri_age,
    pri_age,
    has_sp_age,
    sp_age,
    mode: str,
    mutant: str | None = None,
):
    med_raw = If(include_medicaid, pri_med + If(includes_spouse, sp_med, IntVal(0)), IntVal(0))
    med_line = _line_nonneg(med_raw, mode)
    sc_for_eic = If(And(Not(includes_spouse), sched_c_spouse), IntVal(0), sched_c)
    earned = wages + disability + med_line + sc_for_eic + sched_f - half_se
    cap_adj = (
        _max0(cap_gain - s1231_gain)
        if mutant == "drop_1231_floor"
        else _max0(cap_gain - _max0(s1231_gain))
    )
    inv = tax_int + exempt_int + ord_div + cap_adj + _max0(sched_e_inv)
    in_range_p = And(pri_age >= 25, pri_age <= 65 if mutant == "age_65_inclusive" else pri_age < 65)
    in_range_s = And(sp_age >= 25, sp_age <= 65 if mutant == "age_65_inclusive" else sp_age < 65)
    age_inelig = And(
        childless,
        If(
            includes_spouse,
            And(has_pri_age, has_sp_age, Not(in_range_p), Not(in_range_s)),
            And(has_pri_age, Not(in_range_p)),
        ),
    )
    law = And(
        Implies(Not(include_medicaid), med_line == 0),
        Implies(And(Not(includes_spouse), sched_c_spouse), sc_for_eic == 0),
        Implies(s1231_gain < 0, cap_adj == _max0(cap_gain)),
        Implies(And(childless, Not(includes_spouse), has_pri_age, pri_age == 65), age_inelig),
        Implies(And(childless, Not(includes_spouse), has_pri_age, pri_age == 25), Not(age_inelig)),
    )
    return dict(earnedIncomeCents=earned, investmentIncomeCents=inv, ageIneligible=age_inelig), law


def prove_household_credits() -> None:
    hf, pc = Bool("hc_hf"), Bool("hc_pc")
    aptc, agi, ssg, sst, tei, s911 = Int("hc_aptc"), Int("hc_agi"), Int("hc_ssg"), Int("hc_sst"), Int("hc_tei"), Int("hc_s911")
    pre_p = [aptc >= 0, agi >= 0, ssg >= 0, sst >= 0, tei >= 0, s911 >= 0]
    _, lp = _ptc_wrapper_model(hf, pc, aptc, agi, ssg, sst, tei, s911)
    prove("Household credits Form 8962 wrapper", [*pre_p, Not(lp)])
    _, lpm = _ptc_wrapper_model(hf, pc, aptc, agi, ssg, sst, tei, s911, "drop_ss_floor")
    expect_counterexample("Household credits Form 8962 drop_ss_floor", [*pre_p, Not(lpm)])

    inc_sp, sc_sp, inc_m, ch0, hpa, hsa = Bool("hc_isp"), Bool("hc_scsp"), Bool("hc_im"), Bool("hc_ch0"), Bool("hc_hpa"), Bool("hc_hsa")
    wg, dis, pm, sm, sc, sf, hse = Int("hc_wg"), Int("hc_dis"), Int("hc_pm"), Int("hc_sm"), Int("hc_sc"), Int("hc_sf"), Int("hc_hse")
    ti, ei, od, cg, s1231, sei, pa, sa = Int("hc_ti"), Int("hc_ei"), Int("hc_od"), Int("hc_cg"), Int("hc_1231"), Int("hc_sei"), Int("hc_pa"), Int("hc_sa")
    pre_e = [
        wg >= 0, dis >= 0, pm >= 0, sm >= 0, hse >= 0, ti >= 0, ei >= 0, od >= 0,
        cg >= -300_000, cg <= 5_000_000, s1231 >= -300_000, s1231 <= 5_000_000,
        sei >= -300_000, sei <= 5_000_000, pa >= 0, pa <= 100, sa >= 0, sa <= 100,
    ]
    for mode in ("cents", "wholeDollar"):
        _, le = _eic_wrapper_model(
            inc_sp, sc_sp, inc_m, wg, dis, pm, sm, sc, sf, hse, ti, ei, od, cg, s1231, sei, ch0, hpa, pa, hsa, sa, mode
        )
        prove(f"Household credits EIC wrapper ({mode})", [*pre_e, Not(le)])
    for mut in ("drop_1231_floor", "age_65_inclusive"):
        _, lem = _eic_wrapper_model(
            inc_sp, sc_sp, inc_m, wg, dis, pm, sm, sc, sf, hse, ti, ei, od, cg, s1231, sei, ch0, hpa, pa, hsa, sa, "cents", mut
        )
        expect_counterexample(f"Household credits EIC wrapper {mut}", [*pre_e, Not(lem)])


def _sec911_addback(inp: dict) -> tuple[int, bool]:
    f2555 = inp.get("form2555")
    if not f2555:
        return 0, False
    fei = f2555.get("foreignEarnedIncomeExclusionCents", 0)
    return fei, fei > 0


def _sum_w2_code(w2s: list[dict], owner: str, code: str) -> int:
    total = 0
    for w in w2s:
        if w.get("owner", "primary") == owner:
            for item in w.get("box12", []):
                if item.get("code") == code:
                    total += item.get("amountCents", 0)
    return total


def household_credits_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    inp = case.get("input") or {}
    status = case["status"]
    year = case["year"]
    mode = case["mode"]
    inc_spouse = status == "mfj"

    if kind == "ptc":
        f8962 = inp.get("form8962")
        if not f8962:
            return dict(hasForm8962=False, householdIncomeCents=None, netPremiumTaxCreditCents=0, excessAptcRepaymentCents=0, warningCodes=[], warningHasRepay=False)
        if inp.get("primaryClaimable") is True:
            months = f8962.get("months") or []
            aptc = sum(m["aptcCents"] for m in months) if months else (f8962.get("annual") or {}).get("aptcCents", 0)
            return dict(hasForm8962=False, householdIncomeCents=None, netPremiumTaxCreditCents=0, excessAptcRepaymentCents=0, warningCodes=["FORM_8962_CLAIMABLE_DEPENDENT"], warningHasRepay=aptc > 0)
        adj = case["adj"]
        sec911, _ = _sec911_addback(inp)
        ptc_w, _ = _ptc_wrapper_model(
            BoolVal(True),
            BoolVal(False),
            IntVal(0),
            IntVal(adj["agiCents"]),
            IntVal(adj["socialSecurityGrossCents"]),
            IntVal(adj["socialSecurityTaxableCents"]),
            IntVal(case["taxExemptInterestCents"]),
            IntVal(sec911),
        )
        wvals = concrete_values(ptc_w)
        ann = f8962.get("annual")
        se_hi = adj.get("seHealthInsurance") or {}
        coord = se_hi.get("ptcCoordination") or {}
        repay_lim = coord.get("repaymentLimitationCents") if coord.get("applied") else None
        model = form_8962_model(
            year,
            status,
            f8962["region"],
            IntVal(f8962["familySize"]),
            IntVal(adj["agiCents"]),
            IntVal(case["taxExemptInterestCents"]),
            IntVal(sec911),
            BoolVal(False),
            mode,
            nontaxable_ss=IntVal(wvals["nontaxableSs"]),
            annual=(IntVal(ann["enrollmentPremiumsCents"]), IntVal(ann["slcspCents"]), IntVal(ann["aptcCents"])) if ann else None,
        )
        vals = concrete_values(model)
        excess_rep = min(vals["excessAptcRepaymentCents"], repay_lim) if repay_lim is not None else vals["excessAptcRepaymentCents"]
        return dict(
            hasForm8962=True,
            householdIncomeCents=vals["householdIncomeCents"],
            netPremiumTaxCreditCents=vals["netPremiumTaxCreditCents"],
            excessAptcRepaymentCents=excess_rep,
            warningCodes=[],
            warningHasRepay=False,
        )

    if kind == "edAndEic":
        ctx = case["ctx"]
        warnings: list[str] = []
        sec911, has_sec911 = _sec911_addback(inp)
        claimable = (inp.get("primaryClaimable") is True) or (inc_spouse and inp.get("spouseClaimable") is True)
        has_f8863 = False
        ed_magi = None
        ed_sec911 = None
        ed_nonref = 0
        ed_ref = 0
        f8863 = inp.get("form8863")
        if f8863 and claimable:
            warnings.append("EDUCATION_CREDIT_CLAIMABLE_DEPENDENT")
        elif f8863:
            terr = (inp.get("federalDependentCredits") or {}).get("puertoRicoExcludedIncomeCents", 0)
            ed_magi = ctx["agiCents"] + sec911 + terr
            students = [(BoolVal(s["creditType"] == "aotc"), BoolVal(s.get("meetsAotcEligibility", True)), IntVal(s["qualifiedExpensesCents"])) for s in f8863["students"]]
            em = form_8863_model(students, IntVal(ed_magi), IntVal(case["taxAfterCareCreditCents"]), BoolVal(False), status, mode)
            ev = concrete_values({k: v for k, v in em.items() if k != "perStudentAotc"})
            has_f8863 = True
            ed_sec911 = sec911
            ed_nonref = ev["nonrefundableCreditCents"]
            ed_ref = ev["refundableAotcCents"]

        has_eic = False
        eic_credit = 0
        eic_eff_earned = None
        eic_disqual = None
        eic_in = inp.get("earnedIncomeCredit")
        if eic_in and has_sec911:
            warnings.append("EIC_FORM_2555")
        elif eic_in:
            w2s = inp.get("w2s") or []
            p_comb = _sum_w2_code(w2s, "primary", "Q")
            s_comb = _sum_w2_code(w2s, "spouse", "Q") if inc_spouse else 0
            comb_line = concrete_values(dict(v=_line_nonneg(IntVal(p_comb + s_comb), mode)))["v"]
            p_med = _sum_w2_code(w2s, "primary", "II")
            s_med = _sum_w2_code(w2s, "spouse", "II") if inc_spouse else 0
            ew, _ = _eic_wrapper_model(
                BoolVal(inc_spouse),
                BoolVal(inp.get("scheduleCOwner") == "spouse"),
                BoolVal(inp.get("includeMedicaidWaiverInEarnedIncome") is True),
                IntVal(ctx["wagesCents"]),
                IntVal(ctx.get("disabilityPensionEarnedIncomeCents", 0)),
                IntVal(p_med),
                IntVal(s_med),
                IntVal(ctx["scheduleCNetProfitCents"]),
                IntVal(ctx.get("scheduleFNetProfitCents", 0)),
                IntVal(ctx["deductibleHalfSeTaxCents"]),
                IntVal(ctx["taxableInterestCents"]),
                IntVal(ctx["taxExemptInterestCents"]),
                IntVal(ctx["ordinaryDividendsCents"]),
                IntVal(ctx["scheduleD"]["allowableCapitalGainLossCents"]),
                IntVal(ctx["scheduleD"]["form4797Section1231GainLossCents"]),
                IntVal(ctx.get("scheduleEInvestmentIncomeCents", 0)),
                BoolVal(eic_in["qualifyingChildrenCount"] == 0),
                BoolVal("primaryAge" in inp),
                IntVal(inp.get("primaryAge", 0)),
                BoolVal("spouseAge" in inp),
                IntVal(inp.get("spouseAge", 0)),
                mode,
            )
            ewv = concrete_values(ew)
            meets_age = bool(eic_in.get("meetsAgeAndResidencyRules", True)) and not ewv["ageIneligible"]
            elect_comb = bool(inp.get("electNontaxableCombatPay") or eic_in.get("electNontaxableCombatPay"))
            dep_flag = claimable or bool(eic_in.get("canBeClaimedAsDependent", False))
            em2 = eic_model(
                IntVal(eic_in["qualifyingChildrenCount"]),
                BoolVal(eic_in.get("allRequiredSsnsValidForEmployment", True)),
                BoolVal(meets_age),
                BoolVal(eic_in.get("mfsSeparatedSpouseException", False)),
                BoolVal(elect_comb),
                IntVal(ewv["earnedIncomeCents"]),
                IntVal(comb_line),
                IntVal(ctx["agiCents"]),
                IntVal(ewv["investmentIncomeCents"]),
                year,
                status,
                mode,
                claimable=BoolVal(dep_flag),
                child_of_other=BoolVal(eic_in.get("isQualifyingChildOfAnother", False)),
            )
            ev2 = concrete_values({k: v for k, v in em2.items() if k not in ("fromEarnedScaled", "fromAgiScaled")})
            has_eic = True
            eic_credit = ev2["creditCents"]
            eic_eff_earned = ev2["effectiveEarnedIncomeCents"]
            eic_disqual = EIC_DISQUAL_NAMES[ev2["disqualCode"]]
            if eic_disqual is not None:
                warnings.append(f"EIC_{eic_disqual.upper()}")

        return dict(
            hasForm8863=has_f8863,
            edMagiCents=ed_magi,
            edSection911Cents=ed_sec911,
            educationNonrefundableCreditCents=ed_nonref,
            educationRefundableCreditCents=ed_ref,
            hasEic=has_eic,
            eicCreditCents=eic_credit,
            eicEffectiveEarnedIncomeCents=eic_eff_earned,
            eicDisqualReason=eic_disqual,
            warningCodes=warnings,
        )

    raise CheckError(3, f"unknown household_credits case kind {kind}")


def replay_household_credits() -> None:
    replay_bun_cases(
        Path(__file__).with_name("bun_sync_household_credits.js"),
        household_credits_sync_cases(),
        household_credits_sync_expected,
        "household-credits",
    )
