"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/federal-state-allocations.ts."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not, Or

from common import (
    ROOT,
    ROUNDING_MODES,
    CheckError,
    _alloc_prop_z3,
    _max0,
    _min2,
    _round_nonneg,
    concrete_values,
    expect_counterexample,
    prove,
    z3_abs,
    z3_apply,
    z3_signed_dollars,
    z3_signed_half_up,
)
from form_6251 import AMT_PARAMS, _amt_schedule_tax_z3


def _round_signed(num, den, mode: str):
    return z3_signed_half_up(num, den) if mode == "cents" else z3_signed_dollars(num, den)


def _rents_model(raw_p, raw_s, sch_e, royalties, mode: str, mutant: str | None = None):
    net_rents = _max0(sch_e - royalties)
    total_raw = raw_p + raw_s
    cap = total_raw if mutant == "drop_net_cap" else _min2(total_raw, net_rents)
    (p, s), _ = _alloc_prop_z3(cap, [raw_p, raw_s], mode)
    out_p = If(total_raw > 0, p, IntVal(0))
    out_s = If(total_raw > 0, s, IntVal(0))
    law = And(
        out_p >= 0,
        out_s >= 0,
        out_p <= raw_p,
        out_s <= raw_s,
        out_p + out_s <= _min2(total_raw, net_rents),
        Implies(total_raw == 0, And(out_p == 0, out_s == 0)),
        Implies(net_rents == 0, And(out_p == 0, out_s == 0)),
        Implies(And(BoolVal(mode == "cents"), total_raw > 0), out_p + out_s == _min2(total_raw, net_rents)),
    )
    return dict(primaryNetMiscRentsCents=out_p, spouseNetMiscRentsCents=out_s), law


def _ss_taxable_model(p_gross, s_gross, taxable, mode: str, mutant: str | None = None):
    total_gross = p_gross + s_gross
    (p, s), _ = _alloc_prop_z3(taxable, [p_gross, s_gross], mode)
    cond = And(total_gross > 0, taxable > 0)
    out_p = If(cond, taxable if mutant == "give_all_to_primary" else p, IntVal(0))
    out_s = If(cond, s, IntVal(0))
    law = And(
        out_p >= 0,
        out_s >= 0,
        out_p <= p_gross,
        out_s <= s_gross,
        out_p + out_s <= _max0(taxable),
        Implies(Or(total_gross == 0, taxable <= 0), And(out_p == 0, out_s == 0)),
        Implies(
            And(BoolVal(mode == "cents"), total_gross > 0, taxable > 0, taxable <= total_gross),
            out_p + out_s == taxable,
        ),
    )
    return dict(primarySocialSecurityTaxableCents=out_p, spouseSocialSecurityTaxableCents=out_s), law


def _spouse_share_model(owner_code, cents, mode: str, mutant: str | None = None):
    half = cents if mutant == "full_joint" else z3_apply(cents, IntVal(1), IntVal(2), mode)
    share = If(owner_code == 1, cents, If(owner_code == 2, half, IntVal(0)))
    law = And(
        Implies(owner_code == 0, share == 0),
        Implies(owner_code == 1, share == cents),
        Implies(owner_code == 2, share == z3_apply(cents, IntVal(1), IntVal(2), mode)),
        Implies(And(owner_code == 2, cents >= 0), And(share >= 0, share <= cents + (100 if mode == "wholeDollar" else 1))),
    )
    return dict(spouseShareCents=share), law


def _joint_capital_model(p_owned, s_owned, joint_raw, mode: str, mutant: str | None = None):
    joint_p = z3_apply(joint_raw, IntVal(1), IntVal(2), mode)
    raw_p = p_owned + joint_p
    raw_s = s_owned + (joint_p if mutant == "duplicate_half" else joint_raw - joint_p)
    law = And(
        raw_p + raw_s == p_owned + s_owned + joint_raw,
        Implies(joint_raw == 0, And(raw_p == p_owned, raw_s == s_owned)),
    )
    return dict(rawPrimaryCapitalCents=raw_p, rawSpouseCapitalCents=raw_s), law


