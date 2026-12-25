"""Z3 proofs, killed mutants, and Bun sync replay for specialty income and exclusion calculators."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from z3 import And, BoolVal, Ints, IntVal, Not

from common import ROOT, ROUNDING_MODES, CheckError, concrete_values, expect_counterexample, prove
from specialty_income_models import (
    _farm_schedule_model,
    _form_4684_model,
    _health_exclusions_model,
    _involuntary_conversion_model,
    _occupation_model,
    _oil_gas_model,
    _opportunity_zones_model,
    _vehicles_costseg_model,
)

def prove_specialty_income_calculators() -> None:
    for mode in ROUNDING_MODES:
        # 1. Form 4684
        b, i, fb, fa, agi, bb, bi = Ints("f4684_b f4684_i f4684_fb f4684_fa f4684_agi f4684_bb f4684_bi")
        dom = [And(x >= 0, x <= 100_000_000) for x in (b, i, fb, fa, agi, bb, bi)]
        for is_fed, is_qual, pm in ((False, False, True), (True, False, True), (True, True, False)):
            _, law = _form_4684_model(b, i, fb, fa, agi, BoolVal(is_fed), BoolVal(is_qual), bb, bi, BoolVal(pm), mode)
            prove(f"specialty_income form-4684 {mode} fed={is_fed} qual={is_qual} pm={pm}", [*dom, Not(law)])
        for mut, flags in (
            ("drop_event_floor", (True, True, True)),
            ("drop_nonfederal_gain_cap", (False, False, True)),
            ("drop_agi_floor", (True, False, True)),
            ("ignore_profit_motive", (True, False, False)),
        ):
            _, broken = _form_4684_model(b, i, fb, fa, agi, BoolVal(flags[0]), BoolVal(flags[1]), bb, bi, BoolVal(flags[2]), mode, mut)
            expect_counterexample(f"specialty_income form-4684 {mode} {mut} mutant", [*dom, Not(broken)])

        # 2. Occupation rules (402(l) + Clergy 107(2))
        p1, t1, p2, t2, al, ex, fv = Ints("occ_p1 occ_t1 occ_p2 occ_t2 occ_al occ_ex occ_fv")
        odom = [And(x >= 0, x <= 50_000_000) for x in (p1, t1, p2, t2, al, ex, fv)]
        for f4361 in (False, True):
            _, law = _occupation_model(p1, t1, p2, t2, al, ex, fv, BoolVal(f4361), mode)
            prove(f"specialty_income occupation-rules {mode} form4361={f4361}", [*odom, Not(law)])
        for mut, f4361 in (
            ("drop_402l_cap", False),
            ("drop_clergy_fmv_cap", False),
            ("drop_excess_housing", False),
            ("ignore_form_4361", True),
        ):
            _, broken = _occupation_model(p1, t1, p2, t2, al, ex, fv, BoolVal(f4361), mode, mut)
            expect_counterexample(f"specialty_income occupation-rules {mode} {mut} mutant", [*odom, Not(broken)])

        # 3. Farm schedule (Schedule F + Schedule J)
        fg, fce, fpc, foe, ef, ec, bti = Ints("farm_g farm_ce farm_pc farm_oe farm_ef farm_ec farm_bti")
        fdom = [And(x >= 0, x <= 50_000_000) for x in (fg, fce, fpc, foe, ef, ec, bti)]
        _, law = _farm_schedule_model(fg, fce, fpc, foe, ef, ec, bti, mode)
        prove(f"specialty_income farm-schedule {mode}", [*fdom, Not(law)])
        for mut in ("drop_conservation_25pct_cap", "schedule_j_ordinary_only"):
            _, broken = _farm_schedule_model(fg, fce, fpc, foe, ef, ec, bti, mode, mut)
            expect_counterexample(f"specialty_income farm-schedule {mode} {mut} mutant", [*fdom, Not(broken)])

        # 4. Oil & gas breaks
        g1, o1, i1, c1, g2, o2, c2, tb = Ints("og_g1 og_o1 og_i1 og_c1 og_g2 og_o2 og_c2 og_tb")
        ogdom = [And(x >= 0, x <= 50_000_000) for x in (g1, o1, i1, c1, g2, o2, c2, tb)]
        for amort in (False, True):
            _, law = _oil_gas_model(g1, o1, i1, c1, BoolVal(amort), g2, o2, c2, tb, mode)
            prove(f"specialty_income oil-gas-breaks {mode} amort={amort}", [*ogdom, Not(law)])
        for mut, amort in (
            ("cost_depletion_consumes_65pct_cap", False),
            ("drop_property_net_income_limit", False),
            ("drop_idc_amortization", True),
        ):
            _, broken = _oil_gas_model(g1, o1, i1, c1, BoolVal(amort), g2, o2, c2, tb, mode, mut)
            expect_counterexample(f"specialty_income oil-gas-breaks {mode} {mut} mutant", [*ogdom, Not(broken)])

        # 5. Form 4562 vehicles & cost segregation
        py, bup, e179, rdep, f5, bc, p179 = Ints("v_py v_bup v_e179 v_rdep v_f5 v_bc v_p179")
        vdom = [
            py >= 2018, py <= 2022, bup >= 0, bup <= 100,
            *[And(x >= 0, x <= 50_000_000) for x in (e179, rdep, f5, bc, p179)],
        ]
        for sc in (True, False):
            _, law = _vehicles_costseg_model(py, bup, e179, rdep, f5, bc, p179, mode, study_completed=BoolVal(sc))
            prove(f"specialty_income form-4562-vehicles-costseg {mode} study={sc}", [*vdom, Not(law)])
        for mut, sc in (
            ("pre2022_uses_tax_year_cap", True),
            ("zero_costseg_179", True),
            ("drop_50pct_use_rule", True),
            ("drop_heavy_suv_cap", True),
            ("ignore_study_completed", False),
        ):
            _, broken = _vehicles_costseg_model(py, bup, e179, rdep, f5, bc, p179, mode, mut, study_completed=BoolVal(sc))
            expect_counterexample(f"specialty_income form-4562-vehicles-costseg {mode} {mut} mutant", [*vdom, Not(broken)])

        # 6. Health exclusions
        gadb, days, costs, reimb, dp1, dp2, hic, hiv = Ints("h_g h_d h_c h_r h_dp1 h_dp2 h_hic h_hiv")
        hdom = [
            days >= 0, days <= 366,
            *[And(x >= 0, x <= 20_000_000) for x in (gadb, costs, reimb, dp1, dp2, hic, hiv)],
        ]
        for lic, acc in ((True, False), (False, True)):
            _, law = _health_exclusions_model(gadb, days, costs, reimb, BoolVal(lic), dp1, dp2, hic, hiv, BoolVal(acc), mode)
            prove(f"specialty_income health-exclusions {mode} lic={lic} acc={acc}", [*hdom, Not(law)])
        for mut, lic, acc in (
            ("reset_dependent_ltc_prior_used", True, False),
            ("allow_unlicensed_viatical", False, False),
            ("drop_home_improvement_value_offset", True, False),
        ):
            _, broken = _health_exclusions_model(gadb, days, costs, reimb, BoolVal(lic), dp1, dp2, hic, hiv, BoolVal(acc), mode, mut)
            expect_counterexample(f"specialty_income health-exclusions {mode} {mut} mutant", [*hdom, Not(broken)])

        # 7. Involuntary conversion (IRC 1033)
        ig, iu, ie, ib, is121, irc = Ints("ic_g ic_u ic_e ic_b ic_s ic_rc")
        icdom = [And(x >= 0, x <= 50_000_000) for x in (ig, iu, ie, ib, is121, irc)]
        for is_rd, edef in ((True, True), (False, True), (True, False)):
            _, law = _involuntary_conversion_model(ig, iu, ie, ib, is121, irc, BoolVal(is_rd), BoolVal(edef), mode)
            prove(f"specialty_income involuntary-conversion {mode} resDis={is_rd} elect={edef}", [*icdom, Not(law)])
        for mut, is_rd, edef in (
            ("zero_replacement_recognizes_full_gain", False, True),
            ("drop_section121_coordination", True, True),
            ("drop_unscheduled_disaster_gate", False, False),
        ):
            _, broken = _involuntary_conversion_model(ig, iu, ie, ib, is121, irc, BoolVal(is_rd), BoolVal(edef), mode, mut)
            expect_counterexample(f"specialty_income involuntary-conversion {mode} {mut} mutant", [*icdom, Not(broken)])

        # 8. Opportunity zones (IRC 1400Z-2)
        blt, lg, rd, dd, ilt = Ints("oz_b oz_lg oz_rd oz_dd oz_i")
        ozdom = [
            dd >= -30, dd <= 365,
            *[And(x >= 0, x <= 50_000_000) for x in (blt, lg, rd, ilt)],
        ]
        for h7 in (False, True):
            _, law = _opportunity_zones_model(blt, lg, rd, dd, ilt, BoolVal(h7), mode)
            prove(f"specialty_income opportunity-zones {mode} held7yr={h7}", [*ozdom, Not(law)])
        for mut, h7 in (
            ("omit_inclusion_from_ending_holdings", False),
            ("drop_180_day_window", False),
            ("drop_7yr_step_up", True),
        ):
            _, broken = _opportunity_zones_model(blt, lg, rd, dd, ilt, BoolVal(h7), mode, mut)
            expect_counterexample(f"specialty_income opportunity-zones {mode} {mut} mutant", [*ozdom, Not(broken)])


def replay_specialty_income_calculators() -> None:
    cases: list[dict] = []
    for mode in ROUNDING_MODES:
        # 1. Form 4684 vectors
        for vals in (
            (1_000_000, 2_500_000, 2_500_000, 0, 10_000_000, False, False, 1_200_000, 200_000, True),
            (5_000_000, 1_000_000, 5_000_000, 1_000_000, 10_000_000, True, False, 800_000, 0, False),
            (3_000_050, 500_000, 3_000_050, 500_000, 8_000_000, True, True, 500_050, 100_000, True),
        ):
            fields, _ = _form_4684_model(
                IntVal(vals[0]), IntVal(vals[1]), IntVal(vals[2]), IntVal(vals[3]), IntVal(vals[4]),
                BoolVal(vals[5]), BoolVal(vals[6]), IntVal(vals[7]), IntVal(vals[8]), BoolVal(vals[9]), mode,
            )
            cases.append(dict(kind="form4684", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # 2. Occupation rules vectors
        for vals in (
            (250_000, 400_000, 150_000, 300_000, 2_400_000, 1_800_000, 2_000_000, False),
            (100_050, 90_000, 500_000, 500_000, 2_400_000, 2_500_000, 2_100_000, True),
        ):
            fields, _ = _occupation_model(
                *[IntVal(v) for v in vals[:7]], BoolVal(vals[7]), mode,
            )
            cases.append(dict(kind="occupation", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # 3. Farm schedule vectors
        for vals in (
            (10_000_000, 3_000_000, 500_000, 2_000_000, 6_000_000, 3_000_000, 2_000_000),
            (4_000_050, 800_050, 0, 1_000_000, 3_000_000, 0, 1_500_000),
        ):
            fields, _ = _farm_schedule_model(*[IntVal(v) for v in vals], mode)
            cases.append(dict(kind="farm", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # 4. Oil & gas breaks vectors
        for vals in (
            (10_000_000, 1_000_000, 0, 2_000_000, False, 8_000_000, 1_000_000, 100_000, 2_000_000),
            (5_000_000, 500_000, 1_000_000, 100_000, True, 6_000_000, 500_000, 100_000, 1_000_000),
        ):
            fields, _ = _oil_gas_model(
                IntVal(vals[0]), IntVal(vals[1]), IntVal(vals[2]), IntVal(vals[3]), BoolVal(vals[4]),
                IntVal(vals[5]), IntVal(vals[6]), IntVal(vals[7]), IntVal(vals[8]), mode,
            )
            cases.append(dict(kind="oilGas", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # 5. Form 4562 vehicles & cost segregation vectors
        for vals in (
            (2020, 100, 4_000_000, 1_000_000, 5_000_000, 50_000_000, 4_000_000, True),
            (2022, 50, 4_000_000, 1_000_000, 10_000_000, 40_000_000, 12_000_000, True),
            (2020, 100, 4_000_000, 1_000_000, 5_000_000, 50_000_000, 4_000_000, False),
        ):
            fields, _ = _vehicles_costseg_model(*[IntVal(v) for v in vals[:7]], mode, study_completed=BoolVal(vals[7]))
            cases.append(dict(kind="vehiclesCostSeg", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # 6. Health exclusions vectors
        for vals in (
            (5_000_000, 100, 3_500_000, 500_000, True, 300_000, 300_000, 1_000_000, 400_000, False),
            (5_000_000, 100, 3_500_000, 0, False, 200_000, 150_000, 1_000_000, 800_000, True),
        ):
            fields, _ = _health_exclusions_model(
                IntVal(vals[0]), IntVal(vals[1]), IntVal(vals[2]), IntVal(vals[3]), BoolVal(vals[4]),
                IntVal(vals[5]), IntVal(vals[6]), IntVal(vals[7]), IntVal(vals[8]), BoolVal(vals[9]), mode,
            )
            cases.append(dict(kind="healthExclusions", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # 7. Involuntary conversion vectors
        for vals in (
            (20_000_000, 0, 0, 8_000_000, 0, 0, False, True),
            (70_000_000, 5_000_000, 1_000_000, 20_000_000, 25_000_000, 30_000_000, True, True),
            (30_000_000, 2_000_000, 0, 15_000_000, 0, 20_000_000, False, False),
        ):
            fields, _ = _involuntary_conversion_model(
                *[IntVal(v) for v in vals[:6]], BoolVal(vals[6]), BoolVal(vals[7]), mode,
            )
            cases.append(dict(kind="involuntaryConversion", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # 8. Opportunity zones vectors
        for vals in (
            (5_000_000, 2_000_000, 1_500_000, 90, 2_000_000, True),
            (4_000_000, 2_000_000, 2_000_000, 200, 1_000_000, False),
        ):
            fields, _ = _opportunity_zones_model(
                *[IntVal(v) for v in vals[:5]], BoolVal(vals[5]), mode,
            )
            cases.append(dict(kind="opportunityZones", mode=mode, values=list(vals), expected=concrete_values(fields)))

    runner = Path(__file__).with_name("bun_sync_specialty_income.js")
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
        raise CheckError(3, f"specialty income and exclusion calculators Bun replay failed: {exc}") from exc
    if result.returncode or result.stdout.strip() != str(len(cases)):
        raise CheckError(3, f"specialty income and exclusion calculators engine drift: {result.stderr or result.stdout}")
    print(f"  specialty income and exclusion calculators replay: {len(cases)} engine cases")
