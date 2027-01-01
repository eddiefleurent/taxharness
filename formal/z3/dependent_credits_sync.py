"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/dependent-credits.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, concrete_values, expect_counterexample, prove, rate_nonnegative
from dependent_credits import phaseout_steps

# Tax-year parameters for Schedule 8812 (Rev. Proc. / IRC 24)
# (child_credit, other_credit, max_refundable, filer_work_ssn_required)
DEP_YEAR_PARAMS = {
    2022: (200_000, 50_000, 150_000, False),
    2023: (200_000, 50_000, 160_000, False),
    2024: (200_000, 50_000, 170_000, False),
    2025: (220_000, 50_000, 170_000, True),
    2026: (220_000, 50_000, 170_000, True),
}

# Finding codes encoded as integers for Z3 AST evaluation
FIND_NONE = 0
FIND_MISSING_ROSTER = 1
FIND_UNSUP_MEDICAID = 2
FIND_UNSUP_SPECIAL = 3
FIND_MISSING_SPECIAL = 4
FIND_MISSING_TIN = 5
FIND_MISSING_DEP_FACTS = 6
_FINDING_MAP = {
    FIND_NONE: None, FIND_MISSING_ROSTER: "missing:dependent_roster", FIND_UNSUP_MEDICAID: "unsupported:medicaid_waiver",
    FIND_UNSUP_SPECIAL: "unsupported:special_situations", FIND_MISSING_SPECIAL: "missing:special_situations",
    FIND_MISSING_TIN: "missing:taxpayer_tin", FIND_MISSING_DEP_FACTS: "missing:dependent_facts",
}


