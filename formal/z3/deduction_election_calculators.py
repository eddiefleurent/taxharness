"""Z3 proofs, killed mutants, and Bun sync replay for deduction, election, and safe-harbor calculators."""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path
from z3 import And, Bools, BoolVal, Ints, IntVal, Not

from common import ROOT, ROUNDING_MODES, CheckError, concrete_values, expect_counterexample, prove
from deduction_election_models import (
    _capital_loss_special_model,
    _charitable_gifts_model,
    _irc_1341_model,
    _schedule_c_breaks_model,
    _section_1045_model,
    _section_83i_model,
    _trader_mtm_model,
)
from deduction_election_models_extra import (
    _elective_deferrals_model,
    _form_8824_section121_model,
    _rental_safe_harbors_model,
    _schedule_c_safe_harbors_model,
    _special_adjustments_model,
    _statutory_exclusions_model,
)

def prove_deduction_election_calculators() -> None:
    for mode in ROUNDING_MODES:
        # 1. Charitable gifts
        mi, cf, cp, cb, af, ab, lf, lb, ef, ec = Ints("cg_mi cg_cf cg_cp cg_cb cg_af cg_ab cg_lf cg_lb cg_ef cg_ec")
        cdom = [And(x >= 0, x <= 20_000_000) for x in (mi, cf, cp, cb, af, ab, lf, lb, ef, ec)]
        clt, arl, lo = Bools("cg_clt cg_arl cg_lo")
        _, law = _charitable_gifts_model(mi, cf, cp, cb, clt, af, ab, arl, lf, lb, lo, ef, ec, mode)
        prove(f"deduction_election charitable-gifts {mode}", [*cdom, Not(law)])
        for mut, flags in (
            ("drop_cga_basis_allocation", (True, True, True)),
            ("art_unrelated_uses_fmv", (True, False, True)),
            ("life_insurance_ignores_owner_gate", (True, True, False)),
        ):
            _, broken = _charitable_gifts_model(mi, cf, cp, cb, BoolVal(flags[0]), af, ab, BoolVal(flags[1]), lf, lb, BoolVal(flags[2]), ef, ec, mode, mut)
            expect_counterexample(f"deduction_election charitable-gifts {mode} {mut} mutant", [*cdom, Not(broken)])

        # 2. Capital loss special
        st, lt, bd = Ints("cls_st cls_lt cls_bd")
        clsdom = [And(x >= 0, x <= 20_000_000) for x in (st, lt, bd)]
        _, law = _capital_loss_special_model(st, lt, bd, mode)
        prove(f"deduction_election capital-loss-special {mode}", [*clsdom, Not(law)])
        for mut in ("bad_debt_as_long_term", "positive_schedule_d_sign"):
            _, broken = _capital_loss_special_model(st, lt, bd, mode, mut)
            expect_counterexample(f"deduction_election capital-loss-special {mode} {mut} mutant", [*clsdom, Not(broken)])

        # 5. Trader MTM
        mp, mb, ap, ab = Ints("tm_mp tm_mb tm_ap tm_ab")
        tmdom = [And(x >= 0, x <= 20_000_000) for x in (mp, mb, ap, ab)]
        _, law = _trader_mtm_model(mp, mb, ap, ab, mode)
        prove(f"deduction_election trader-mtm {mode}", [*tmdom, Not(law)])
        for mut in ("drop_explicit_adjustment", "clamp_net_loss_at_zero"):
            _, broken = _trader_mtm_model(mp, mb, ap, ab, mode, mut)
            expect_counterexample(f"deduction_election trader-mtm {mode} {mut} mutant", [*tmdom, Not(broken)])

        # 6. IRC 1341
        rep, pr, bt, dt = Ints("i1341_r i1341_pr i1341_bt i1341_dt")
        i1341dom = [And(x >= 0, x <= 20_000_000) for x in (rep, pr, bt, dt)]
        _, law = _irc_1341_model(rep, pr, bt, dt, mode)
        prove(f"deduction_election irc-1341 {mode}", [*i1341dom, Not(law)])
        for mut in ("allow_at_or_below_3000", "always_pick_deduction"):
            _, broken = _irc_1341_model(rep, pr, bt, dt, mode, mut)
            expect_counterexample(f"deduction_election irc-1341 {mode} {mut} mutant", [*i1341dom, Not(broken)])

        # 7. Schedule C breaks
        sm, sgm, ssc, spm = Ints("scb_m scb_gm scb_sc scb_pm")
        scbdom = [
            sm >= 0, sm <= 100_000, sgm >= 0, sgm <= 20_000_000,
            ssc >= 0, ssc <= 20_000_000, spm >= 1, spm <= 12,
        ]
        for is_dot in (False, True):
            _, law = _schedule_c_breaks_model(sm, sgm, BoolVal(is_dot), ssc, spm, mode)
            prove(f"deduction_election schedule-c-breaks {mode} dot={is_dot}", [*scbdom, Not(law)])
        for mut, is_dot in (("drop_section195_phaseout", False), ("ignore_dot_80pct_meals", True)):
            _, broken = _schedule_c_breaks_model(sm, sgm, BoolVal(is_dot), ssc, spm, mode, mut)
            expect_counterexample(f"deduction_election schedule-c-breaks {mode} {mut} mutant", [*scbdom, Not(broken)])

        # 8. Statutory exclusions
        se_vars = Ints("se_inj se_pun se_va se_fos se_trv se_rew se_bnk")
        sedom = [And(x >= 0, x <= 20_000_000) for x in se_vars]
        for rep_flag in (False, True):
            _, law = _statutory_exclusions_model(*se_vars, BoolVal(rep_flag), mode)
            prove(f"deduction_election statutory-exclusions {mode} rep={rep_flag}", [*sedom, Not(law)])
        for mut, rep_flag in (("exclude_punitive_damages", True), ("always_subtract_unreported", False)):
            _, broken = _statutory_exclusions_model(*se_vars, BoolVal(rep_flag), mode, mut)
            expect_counterexample(f"deduction_election statutory-exclusions {mode} {mut} mutant", [*sedom, Not(broken)])

        # 10. Rental safe harbors
        rs_stay, rs_b, rs_g, rs_q, rs_r, rs_c = Ints("rs_stay rs_b rs_g rs_q rs_r rs_c")
        rsdom = [
            rs_stay >= 0, rs_stay <= 30,
            rs_b >= 0, rs_b <= 150_000_000,
            rs_g >= 0, rs_g <= 1_200_000_000,
            *[And(x >= 0, x <= 5_000_000) for x in (rs_q, rs_r, rs_c)],
        ]
        for mp_flag in (False, True):
            _, law = _rental_safe_harbors_model(rs_stay, BoolVal(mp_flag), rs_b, rs_g, rs_q, rs_r, rs_c, mode)
            prove(f"deduction_election rental-safe-harbors {mode} mp={mp_flag}", [*rsdom, Not(law)])
        for mut in ("str_allows_8_days", "allow_partial_over_cap"):
            _, broken = _rental_safe_harbors_model(rs_stay, BoolVal(True), rs_b, rs_g, rs_q, rs_r, rs_c, mode, mut)
            expect_counterexample(f"deduction_election rental-safe-harbors {mode} {mut} mutant", [*rsdom, Not(broken)])

        # 11. Schedule C safe harbors
        sh_af, sh_du, sh_dq, sh_ph, sh_pp, sh_cl, sh_ad, sh_ar = Ints("sh_af sh_du sh_dq sh_ph sh_pp sh_cl sh_ad sh_ar")
        shdom = [
            sh_af >= 0, sh_af <= 5_000_000,
            sh_du >= 0, sh_du <= 1_000_000,
            sh_dq >= 1, sh_dq <= 10,
            sh_ph >= 0, sh_ph <= 5_000_000,
            sh_pp >= 0, sh_pp <= 100,
            sh_cl >= 0, sh_cl <= 5_000_000,
            sh_ad >= 0, sh_ad <= 30,
            sh_ar >= 0, sh_ar <= 500_000,
        ]
        away_and_biz, has_afs, clothes_ok, aug_doc = Bools("sh_away_and_biz sh_has_afs sh_clothes_ok sh_aug_doc")
        _, law = _schedule_c_safe_harbors_model(sh_af, away_and_biz, sh_du, sh_dq, has_afs, sh_ph, sh_pp, sh_cl, clothes_ok, sh_ad, sh_ar, mode, aug_documented=aug_doc)
        prove(f"deduction_election schedule-c-safe-harbors {mode}", [*shdom, Not(law)])
        for mut, doc_flag in (
            ("allow_de_minimis_over_cap", True),
            ("allow_augusta_schedule_c_deduction", True),
            ("ignore_augusta_documentation", False),
            ("documentation_gates_schedule_e_exclusion", False),
        ):
            _, broken = _schedule_c_safe_harbors_model(sh_af, BoolVal(True), sh_du, sh_dq, BoolVal(False), sh_ph, sh_pp, sh_cl, BoolVal(True), sh_ad, sh_ar, mode, mut, aug_documented=BoolVal(doc_flag))
            expect_counterexample(f"deduction_election schedule-c-safe-harbors {mode} {mut} mutant", [*shdom, Not(broken)])

        # 12. Special adjustments
        sa_v, sa_m, sa_ra, sa_rb, sa_rm, sa_mg, sa_mr, sa_df, sa_da, sa_ed, sa_hw, sa_hc, sa_hx = Ints(
            "sa_v sa_m sa_ra sa_rb sa_rm sa_mg sa_mr sa_df sa_da sa_ed sa_hw sa_hc sa_hx"
        )
        sadom = [
            sa_rm >= 0, sa_rm <= 500,
            *[And(x >= 0, x <= 20_000_000) for x in (sa_v, sa_m, sa_ra, sa_rb, sa_mg, sa_mr, sa_df, sa_da, sa_ed, sa_hw, sa_hc, sa_hx)],
        ]
        for mil in (False, True):
            _, law = _special_adjustments_model(
                sa_v, sa_m, sa_ra, sa_rb, sa_rm, sa_mg, sa_mr, BoolVal(mil), sa_df, sa_da, sa_ed, mode,
                code_h_wages=sa_hw, code_h_contrib=sa_hc, code_h_excess=sa_hx,
            )
            prove(f"deduction_election special-adjustments {mode} mil={mil}", [*sadom, Not(law)])
        for mut, mil in (
            ("reservist_allows_100_miles", True),
            ("allow_non_military_moving", False),
            ("uncapped_legal_fees", True),
            ("uncapped_section_501c18d", True),
        ):
            _, broken = _special_adjustments_model(
                sa_v, sa_m, sa_ra, sa_rb, sa_rm, sa_mg, sa_mr, BoolVal(mil), sa_df, sa_da, sa_ed, mode, mut,
                code_h_wages=sa_hw, code_h_contrib=sa_hc, code_h_excess=sa_hx,
            )
            expect_counterexample(f"deduction_election special-adjustments {mode} {mut} mutant", [*sadom, Not(broken)])

        # 13. Elective deferrals
        ed_p, ed_s, ed_r, ed_h, ed_age = Ints("ed_p ed_s ed_r ed_h ed_age")
        eddom = [
            ed_p >= 0,
            ed_p <= 10_000_000,
            ed_s >= 0,
            ed_s <= 10_000_000,
            ed_r >= 0,
            ed_r <= 10_000_000,
            ed_h >= 0,
            ed_h <= 10_000_000,
            ed_age >= 20,
            ed_age <= 75,
        ]
        for unc in (False, True):
            _, law = _elective_deferrals_model(ed_p, ed_s, ed_r, ed_age, BoolVal(unc), mode, code_h=ed_h)
            prove(f"deduction_election elective-deferrals {mode} unc={unc}", [*eddom, Not(law)])
        for mut, unc in (
            ("add_roth_excess_to_wages", False),
            ("drop_super_catchup_60_63", False),
            ("ignore_owner_uncertain_suppression", True),
            ("ignore_simple_ira_cap", False),
            ("ignore_section_501c18d_excess", False),
        ):
            _, broken = _elective_deferrals_model(ed_p, ed_s, ed_r, ed_age, BoolVal(unc), mode, mut, code_h=ed_h)
            expect_counterexample(f"deduction_election elective-deferrals {mode} {mut} mutant", [*eddom, Not(broken)])

    # Mode-independent integer-cent models:
    # 3. Section 1045
    p, b, rc, dd = Ints("s1045_p s1045_b s1045_rc s1045_dd")
    s1045dom = [p >= 0, p <= 50_000_000, b >= 0, b <= 50_000_000, rc >= 1, rc <= 50_000_000, dd >= -10, dd <= 120]
    for q, h in ((True, True), (False, True), (True, False)):
        _, law = _section_1045_model(p, b, rc, BoolVal(q), BoolVal(h), dd)
        prove(f"deduction_election section-1045 qsbs={q} held={h}", [*s1045dom, Not(law)])
    for mut, q in (("ignore_60day_window", True), ("ignore_qsbs_gate", False), ("drop_basis_reduction", True)):
        _, broken = _section_1045_model(p, b, rc, BoolVal(q), BoolVal(True), dd, mut)
        expect_counterexample(f"deduction_election section-1045 {mut} mutant", [*s1045dom, Not(broken)])

    # 4. Section 83(i)
    gg, hh, sf83, sfr, edelta = Ints("s83_gg s83_hh s83_sf83 s83_sfr s83_edelta")
    s83dom = [*(And(x >= 0, x <= 20_000_000) for x in (gg, hh, sf83, sfr)), edelta >= -15, edelta <= 60]
    for hf, he in ((False, False), (True, False), (True, True)):
        _, law = _section_83i_model(gg, hh, BoolVal(hf), sf83, sfr, elec_delta=edelta, has_elec=BoolVal(he))
        prove(f"deduction_election section-83i hasFact={hf} hasElec={he}", [*s83dom, Not(law)])
    for mut, hf, he in (
        ("suppress_hh_warning", False, False),
        ("emit_gg_despite_83i_fact", True, False),
        ("allow_late_83i_election", True, True),
    ):
        _, broken = _section_83i_model(gg, hh, BoolVal(hf), sf83, sfr, mut, elec_delta=edelta, has_elec=BoolVal(he))
        expect_counterexample(f"deduction_election section-83i {mut} mutant", [*s83dom, Not(broken)])

    # 9. Form 8824 + Section 121 (Rev. Proc. 2005-14)
    f88_vars = Ints("f88_rg f88_nb f88_rc f88_u1250 f88_cap f88_rb f88_bp f88_la f88_ee f88_cb f88_lr")
    f88dom = [And(x >= 0, x <= 50_000_000) for x in f88_vars]
    for is_r in (True, False):
        _, law = _form_8824_section121_model(
            f88_vars[0], f88_vars[1], BoolVal(is_r), *f88_vars[2:],
        )
        prove(f"deduction_election form-8824-section121 isReal={is_r}", [*f88dom, Not(law)])
    fmv, basis, boot, assumed, expenses, cash, relieved = Ints("f88_fmv f88_basis f88_boot f88_assumed f88_expenses f88_cash f88_relieved")
    paid, received = basis + boot + assumed + expenses, fmv + cash + relieved
    swap, _ = _form_8824_section121_model(received - paid, f88_vars[1], BoolVal(True), *f88_vars[2:5], basis, boot, assumed, expenses, cash, relieved)
    prove("deduction_election form-8824-section121 replacement basis is its value less the deferred gain (IRC 1031(d))", [
        *f88dom, *(x >= 0 for x in (fmv, basis, boot, assumed, expenses, cash, relieved)), received >= paid,
        Not(swap["newBasisCents"] == fmv - swap["deferredGainCents"]),
    ])
    for mut in ("exclude_depreciation_under_121", "drop_boot_offset_by_121"):
        _, broken = _form_8824_section121_model(
            f88_vars[0], f88_vars[1], BoolVal(True), *f88_vars[2:], mut,
        )
        expect_counterexample(f"deduction_election form-8824-section121 {mut} mutant", [*f88dom, Not(broken)])