def _capital_alloc_model(raw_p, raw_s, combined, allowable, mode: str, mutant: str | None = None):
    attributed = raw_p + raw_s

    def scaled(raw_v):
        sign = IntVal(1) if mutant == "drop_sign" else If(combined < 0, IntVal(-1), IntVal(1))
        den = If(combined == 0, IntVal(1), z3_abs(combined))
        return If(combined == 0, raw_v, _round_signed(allowable * raw_v * sign, den, mode))

    disallowed = If(And(combined < 0, allowable > combined), allowable - combined, IntVal(0))
    both_losses = -raw_p - raw_s
    both_den = If(both_losses > 0, both_losses, IntVal(1))
    p_loss_share = If(
        And(raw_p < 0, raw_s < 0),
        _round_signed(disallowed * (-raw_p), both_den, mode),
        IntVal(0),
    )
    if mutant == "drop_disallowed_path":
        p_out = scaled(raw_p)
        s_out = If(combined == 0, raw_s, scaled(attributed) - p_out)
    else:
        p_out = If(
            And(disallowed > 0, raw_p >= 0, raw_s < 0),
            raw_p,
            If(
                And(disallowed > 0, raw_p < 0, raw_s >= 0),
                raw_p + disallowed,
                If(And(disallowed > 0, raw_p < 0, raw_s < 0), raw_p + p_loss_share, scaled(raw_p)),
            ),
        )
        s_out = If(
            And(disallowed > 0, raw_p >= 0, raw_s < 0),
            raw_s + disallowed,
            If(
                And(disallowed > 0, raw_p < 0, raw_s >= 0),
                raw_s,
                If(
                    And(disallowed > 0, raw_p < 0, raw_s < 0),
                    allowable - p_out,
                    If(combined == 0, raw_s, scaled(attributed) - p_out),
                ),
            ),
        )
    same_sum = attributed == combined
    law = And(
        Implies(combined == 0, And(p_out == raw_p, s_out == raw_s)),
        Implies(And(same_sum, disallowed > 0, raw_p >= 0, raw_s < 0), And(p_out == raw_p, p_out + s_out == allowable)),
        Implies(And(same_sum, disallowed > 0, raw_p < 0, raw_s >= 0), And(s_out == raw_s, p_out + s_out == allowable)),
        Implies(And(disallowed > 0, raw_p < 0, raw_s < 0), p_out + s_out == allowable),
        Implies(And(disallowed == 0, combined != 0), p_out + s_out == scaled(attributed)),
        Implies(
            And(same_sum, disallowed == 0, combined != 0, BoolVal(mode == "cents")),
            p_out + s_out == allowable,
        ),
        Implies(
            And(same_sum, disallowed == 0, combined < 0, allowable == combined, BoolVal(mode == "cents")),
            And(p_out == raw_p, s_out == raw_s),
        ),
    )
    return dict(primaryCapitalGainLossCents=p_out, spouseCapitalGainLossCents=s_out), law


def _student_loan_model(deduction, p_weight, s_weight, includes_spouse, mode: str, mutant: str | None = None):
    total_w = p_weight + s_weight
    den = If(total_w > 0, total_w, IntVal(1))
    p_out = If(
        deduction <= 0,
        IntVal(0),
        If(total_w > 0, _round_signed(deduction * p_weight, den, mode), deduction),
    )
    if mutant == "always_spouse_residual":
        s_out = deduction - p_out
    else:
        s_out = If(includes_spouse, deduction - p_out, IntVal(0))
    law = And(
        Implies(deduction <= 0, p_out == 0),
        Implies(And(deduction == 0), And(p_out == 0, s_out == 0)),
        Implies(Not(includes_spouse), s_out == 0),
        Implies(And(deduction > 0, includes_spouse), p_out + s_out == deduction),
        Implies(And(deduction > 0, total_w == 0), And(p_out == deduction, s_out == 0)),
        Implies(
            And(deduction > 0, p_weight >= 0, s_weight >= 0, BoolVal(mode == "cents")),
            And(p_out >= 0, p_out <= deduction, Implies(includes_spouse, And(s_out >= 0, s_out <= deduction))),
        ),
    )
    return (
        dict(
            primaryStudentLoanInterestDeductionCents=p_out,
            spouseStudentLoanInterestDeductionCents=s_out,
        ),
        law,
    )