def dependent_credits_full_model(
    year, is_joint, empty_deps, primary_claimable, spouse_claimable, has_roster, medicaid_blocked, ftc_1116,
    spec_state, has_struct_excl, l2a, l2b, l2c, has_s911_benefit, tin_none, tin_missing, dep_facts_missing,
    child_count, odc_count, agi, tax_limit, spouse_sch_c_blocked, wages, sch_c, sch_f, dis_pen, med_waiver,
    combat_pay, half_se, ss_wh, med_wh, rrta, addl_med_wh, addl_med_wage, addl_med_se, uncoll_fica,
    has_uncoll_box12, eic, excess_ss, mode: str, mutant: str | None = None,
):
    child_amt = If(year < 2025, IntVal(200_000), IntVal(220_000))
    odc_amt = IntVal(50_000)
    max_ref = If(year == 2022, IntVal(150_000), If(year == 2023, IntVal(160_000), IntVal(170_000)))
    threshold = If(is_joint, IntVal(40_000_000), IntVal(20_000_000))

    claimable = Or(primary_claimable, And(is_joint, spouse_claimable))
    early_claimable = And(Not(empty_deps), claimable)
    early_roster = And(Not(empty_deps), Not(claimable), Not(has_roster))
    early_medicaid = And(Not(empty_deps), Not(claimable), has_roster, medicaid_blocked)
    early_ftc = And(Not(empty_deps), Not(claimable), has_roster, Not(medicaid_blocked), ftc_1116)
    g1 = And(Not(empty_deps), Not(claimable), has_roster, Not(medicaid_blocked), Not(ftc_1116))
    early_spec_unsup = And(g1, spec_state == 2, Not(has_struct_excl))
    early_spec_miss = And(g1, spec_state == 0, Not(has_struct_excl))
    g2 = And(g1, Not(early_spec_unsup), Not(early_spec_miss))
    early_tin_miss = And(g2, Not(tin_none), tin_missing)
    g3 = And(g2, Not(tin_none), Not(tin_missing))
    early_dep_miss = And(g3, dep_facts_missing)
    active = And(g3, Not(dep_facts_missing), child_count + odc_count > 0)

    l2d = l2a + l2b + l2c
    magi = agi + l2d
    excess_magi = _max0(magi - threshold)
    steps = phaseout_steps(excess_magi, ceiling=(mutant != "floor_phaseout"))
    red = 5_000 * steps
    c_cred = child_count * child_amt
    o_cred = odc_count * odc_amt
    tot_before = c_cred + o_cred
    after_po = _max0(tot_before - red)
    has_l12 = And(active, after_po > 0)
    nonref = If(has_l12, _min2(after_po, tax_limit), IntVal(0))
    unused = If(has_l12, after_po - nonref, IntVal(0))

    f2555_blocks_actc = (
        BoolVal(False)
        if mutant == "ignore_form2555_actc_bar"
        else And(has_l12, unused > 0, Or(l2b > 0, has_s911_benefit))
    )
    can_actc_step1 = And(has_l12, unused > 0, Not(f2555_blocks_actc))
    per_child_cap = child_count * max_ref
    can_actc_step2 = And(can_actc_step1, per_child_cap > 0)
    early_sp_sch_c = And(can_actc_step2, spouse_sch_c_blocked)
    can_actc = And(can_actc_step2, Not(spouse_sch_c_blocked))

    earned = _max0(wages + sch_c + sch_f + dis_pen + med_waiver + combat_pay - half_se)
    above_floor = _max0(earned - 250_000)
    earned_lim = rate_nonnegative(above_floor, 15, 100, mode)
    ref_lim = _min2(unused, per_child_cap)

    part_iib = (
        BoolVal(False)
        if mutant == "skip_part_iib"
        else And(can_actc, child_count >= 3, earned_lim < ref_lim)
    )
    half_addl_med_se = rate_nonnegative(addl_med_se, 1, 2, mode)
    line21 = _max0(ss_wh + med_wh + rrta - addl_med_wh + addl_med_wage + half_addl_med_se)
    line22 = half_se + uncoll_fica
    line23 = line21 + line22
    line24 = eic + excess_ss
    line25 = _max0(line23 - line24)
    line26 = If(earned_lim >= line25, earned_lim, line25)
    line27 = If(part_iib, _min2(ref_lim, line26), _min2(ref_lim, earned_lim))

    out_nonref = If(early_sp_sch_c, IntVal(0), nonref)
    out_actc = If(can_actc, line27, IntVal(0))
    has_sched = And(active, Not(early_sp_sch_c))

    finding_code = If(
        early_roster, IntVal(FIND_MISSING_ROSTER),
        If(
            early_medicaid, IntVal(FIND_UNSUP_MEDICAID),
            If(
                Or(early_ftc, early_spec_unsup, early_sp_sch_c), IntVal(FIND_UNSUP_SPECIAL),
                If(
                    early_spec_miss, IntVal(FIND_MISSING_SPECIAL),
                    If(
                        early_tin_miss, IntVal(FIND_MISSING_TIN),
                        If(early_dep_miss, IntVal(FIND_MISSING_DEP_FACTS), IntVal(FIND_NONE)),
                    ),
                ),
            ),
        ),
    )

    fields = dict(
        findingCode=finding_code,
        nonrefundable=out_nonref,
        actc=out_actc,
        hasSchedule=has_sched,
        line2a=If(has_sched, l2a, IntVal(0)),
        line2b=If(has_sched, l2b, IntVal(0)),
        line2c=If(has_sched, l2c, IntVal(0)),
        line2d=If(has_sched, l2d, IntVal(0)),
        line3=If(has_sched, magi, IntVal(0)),
        line4=If(has_sched, child_count, IntVal(0)),
        line5=If(has_sched, c_cred, IntVal(0)),
        line6=If(has_sched, odc_count, IntVal(0)),
        line7=If(has_sched, o_cred, IntVal(0)),
        line8=If(has_sched, tot_before, IntVal(0)),
        line9=If(has_sched, threshold, IntVal(0)),
        line10=If(has_sched, steps * 100_000, IntVal(0)),
        line11=If(has_sched, red, IntVal(0)),
        hasLine12=And(has_sched, after_po > 0),
        line12=If(And(has_sched, after_po > 0), after_po, IntVal(0)),
        line13=If(And(has_sched, after_po > 0), tax_limit, IntVal(0)),
        line14=If(And(has_sched, after_po > 0), nonref, IntVal(0)),
        hasLine16a=And(has_sched, can_actc_step1),
        line16a=If(And(has_sched, can_actc_step1), unused, IntVal(0)),
        line16b=If(And(has_sched, can_actc_step1), per_child_cap, IntVal(0)),
        hasLine17=can_actc,
        line17=If(can_actc, ref_lim, IntVal(0)),
        line18a=If(can_actc, earned, IntVal(0)),
        line18b=If(can_actc, combat_pay, IntVal(0)),
        hasLine19=And(can_actc, above_floor > 0),
        line19=If(And(can_actc, above_floor > 0), above_floor, IntVal(0)),
        line20=If(can_actc, earned_lim, IntVal(0)),
        hasPartIib=part_iib,
        line21=If(part_iib, line21, IntVal(0)),
        line22=If(part_iib, line22, IntVal(0)),
        line23=If(part_iib, line23, IntVal(0)),
        line24=If(part_iib, line24, IntVal(0)),
        line25=If(part_iib, line25, IntVal(0)),
        line26=If(part_iib, line26, IntVal(0)),
        line27=If(can_actc, line27, IntVal(0)),
        warnClaimable=early_claimable,
        warnForm2555=f2555_blocks_actc,
        warnUncollFica=And(part_iib, Or(uncoll_fica > 0, has_uncoll_box12)),
    )
    law = And(
        out_nonref >= 0,
        out_actc >= 0,
        Implies(early_claimable, And(out_nonref == 0, out_actc == 0)),
        Implies(finding_code != FIND_NONE, And(out_nonref == 0, out_actc == 0)),
        Implies(And(has_l12, unused > 0, Or(l2b > 0, has_s911_benefit)), out_actc == 0),
        Implies(active, 100_000 * steps >= excess_magi),
        Implies(And(can_actc, child_count >= 3, earned_lim < ref_lim), out_actc == _min2(ref_lim, If(earned_lim >= line25, earned_lim, line25))),
    )
    return fields, law