def replay_deduction_election_calculators() -> None:
    cases: list[dict] = []
    for mode in ROUNDING_MODES:
        # 1. Charitable gifts
        for vals in (
            (1000, 10_000_000, 4_000_000, 3_000_000, True, 2_000_000, 800_000, True, 500_000, 300_000, True, 1_000_000, 200_000),
            (250, 5_000_000, 2_000_000, 1_500_000, False, 2_000_000, 800_000, False, 500_000, 300_000, False, 0, 0),
        ):
            fields, _ = _charitable_gifts_model(
                IntVal(vals[0]), IntVal(vals[1]), IntVal(vals[2]), IntVal(vals[3]), BoolVal(vals[4]),
                IntVal(vals[5]), IntVal(vals[6]), BoolVal(vals[7]),
                IntVal(vals[8]), IntVal(vals[9]), BoolVal(vals[10]),
                IntVal(vals[11]), IntVal(vals[12]), mode,
            )
            cases.append(dict(kind="charitableGifts", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # 2. Capital loss special
        for vals in ((300_000, 700_000, 250_000), (0, 500_049, 100_050)):
            fields, _ = _capital_loss_special_model(*[IntVal(v) for v in vals], mode)
            cases.append(dict(kind="capitalLossSpecial", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # 5. Trader MTM
        for vals in ((10_000_000, 8_000_000, 1_500_000, 2_000_000), (3_000_000, 5_000_000, 0, 500_000)):
            fields, _ = _trader_mtm_model(*[IntVal(v) for v in vals], mode)
            cases.append(dict(kind="traderMtm", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # 6. IRC 1341
        for vals in ((500_000, 150_000, 1_000_000, 880_000), (500_000, 90_000, 1_000_000, 880_000), (300_000, 100_000, 1_000_000, 900_000)):
            fields, _ = _irc_1341_model(*[IntVal(v) for v in vals], mode)
            cases.append(dict(kind="irc1341", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # 7. Schedule C breaks
        for vals in ((1_500, 200_000, False, 5_200_000, 4), (500, 150_000, True, 4_000_000, 7)):
            fields, _ = _schedule_c_breaks_model(IntVal(vals[0]), IntVal(vals[1]), BoolVal(vals[2]), IntVal(vals[3]), IntVal(vals[4]), mode)
            cases.append(dict(kind="scheduleCBreaks", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # 8. Statutory exclusions
        for vals in ((2_000_000, 500_000, 1_000_000, 300_000, 100_000, 50_000, 25_000, True), (500_000, 100_000, 0, 0, 0, 0, 0, False)):
            fields, _ = _statutory_exclusions_model(*[IntVal(v) for v in vals[:7]], BoolVal(vals[7]), mode)
            cases.append(dict(kind="statutoryExclusions", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # 10. Rental safe harbors
        for vals in ((5, True, 40_000_000, 50_000_000, 500_000, 200_000, 50_000), (8, True, 40_000_000, 50_000_000, 900_000, 200_000, 50_000)):
            fields, _ = _rental_safe_harbors_model(IntVal(vals[0]), BoolVal(vals[1]), *[IntVal(v) for v in vals[2:]], mode)
            cases.append(dict(kind="rentalSafeHarbors", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # 11. Schedule C safe harbors
        for vals in (
            (120_000, True, 200_000, 2, False, 120_000, 60, 80_000, True, 10, 50_000, True, True),
            (120_000, False, 300_000, 1, False, 120_000, 50, 80_000, False, 10, 50_000, False, True),
            (120_000, True, 200_000, 1, False, 120_000, 50, 80_000, True, 10, 50_000, True, False),
        ):
            fields, _ = _schedule_c_safe_harbors_model(
                IntVal(vals[0]), BoolVal(vals[1]), IntVal(vals[2]), IntVal(vals[3]), BoolVal(vals[4]),
                IntVal(vals[5]), IntVal(vals[6]), IntVal(vals[7]), BoolVal(vals[8]), IntVal(vals[9]), IntVal(vals[10]), mode,
                aug_documented=BoolVal(vals[11] and vals[12]),
            )
            cases.append(dict(kind="scheduleCSafeHarbors", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # 12. Special adjustments
        for vals in (
            (300_000, 100_000, 50_000, 20_000, 150, 400_000, 100_000, True, 250_000, 200_000, 60_000, 4_000_000, 800_000, 0),
            (300_000, 100_000, 0, 0, 100, 400_000, 0, False, 100_000, 200_000, 30_000, 2_000_000, 600_050, 200_000),
            (0, 0, 0, 0, 0, 0, 0, False, 0, 0, 0, 1_500_050, 500_000, 0),
        ):
            fields, _ = _special_adjustments_model(
                *[IntVal(v) for v in vals[:7]], BoolVal(vals[7]), *[IntVal(v) for v in vals[8:11]], mode,
                code_h_wages=IntVal(vals[11]), code_h_contrib=IntVal(vals[12]), code_h_excess=IntVal(vals[13]),
            )
            cases.append(dict(kind="specialAdjustments", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # 13. Elective deferrals
        for vals in (
            (2_500_000, 0, 500_000, 45, False, 0),
            (3_000_000, 0, 600_000, 61, False, 0),
            (2_800_000, 0, 200_000, 45, True, 0),
            (0, 2_000_000, 0, 40, False, 0),
            (0, 3_400_000, 0, 61, False, 0),
            (1_000_000, 1_800_000, 0, 40, False, 0),
            (2_000_000, 0, 0, 45, False, 600_000),
            (1_800_000, 0, 400_000, 45, False, 500_000),
            (0, 1_800_000, 0, 40, False, 700_000),
        ):
            fields, _ = _elective_deferrals_model(
                IntVal(vals[0]), IntVal(vals[1]), IntVal(vals[2]), IntVal(vals[3]), BoolVal(vals[4]), mode, code_h=IntVal(vals[5]),
            )
            cases.append(dict(kind="electiveDeferrals", mode=mode, values=list(vals), expected=concrete_values(fields)))

    # Mode-independent vectors
    for vals in ((10_000_000, 2_000_000, 9_000_000, True, True, 30), (10_000_000, 2_000_000, 9_000_000, True, True, 75), (10_000_000, 2_000_000, 9_000_000, False, True, 30)):
        fields, _ = _section_1045_model(IntVal(vals[0]), IntVal(vals[1]), IntVal(vals[2]), BoolVal(vals[3]), BoolVal(vals[4]), IntVal(vals[5]))
        cases.append(dict(kind="section1045", mode="cents", values=list(vals), expected=concrete_values(fields)))

    for vals in (
        (500_000, 200_000, False, 100_000, 50_000, False, 0),
        (500_000, 0, True, 0, 50_000, True, 30),
        (500_000, 0, True, 0, 0, True, 31),
        (0, 0, True, 0, 0, True, -1),
    ):
        fields, _ = _section_83i_model(
            IntVal(vals[0]), IntVal(vals[1]), BoolVal(vals[2]), IntVal(vals[3]), IntVal(vals[4]),
            has_elec=BoolVal(vals[5]), elec_delta=IntVal(vals[6]),
        )
        cases.append(dict(kind="section83i", mode="cents", values=list(vals), expected=concrete_values(fields)))

    for vals in (
        (40_000_000, 10_000_000, True, 0, 5_000_000, 25_000_000, 20_000_000, 0, 0, 0, 10_000_000, 0),
        (40_000_000, 30_000_000, True, 0, 5_000_000, 25_000_000, 20_000_000, 0, 0, 0, 30_000_000, 0),
        *((*head, is_real, *tail) for is_real in (True, False) for head, tail in (
            ((-1_500_000, 0), (0, 0, 25_000_000, 30_000_000, 100_000, 0, 50_000, 0, 200_000)),
            ((4_000_000, 1_000_000), (1_500_000, 2_500_000, 25_000_000, 10_000_000, 0, 700_000, 0, 1_000_000, 300_000)),
            ((4_000_000, 1_000_000), (0, 500_000, 0, 10_000_000, 0, 0, 0, 1_000_000, 0)),
            ((4_000_000, 9_000_000), (1_000_000, 0, 2_000_000, 10_000_000, 0, 0, 0, 9_000_000, 0)),
        )),
    ):
        fields, _ = _form_8824_section121_model(IntVal(vals[0]), IntVal(vals[1]), BoolVal(vals[2]), *[IntVal(v) for v in vals[3:]])
        cases.append(dict(kind="form8824Section121", mode="cents", values=list(vals), expected=concrete_values(fields)))

    runner = Path(__file__).with_name("bun_sync_deduction_elections.js")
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
        raise CheckError(3, f"deduction, election, and safe-harbor calculators Bun replay failed: {exc}") from exc
    if result.returncode or result.stdout.strip() != str(len(cases)):
        raise CheckError(3, f"deduction, election, and safe-harbor calculators engine drift: {result.stderr or result.stdout}")
    print(f"  deduction, election, and safe-harbor calculators replay: {len(cases)} engine cases")
    capture = os.environ.get("TAXHARNESS_DEDUCTION_ELECTIONS_CAPTURE")
    if capture:
        Path(capture).write_text(json.dumps(cases))