def _adjusted_tmt_model(amti, ftc, ex_cents, phaseout_thresh, rate28_thresh, phaseout_pct, mode: str, mutant: str | None = None):
    floor = IntVal(1 if mutant == "floor_phaseout_excess_at_one" else 0)
    reduction = _round_nonneg(If(amti > phaseout_thresh, amti - phaseout_thresh, floor) * phaseout_pct, 100, mode)
    exemption = ex_cents if mutant == "drop_phaseout" else _max0(ex_cents - reduction)
    excess = _max0(amti - exemption)
    line7 = _amt_schedule_tax_z3(excess, rate28_thresh, mode)
    tmt = line7 - ftc if mutant == "drop_ftc_floor" else _max0(line7 - ftc)
    law = And(
        tmt >= 0,
        tmt <= line7,
        Implies(amti <= ex_cents, And(exemption == ex_cents, excess == 0, tmt == 0)),
        Implies(amti <= phaseout_thresh, exemption == ex_cents),
        Implies(amti > phaseout_thresh, exemption <= ex_cents),
        Implies(amti >= phaseout_thresh + 4 * ex_cents, exemption == 0),
        Implies(ftc >= line7, tmt == 0),
    )
    return dict(adjustedTmtCents=tmt), law


def prove_federal_state_allocations() -> None:
    for mode in ROUNDING_MODES:
        rp, rs, se, roy = [Int(f"rent_{n}_{mode}") for n in ("p", "s", "se", "roy")]
        dom_r = [And(v >= 0, v <= 5_000_000) for v in (rp, rs, roy)] + [se >= -5_000_000, se <= 5_000_000]
        _, law_r = _rents_model(rp, rs, se, roy, mode)
        prove(f"Federal-state allocateNetMiscRentsCents ({mode})", [*dom_r, Not(law_r)])
        _, bad_r = _rents_model(rp, rs, se, roy, mode, mutant="drop_net_cap")
        expect_counterexample(f"Federal-state allocateNetMiscRentsCents drop_net_cap ({mode})", [*dom_r, Not(bad_r)])

        pg, sg, tax = [Int(f"ss_{n}_{mode}") for n in ("p", "s", "t")]
        dom_s = [And(v >= 0, v <= 5_000_000) for v in (pg, sg)] + [tax >= -100_000, tax <= 5_000_000]
        _, law_s = _ss_taxable_model(pg, sg, tax, mode)
        prove(f"Federal-state allocateSocialSecurityTaxableCents ({mode})", [*dom_s, Not(law_s)])
        _, bad_s = _ss_taxable_model(pg, sg, tax, mode, mutant="give_all_to_primary")
        expect_counterexample(f"Federal-state allocateSocialSecurityTaxableCents give_all_to_primary ({mode})", [*dom_s, Not(bad_s)])

        oc, amt = Int(f"sh_o_{mode}"), Int(f"sh_a_{mode}")
        dom_sh = [oc >= 0, oc <= 2, amt >= 0, amt <= 5_000_000]
        _, law_sh = _spouse_share_model(oc, amt, mode)
        prove(f"Federal-state spouseOwnerShareCents ({mode})", [*dom_sh, Not(law_sh)])
        _, bad_sh = _spouse_share_model(oc, amt, mode, mutant="full_joint")
        expect_counterexample(f"Federal-state spouseOwnerShareCents full_joint ({mode})", [*dom_sh, Not(bad_sh)])

        po, so, jr = [Int(f"jc_{n}_{mode}") for n in ("p", "s", "j")]
        dom_jc = [And(v >= -5_000_000, v <= 5_000_000) for v in (po, so, jr)]
        _, law_jc = _joint_capital_model(po, so, jr, mode)
        prove(f"Federal-state splitJointCapitalCents ({mode})", [*dom_jc, Not(law_jc)])
        _, bad_jc = _joint_capital_model(po, so, jr, mode, mutant="duplicate_half")
        expect_counterexample(f"Federal-state splitJointCapitalCents duplicate_half ({mode})", [*dom_jc, Not(bad_jc)])

        cp, cs, comb, allow = [Int(f"cap_{n}_{mode}") for n in ("p", "s", "c", "a")]
        dom_c = [
            And(cp >= -2_000_000, cp <= 2_000_000),
            And(cs >= -2_000_000, cs <= 2_000_000),
            And(comb >= -2_000_000, comb <= 2_000_000),
            And(allow >= -300_000, allow <= 2_000_000),
            Implies(comb >= 0, allow == comb),
            Implies(comb < 0, And(allow >= comb, allow <= 0)),
        ]
        _, law_c = _capital_alloc_model(cp, cs, comb, allow, mode)
        prove(f"Federal-state allocateCapitalGainLossCents ({mode})", [*dom_c, Not(law_c)])
        for m in ("drop_sign", "drop_disallowed_path"):
            if m == "drop_sign" and mode == "wholeDollar":
                continue
            _, bad_c = _capital_alloc_model(cp, cs, comb, allow, mode, mutant=m)
            expect_counterexample(f"Federal-state allocateCapitalGainLossCents {m} ({mode})", [*dom_c, Not(bad_c)])

        ded, pw, sw = [Int(f"sl_{n}_{mode}") for n in ("d", "p", "s")]
        inc = Bool(f"sl_inc_{mode}")
        dom_sl = [ded >= -100_000, ded <= 250_000, pw >= 0, pw <= 1_000_000, sw >= 0, sw <= 1_000_000]
        _, law_sl = _student_loan_model(ded, pw, sw, inc, mode)
        prove(f"Federal-state allocateStudentLoanInterestCents ({mode})", [*dom_sl, Not(law_sl)])
        _, bad_sl = _student_loan_model(ded, pw, sw, inc, mode, mutant="always_spouse_residual")
        expect_counterexample(f"Federal-state allocateStudentLoanInterestCents always_spouse_residual ({mode})", [*dom_sl, Not(bad_sl)])

        amti, ftc = Int(f"tmt_a_{mode}"), Int(f"tmt_f_{mode}")
        ex, pt, r28, pct = AMT_PARAMS[(2025, "single")]
        dom_t = [amti >= 0, amti <= 200_000_000, ftc >= 0, ftc <= 50_000_000]
        _, law_t = _adjusted_tmt_model(amti, ftc, ex, pt, r28, pct, mode)
        prove(f"Federal-state calculateAdjustedTmtCents ({mode})", [*dom_t, Not(law_t)])
        for m in ("drop_phaseout", "drop_ftc_floor"):
            _, bad_t = _adjusted_tmt_model(amti, ftc, ex, pt, r28, pct, mode, mutant=m)
            expect_counterexample(f"Federal-state calculateAdjustedTmtCents {m} ({mode})", [*dom_t, Not(bad_t)])
        ex, pt, r28, pct = AMT_PARAMS[(2026, "single")]
        _, law_h = _adjusted_tmt_model(amti, ftc, ex, pt, r28, pct, mode)
        prove(f"Federal-state calculateAdjustedTmtCents 2026 ({mode})", [*dom_t, Not(law_h)])
        if mode == "cents":
            _, bad_h = _adjusted_tmt_model(amti, ftc, ex, pt, r28, pct, mode, mutant="floor_phaseout_excess_at_one")
            expect_counterexample("Federal-state calculateAdjustedTmtCents floor_phaseout_excess_at_one (cents)", [*dom_t, Not(bad_h)])