def prove_dependent_credits_sync() -> None:
    yr, ss, cc, oc, agi, tl, w, sc, sf, dp, mw, cp, hse = Ints(
        "dc_yr dc_ss dc_cc dc_oc dc_agi dc_tl dc_w dc_sc dc_sf dc_dp dc_mw dc_cp dc_hse"
    )
    l2a, l2b, l2c, ssw, medw, rrta, amw, amwg, amse, uf, eic, exs = Ints(
        "dc_2a dc_2b dc_2c dc_ssw dc_mw2 dc_rr dc_amw dc_amwg dc_amse dc_uf dc_eic dc_exs"
    )
    b = [Bool(f"dc_b{k}") for k in range(14)]
    dom = [
        yr >= 2022, yr <= 2026, ss >= 0, ss <= 2, cc >= 0, cc <= 6, oc >= 0, oc <= 4,
        *[And(v >= 0, v <= 50_000_000) for v in (agi, tl, w, sc, sf, dp, mw, cp, hse, l2a, l2b, l2c, ssw, medw, rrta, amw, amwg, amse, uf, eic, exs)],
    ]
    for mode in ROUNDING_MODES:
        args = (
            yr, b[0], b[1], b[2], b[3], b[4], b[5], b[6], ss, b[7],
            l2a, l2b, l2c, b[8], b[9], b[10], b[11], cc, oc, agi, tl, b[12],
            w, sc, sf, dp, mw, cp, hse, ssw, medw, rrta, amw, amwg, amse, uf, b[13], eic, exs, mode,
        )
        _, law = dependent_credits_full_model(*args)
        prove(f"dependent-credits full {mode}", [*dom, Not(law)])
        for mut in ("floor_phaseout", "ignore_form2555_actc_bar", "skip_part_iib"):
            _, bad = dependent_credits_full_model(*args, mutant=mut)
            expect_counterexample(f"dependent-credits full {mode} {mut}", [*dom, Not(bad)])


def dependent_credits_sync_cases() -> list[dict]:
    d_ctc = {"qualifyingChildUnder17": True, "meetsCitizenshipRequirement": True, "tin": "work_ssn"}
    d_odc = {"qualifyingChildUnder17": False, "meetsCitizenshipRequirement": True, "tin": "work_ssn"}
    d_itin = {"qualifyingChildUnder17": True, "meetsCitizenshipRequirement": True, "tin": "itin"}
    d_none_tin = {"qualifyingChildUnder17": True, "meetsCitizenshipRequirement": True, "tin": "none"}
    d_no_cit = {"qualifyingChildUnder17": True, "meetsCitizenshipRequirement": False, "tin": "work_ssn"}
    d_miss_tin = {"qualifyingChildUnder17": True, "meetsCitizenshipRequirement": True}
    d_miss_cit = {"qualifyingChildUnder17": True, "tin": "work_ssn"}
    d_miss_u17 = {"meetsCitizenshipRequirement": True, "tin": "work_ssn"}

    rows = [
        # Empty dependents overrides claimable
        {"year": 2025, "status": "single", "primaryClaimable": True, "facts": {"dependents": [], "primaryTin": "work_ssn", "specialSituations": False}},
        # Claimable primary & spouse (MFJ vs Single)
        {"year": 2025, "status": "single", "primaryClaimable": True, "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}},
        {"year": 2025, "status": "mfj", "spouseClaimable": True, "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "spouseTin": "work_ssn", "specialSituations": False}},
        {"year": 2025, "status": "single", "spouseClaimable": True, "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 300_000},
        # Missing roster (no facts, facts without dependents)
        {"year": 2025, "status": "single", "omitFacts": True},
        {"year": 2025, "status": "single", "facts": {"primaryTin": "work_ssn", "specialSituations": False}},
        # Medicaid waiver gate: undefined -> blocked, false -> 0, true -> included (primary + spouse on MFJ vs Single)
        {"year": 2025, "status": "single", "w2s": [{"owner": "primary", "box12": [{"code": "II", "amountCents": 100_000}]}], "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}},
        {"year": 2025, "status": "single", "includeMedicaid": False, "w2s": [{"owner": "primary", "box12": [{"code": "II", "amountCents": 300_000}]}], "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 100_000},
        {"year": 2025, "status": "mfj", "includeMedicaid": True, "w2s": [{"owner": "primary", "box12": [{"code": "II", "amountCents": 200_050}]}, {"owner": "spouse", "box12": [{"code": "II", "amountCents": 150_050}]}], "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "spouseTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 100_000},
        {"year": 2025, "status": "single", "includeMedicaid": True, "w2s": [{"owner": "primary", "box12": [{"code": "II", "amountCents": 200_000}]}, {"owner": "spouse", "box12": [{"code": "II", "amountCents": 400_000}]}], "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 100_000},
        # FTC requires 1116
        {"year": 2025, "status": "single", "ftc1116": True, "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}},
        # Special situations: true without struct, undefined without struct, true/undefined WITH struct (2a, 2b, 2c)
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": True}},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn"}},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": True, "puertoRicoExcludedIncomeCents": 100_050, "form4563ExclusionCents": 50_050}, "agi": 19_900_000, "tax": 300_000},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "form2555ExclusionCents": 1}, "tax": 0, "wages": 500_000},
        {"year": 2025, "status": "single", "form2555": {"foreignEarnedIncomeExclusionCents": 500_000}, "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 500_000},
        {"year": 2025, "status": "single", "form2555": {"foreignEarnedIncomeExclusionCents": 500_000, "disallowedDeductionsCents": 500_000}, "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 500_000},
        {"year": 2025, "status": "single", "form2555": {"foreignEarnedIncomeExclusionCents": 1}, "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn"}, "tax": 0, "wages": 500_000},
        # Taxpayer TINs: primary=none, spouse=none (MFJ vs single), primary=undefined, spouse=undefined (MFJ vs single), ITIN filer (2024 vs 2025 single vs 2025 MFJ with spouse work_ssn)
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc], "primaryTin": "none", "specialSituations": False}, "tax": 300_000},
        {"year": 2025, "status": "mfj", "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "spouseTin": "none", "specialSituations": False}, "tax": 300_000},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "spouseTin": "none", "specialSituations": False}, "tax": 300_000},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc], "specialSituations": False}},
        {"year": 2025, "status": "mfj", "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}},
        {"year": 2024, "status": "single", "facts": {"dependents": [d_ctc], "primaryTin": "itin", "specialSituations": False}, "tax": 300_000},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc], "primaryTin": "itin", "specialSituations": False}, "tax": 300_000},
        {"year": 2025, "status": "mfj", "facts": {"dependents": [d_ctc], "primaryTin": "itin", "spouseTin": "work_ssn", "specialSituations": False}, "tax": 300_000},
        # Dependent classification: all combinations + missing facts + all none
        {"year": 2025, "status": "single", "facts": {"dependents": [d_none_tin, d_no_cit], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 300_000},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc, d_miss_tin], "primaryTin": "work_ssn", "specialSituations": False}},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_miss_cit], "primaryTin": "work_ssn", "specialSituations": False}},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_miss_u17], "primaryTin": "work_ssn", "specialSituations": False}},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 0, "profit": -100_000},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc, d_odc, d_itin, d_none_tin, d_no_cit], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 100_000, "wages": 500_000},
        # Credit limit Worksheet B override vs taxAfterForeignCreditCents, exact phaseout to 0, unused=0, ODC-only unused>0
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 300_000, "wsB": 100_000, "wages": 800_000},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "agi": 24_400_000, "tax": 300_000},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_odc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 10_000, "wages": 800_000},
        # Combat pay (undefined/false/true all included on Schedule 8812, non-joint spouse combat pay ignored) + non-joint spouse Sch C
        {"year": 2025, "status": "single", "w2s": [{"owner": "primary", "box12": [{"code": "Q", "amountCents": 1}]}], "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 200_000},
        {"year": 2025, "status": "single", "includeCombat": False, "w2s": [{"owner": "primary", "box12": [{"code": "Q", "amountCents": 100_050}]}], "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 200_000},
        {"year": 2025, "status": "single", "includeCombat": True, "w2s": [{"owner": "primary", "box12": [{"code": "Q", "amountCents": 100_050}]}, {"owner": "spouse", "box12": [{"code": "Q", "amountCents": 200_000}]}], "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 200_000},
        {"year": 2025, "status": "single", "scheduleCOwner": "spouse", "profit": 100_000, "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 400_000},
        {"year": 2025, "status": "single", "scheduleCOwner": "spouse", "profit": 0, "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 400_000},
        {"year": 2025, "status": "mfj", "scheduleCOwner": "spouse", "profit": 100_000, "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "spouseTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 400_000},
        # Schedule F + disability pension + exact earned income floor (250_000 vs 250_001)
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 100_000, "schF": 100_000, "disPen": 50_000},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 100_000, "schF": 100_000, "disPen": 50_001},
        # Part II-B: 2 children vs 3 children, RRTA, uncollected FICA (codes A/B/M/N, including 1-cent for wholeDollar warning), addlMed, EIC, excessSS, earnedLimit == refundableLimit
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc, d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 500_000, "w2s": [{"owner": "primary", "ss": 200_000, "med": 50_000}]},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc, d_ctc, d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 600_000, "halfSe": 10_000, "w2s": [{"owner": "primary", "ss": 120_050, "med": 30_050, "rrta": 25_050, "box12": [{"code": "A", "amountCents": 15_050}]}], "addlMedWage": 5_000, "addlMedSe": 3_050, "addlMedWh": 2_000, "eic": 20_000, "excessSs": 4_000},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc, d_ctc, d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 600_000, "w2s": [{"owner": "primary", "ss": 100_000, "med": 20_000, "box12": [{"code": "M", "amountCents": 1}]}]},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc, d_ctc, d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 600_000, "w2s": [{"owner": "primary", "ss": 10_000, "med": 5_000}], "addlMedWh": 50_000, "eic": 50_000},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc, d_ctc, d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 500_000, "w2s": [{"owner": "primary", "med": 50_000, "rrtaComp": 500_000, "rrta": 40_000}, {"owner": "primary", "med": 3_050}]},
        {"year": 2025, "status": "single", "facts": {"dependents": [d_ctc, d_ctc, d_ctc], "primaryTin": "work_ssn", "specialSituations": False}, "tax": 0, "wages": 3_650_000, "w2s": [{"owner": "primary", "ss": 400_000, "med": 100_000}]},
    ]
    return [{"mode": mode, **r} for mode in ROUNDING_MODES for r in rows]