def federal_state_allocations_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for mode in ROUNDING_MODES:
        for raw_p, raw_s, sch_e, roy in (
            (300_000, 100_000, 350_000, 50_000),
            (100_000, 200_000, 500_000, 50_000),
            (100_000, 100_000, 40_000, 80_000),
            (0, 0, 100_000, 0),
            (333_333, 666_667, 500_050, 0),
        ):
            cases.append(dict(kind="rents", mode=mode, rawPrimary=raw_p, rawSpouse=raw_s, schE=sch_e, royalties=roy))
        for p_g, s_g, tax in (
            (1_500_000, 1_000_000, 2_125_000),
            (1_000_000, 2_000_000, 1_234_567),
            (0, 0, 500_000),
            (1_000_000, 500_000, 0),
            (1_000_000, 500_000, -100),
        ):
            cases.append(dict(kind="ss", mode=mode, pGross=p_g, sGross=s_g, taxable=tax))
        for owner, cents in (("primary", 100_001), ("spouse", 100_001), ("joint", 100_001), ("joint", 100_050), (None, 50_000)):
            cases.append(dict(kind="spouseShare", mode=mode, owner=owner, cents=cents))
        for p_o, s_o, j_r in ((200_000, 50_000, 100_001), (0, 0, -100_001), (-50_000, 25_000, 0)):
            cases.append(dict(kind="jointCapital", mode=mode, pOwned=p_o, sOwned=s_o, jointRaw=j_r))
        for rp, rs, comb, allow in (
            (400_000, -1_000_000, -600_000, -300_000),
            (-1_000_000, 400_000, -600_000, -300_000),
            (-400_000, -600_000, -1_000_000, -300_000),
            (-333_333, -666_667, -1_000_000, -300_000),
            (250_000, -50_000, 200_000, 200_000),
            (-100_000, -100_000, -200_000, -200_000),
            (100_000, -100_000, 0, 0),
            (0, -500_000, -500_000, -300_000),
            (-500_000, 0, -500_000, -300_000),
            (0, -200_000, -500_000, -300_000),
            (-200_000, 0, -500_000, -300_000),
            (0, 0, -500_000, -300_000),
            (1, -200_000, -500_000, -300_000),
            (-200_000, 1, -500_000, -300_000),
            (100_000, 50_000, 1, 1),
            (100_050, -200_050, -100_000, -100_000),
            (100_000, -50_000, 50_000, 100_000),
        ):
            cases.append(dict(kind="capital", mode=mode, rawPrimary=rp, rawSpouse=rs, combined=comb, allowable=allow))
        for ded, pw, sw, inc in (
            (250_000, 300_000, 200_000, True),
            (250_000, 100_000, 200_000, True),
            (250_000, 0, 0, True),
            (250_000, 100_000, 200_000, False),
            (0, 100_000, 200_000, True),
            (-100, 100_000, 200_000, True),
            (1, 1, 0, True),
            (1, 0, 1, True),
        ):
            cases.append(dict(kind="studentLoan", mode=mode, deduction=ded, pWeight=pw, sWeight=sw, includesSpouse=inc))
        for year, status, qss, amti, ftc, omit_opt in (
            (2025, "single", False, 5_000_000, 0, False),
            (2025, "single", False, 20_000_002, 0, True),
            (2025, "single", False, 70_000_000, 1_000_000, False),
            (2025, "single", False, 150_000_002, 0, False),
            (2025, "mfj", False, 140_000_000, 500_000, False),
            (2025, "mfj", True, 140_000_000, 0, False),
            (2025, "single", False, 15_000_000, 99_000_000, False),
            (2026, "single", False, 9_010_005, 0, False),
        ):
            cases.append(dict(kind="adjustedTmt", mode=mode, year=year, status=status, qss=qss, amti=amti, ftc=ftc, omitOptional=omit_opt))
    return cases