def _classify_dep(dep: dict, filer_work_ssn: bool) -> str | None:
    tin = dep.get("tin")
    cit = dep.get("meetsCitizenshipRequirement")
    u17 = dep.get("qualifyingChildUnder17")
    if tin == "none" or cit is False:
        return "none"
    if tin is None or cit is None:
        return None
    if tin != "work_ssn" or not filer_work_ssn:
        return "odc"
    if u17 is None:
        return None
    return "ctc" if u17 else "odc"


def dependent_credits_sync_expected(case: dict) -> dict:
    year = case["year"]
    mode = case["mode"]
    is_joint = case["status"] == "mfj"
    facts = None if case.get("omitFacts") else case.get("facts")
    deps = None if facts is None else facts.get("dependents")
    empty_deps = deps is not None and len(deps) == 0
    w2s = case.get("w2s") or []
    inc_w2s = w2s if is_joint else [w for w in w2s if w.get("owner") != "spouse"]

    def _box12_sum(items, codes):
        return sum(e["amountCents"] for w in items for e in (w.get("box12") or []) if e["code"] in codes)

    med_ii_all = _box12_sum(inc_w2s, {"II"})
    med_blocked = case.get("includeMedicaid") is None and med_ii_all > 0

    f2555 = case.get("form2555")
    f2555_gross_z = _line_nonneg(IntVal((f2555 or {}).get("foreignEarnedIncomeExclusionCents", 0)), mode)
    f2555_dis_z = _line_nonneg(IntVal((f2555 or {}).get("disallowedDeductionsCents", 0)), mode)
    l2b_raw = _line_nonneg(IntVal((facts or {}).get("form2555ExclusionCents", 0)), mode)
    s911_net_z = _max0(f2555_gross_z - f2555_dis_z)
    l2b_s911 = If(s911_net_z >= l2b_raw, s911_net_z, l2b_raw)
    gross_s911_z = If(f2555_gross_z >= l2b_raw, f2555_gross_z, l2b_raw)
    has_s911_z = Or(l2b_s911 > 0, gross_s911_z > 0)
    has_explicit_struct = bool(
        facts and (
            "puertoRicoExcludedIncomeCents" in facts
            or "form2555ExclusionCents" in facts
            or "form4563ExclusionCents" in facts
        )
    )
    has_struct_z = Or(BoolVal(has_explicit_struct), And(BoolVal(facts is not None), l2b_s911 > 0))
    spec = None if facts is None else facts.get("specialSituations")
    spec_state = 0 if spec is None else (2 if spec else 1)

    p_tin = None if facts is None else facts.get("primaryTin")
    s_tin = (None if facts is None else facts.get("spouseTin")) if is_joint else None
    tin_none = (p_tin == "none") or (s_tin == "none")
    tin_miss = (p_tin is None) or (is_joint and s_tin is None)
    filer_work_ssn = (not DEP_YEAR_PARAMS[year][3]) or (p_tin == "work_ssn") or (s_tin == "work_ssn")

    dep_classes: list[str] = []
    dep_miss = False
    missing_dep_num = 0
    if deps and not empty_deps:
        for idx, d in enumerate(deps):
            cls = _classify_dep(d, filer_work_ssn)
            if cls is None:
                dep_miss = True
                missing_dep_num = idx + 1
                dep_classes = []
                break
            dep_classes.append(cls)
    c_cnt = sum(1 for c in dep_classes if c == "ctc")
    o_cnt = sum(1 for c in dep_classes if c == "odc")

    l2a_z = _line_nonneg(IntVal((facts or {}).get("puertoRicoExcludedIncomeCents", 0)), mode)
    l2b_z = If(l2b_raw >= l2b_s911, l2b_raw, l2b_s911)
    l2c_z = _line_nonneg(IntVal((facts or {}).get("form4563ExclusionCents", 0)), mode)

    combat_z = _line_nonneg(IntVal(_box12_sum(inc_w2s, {"Q"})), mode)
    spouse_sch_c_blocked = not is_joint and case.get("scheduleCOwner") == "spouse" and case.get("profit", 0) != 0
    med_waiver_z = _line_nonneg(IntVal(med_ii_all), mode) if case.get("includeMedicaid") is True else IntVal(0)
    ss_wh_z = _line_nonneg(IntVal(sum(w.get("ss", 0) for w in inc_w2s)), mode)
    med_wh_z = _line_nonneg(IntVal(sum(0 if w.get("rrtaComp", 0) > 0 else w.get("med", 0) for w in inc_w2s)), mode)
    rrta_z = _line_nonneg(IntVal(sum(w.get("rrta", 0) for w in inc_w2s)), mode)
    uncoll_raw = _box12_sum(inc_w2s, {"A", "B", "M", "N"})
    uncoll_z = _line_nonneg(IntVal(uncoll_raw), mode)
    tax_lim = case["wsB"] if "wsB" in case else case.get("tax", 0)

    fields, _ = dependent_credits_full_model(
        IntVal(year), BoolVal(is_joint), BoolVal(empty_deps),
        BoolVal(bool(case.get("primaryClaimable", False))), BoolVal(bool(case.get("spouseClaimable", False))),
        BoolVal(facts is not None and deps is not None), BoolVal(med_blocked), BoolVal(bool(case.get("ftc1116", False))),
        IntVal(spec_state), has_struct_z,
        l2a_z, l2b_z, l2c_z, has_s911_z,
        BoolVal(tin_none), BoolVal(tin_miss), BoolVal(dep_miss),
        IntVal(c_cnt), IntVal(o_cnt),
        IntVal(case.get("agi", 0)), IntVal(tax_lim), BoolVal(spouse_sch_c_blocked),
        IntVal(case.get("wages", 0)), IntVal(case.get("profit", 0)),
        IntVal(case.get("schF", 0)), IntVal(case.get("disPen", 0)),
        med_waiver_z, combat_z, IntVal(case.get("halfSe", 0)),
        ss_wh_z, med_wh_z, rrta_z,
        IntVal(case.get("addlMedWh", 0)), IntVal(case.get("addlMedWage", 0)), IntVal(case.get("addlMedSe", 0)),
        uncoll_z, BoolVal(uncoll_raw > 0),
        IntVal(case.get("eic", 0)), IntVal(case.get("excessSs", 0)),
        mode,
    )
    v = concrete_values(fields)
    for k in ("hasSchedule", "hasLine12", "hasLine16a", "hasLine17", "hasLine19", "hasPartIib", "warnClaimable", "warnForm2555", "warnUncollFica"):
        v[k] = bool(v[k])
    fcode = v.pop("findingCode")
    v["finding"] = _FINDING_MAP[fcode]
    v["missingDepNum"] = missing_dep_num if fcode == FIND_MISSING_DEP_FACTS else 0
    v["dependentClasses"] = dep_classes if (v["hasSchedule"] or (not empty_deps and not dep_miss and fcode == FIND_NONE and not v["warnClaimable"] and not tin_none)) else []
    return v