def federal_state_allocations_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    mode = case["mode"]
    if kind == "rents":
        fields, _ = _rents_model(IntVal(case["rawPrimary"]), IntVal(case["rawSpouse"]), IntVal(case["schE"]), IntVal(case["royalties"]), mode)
        return concrete_values(fields)
    if kind == "ss":
        fields, _ = _ss_taxable_model(IntVal(case["pGross"]), IntVal(case["sGross"]), IntVal(case["taxable"]), mode)
        return concrete_values(fields)
    if kind == "spouseShare":
        oc = 1 if case["owner"] == "spouse" else 2 if case["owner"] == "joint" else 0
        fields, _ = _spouse_share_model(IntVal(oc), IntVal(case["cents"]), mode)
        return concrete_values(fields)
    if kind == "jointCapital":
        fields, _ = _joint_capital_model(IntVal(case["pOwned"]), IntVal(case["sOwned"]), IntVal(case["jointRaw"]), mode)
        return concrete_values(fields)
    if kind == "capital":
        fields, _ = _capital_alloc_model(
            IntVal(case["rawPrimary"]), IntVal(case["rawSpouse"]), IntVal(case["combined"]), IntVal(case["allowable"]), mode
        )
        return concrete_values(fields)
    if kind == "studentLoan":
        fields, _ = _student_loan_model(
            IntVal(case["deduction"]), IntVal(case["pWeight"]), IntVal(case["sWeight"]), BoolVal(case["includesSpouse"]), mode
        )
        return concrete_values(fields)
    if kind == "adjustedTmt":
        ex, pt, r28, pct = AMT_PARAMS[(case["year"], case["status"])]
        fields, _ = _adjusted_tmt_model(IntVal(case["amti"]), IntVal(case["ftc"]), ex, pt, r28, pct, mode)
        return concrete_values(fields)
    raise CheckError(3, f"unknown federal_state_allocations case kind {kind}")


def replay_federal_state_allocations() -> None:
    cases = federal_state_allocations_sync_cases()
    payload = [{"case": c, "expected": federal_state_allocations_sync_expected(c)} for c in cases]
    runner = Path(__file__).with_name("bun_sync_federal_state_allocations.js")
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
        raise CheckError(3, f"federal-state-allocations Bun replay failed: {exc}") from exc
    if result.returncode or result.stdout.strip() != str(len(cases)):
        raise CheckError(3, f"federal-state-allocations engine drift: {result.stderr or result.stdout}")
    print(f"  federal-state-allocations replay: {len(cases)} engine cases")
