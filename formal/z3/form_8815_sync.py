"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/form-8815.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove

FORM_8815_PHASEOUTS = {
    2022: {"single": (8_580_000, 10_080_000), "hoh": (8_580_000, 10_080_000), "mfj": (12_865_000, 15_865_000), "mfs": None},
    2023: {"single": (9_185_000, 10_685_000), "hoh": (9_185_000, 10_685_000), "mfj": (13_780_000, 16_780_000), "mfs": None},
    2024: {"single": (9_680_000, 11_180_000), "hoh": (9_680_000, 11_180_000), "mfj": (14_520_000, 17_520_000), "mfs": None},
    2025: {"single": (9_950_000, 11_450_000), "hoh": (9_950_000, 11_450_000), "mfj": (14_925_000, 17_925_000), "mfs": None},
    2026: {"single": (10_180_000, 11_680_000), "hoh": (10_180_000, 11_680_000), "mfj": (15_265_000, 18_265_000), "mfs": None},
}


def _ratio_phaseout_z3(max_cents, income, start, end, mode: str):
    span = end - start
    excess = income - start
    red = _round_nonneg(max_cents * excess, span, mode)
    return If(
        Or(max_cents <= 0, income <= start),
        max_cents,
        If(excess >= span, IntVal(0), _max0(max_cents - red)),
    )


def form_8815_full_model(
    has_input,
    has_phaseout,
    phase_start,
    phase_end,
    includes_spouse,
    has_p_age, p_age,
    has_s_age, s_age,
    raw_age24,
    proceeds_raw,
    interest_raw,
    qual_exp_raw,
    nontax_ben_raw,
    feie_raw,
    housing_raw,
    adoption_raw,
    has_s911_override,
    s911_override,
    has_adopt_override,
    adopt_override,
    territory_addback,
    magi_before,
    taxable_int,
    us_treasury,
    total_income,
    mode: str,
    mutant: str | None = None,
):
    under24 = If(
        includes_spouse,
        And(has_p_age, p_age < 24, has_s_age, s_age < 24),
        And(has_p_age, p_age < 24),
    )
    eff_age24 = And(raw_age24, Not(under24))

    proceeds = _line_nonneg(proceeds_raw, mode)
    interest = _min2(_line_nonneg(interest_raw, mode), proceeds)
    qual_exp = _line_nonneg(qual_exp_raw, mode)
    nontax_ben = _line_nonneg(nontax_ben_raw, mode)
    net_exp = _max0(qual_exp - nontax_ben)
    resolved_s911 = If(
        has_s911_override,
        s911_override,
        _line_nonneg(feie_raw, mode) + _line_nonneg(housing_raw, mode),
    )
    resolved_adopt = (
        _line_nonneg(adoption_raw, mode)
        if mutant == "ignore_adopt_override"
        else If(has_adopt_override, adopt_override, _line_nonneg(adoption_raw, mode))
    )
    magi = _max0(magi_before + resolved_s911 + territory_addback + resolved_adopt)

    raw_tent = If(
        Or(proceeds <= 0, interest <= 0, net_exp <= 0),
        IntVal(0),
        If(net_exp >= proceeds, interest, _round_nonneg(interest * net_exp, proceeds, mode)),
    )
    allow_mfs = BoolVal(True) if mutant == "allow_mfs" else has_phaseout
    allow_age = BoolVal(True) if mutant == "allow_under24" else eff_age24
    eligible = And(has_input, allow_mfs, allow_age)

    tent = If(eligible, raw_tent, IntVal(0))
    excl = If(
        eligible,
        tent if mutant == "skip_phaseout" else _ratio_phaseout_z3(tent, magi, phase_start, phase_end, mode),
        IntVal(0),
    )
    red = tent - excl
    applied = _min2(excl, _max0(taxable_int))

    disallowed_mfs = And(has_input, Not(allow_mfs))
    disallowed_age = And(has_input, allow_mfs, Not(allow_age))
    warn_capped = And(eligible, excl > applied)

    out_taxable_int = taxable_int - applied
    treasury_sub = applied if mutant == "uncapped_treasury_reduction" else _min2(us_treasury, applied)
    out_us_treasury = us_treasury - treasury_sub
    out_total_inc = total_income - applied

    fields = dict(
        present=has_input,
        knownAgeOwner24=And(has_input, eff_age24),
        totalProceedsCents=If(has_input, proceeds, IntVal(0)),
        interestRedeemedCents=If(has_input, interest, IntVal(0)),
        qualifiedHigherEducationExpensesCents=If(has_input, qual_exp, IntVal(0)),
        nontaxableEducationalBenefitsCents=If(has_input, nontax_ben, IntVal(0)),
        netQualifiedExpensesCents=If(has_input, net_exp, IntVal(0)),
        magiCents=If(has_input, magi, IntVal(0)),
        phaseoutStartCents=If(And(has_input, has_phaseout), phase_start, IntVal(0)),
        phaseoutEndCents=If(And(has_input, has_phaseout), phase_end, IntVal(0)),
        tentativeExclusionCents=tent,
        phaseoutReductionCents=red,
        excludableInterestCents=excl,
        appliedExclusionCents=applied,
        disallowedMfs=disallowed_mfs,
        disallowedAge=disallowed_age,
        warnCapped=warn_capped,
        afterTaxableInterestCents=out_taxable_int,
        afterUsTreasuryInterestCents=out_us_treasury,
        afterTotalIncomeCents=out_total_inc,
    )

    law = And(
        Implies(Not(has_input), And(applied == 0, out_taxable_int == taxable_int, out_us_treasury == us_treasury, out_total_inc == total_income)),
        Implies(Not(has_phaseout), And(tent == 0, excl == 0, applied == 0)),
        Implies(Not(eff_age24), And(tent == 0, excl == 0, applied == 0)),
        excl >= 0,
        excl <= tent,
        excl + red == tent,
        applied <= excl,
        applied <= _max0(taxable_int),
        Implies(And(has_input, has_adopt_override), magi == _max0(magi_before + resolved_s911 + territory_addback + adopt_override)),
        Implies(And(eligible, magi >= phase_end), excl == 0),
        Implies(And(eligible, magi <= phase_start), excl == tent),
        Implies(us_treasury >= 0, out_us_treasury >= 0),
        out_taxable_int + applied == taxable_int,
        out_total_inc + applied == total_income,
    )
    return fields, law


def prove_form_8815_sync() -> None:
    iv = Ints("f88_pa f88_sa f88_pr f88_in f88_qe f88_nb f88_fe f88_ho f88_ad f88_s9 f88_ao f88_tr9 f88_mg f88_ti f88_tr f88_to")
    bv = [Bool(f"f88_b{k}") for k in range(8)]
    dom = [
        And(iv[0] >= 0, iv[0] <= 100),
        And(iv[1] >= 0, iv[1] <= 100),
        *[And(x >= 0, x <= 20_000_000) for x in iv[2:12]],
        And(iv[12] >= -5_000_000, iv[12] <= 25_000_000),
        And(iv[13] >= -1_000_000, iv[13] <= 20_000_000),
        And(iv[14] >= 0, iv[14] <= 20_000_000),
        And(iv[15] >= 0, iv[15] <= 30_000_000),
    ]
    for mode in ROUNDING_MODES:
        args = (
            bv[0], bv[1], IntVal(9_950_000), IntVal(11_450_000),
            bv[2], bv[3], iv[0], bv[4], iv[1], bv[5],
            *iv[2:9], bv[6], iv[9], bv[7], *iv[10:], mode,
        )
        _, law = form_8815_full_model(*args)
        prove(f"form-8815 full {mode}", [*dom, Not(law)])
        for mut in ("allow_mfs", "allow_under24", "skip_phaseout", "uncapped_treasury_reduction", "ignore_adopt_override"):
            _, bad = form_8815_full_model(*args, mutant=mut)
            expect_counterexample(f"form-8815 full {mode} {mut}", [*dom, Not(bad)])


def form_8815_sync_cases() -> list[dict]:
    base = [
        # Undefined input
        {"year": 2025, "status": "single", "hasInput": False, "magi": 5_000_000, "taxInt": 500_000, "treas": 200_000, "totInc": 6_000_000},
        # MFS disallowed
        {"year": 2025, "status": "mfs", "proceeds": 1_000_000, "interest": 300_000, "qual": 800_000, "magi": 5_000_000, "taxInt": 500_000, "treas": 200_000, "totInc": 6_000_000},
        # QSS uses single phaseout (9.95M-11.45M), NOT MFJ (14.925M-17.925M)
        {"year": 2025, "status": "mfj", "qss": True, "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "magi": 10_700_000, "taxInt": 500_000, "treas": 300_000, "totInc": 11_000_000},
        {"year": 2025, "status": "mfj", "qss": False, "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "magi": 16_000_000, "taxInt": 500_000, "treas": 300_000, "totInc": 16_000_000},
        # Age 24 checks (explicit false, known age boundaries 23/24 single & MFJ, undefined ages)
        {"year": 2025, "status": "single", "age24": False, "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "magi": 5_000_000, "taxInt": 500_000, "treas": 200_000, "totInc": 6_000_000},
        {"year": 2025, "status": "single", "pAge": 23, "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "magi": 5_000_000, "taxInt": 500_000, "treas": 200_000, "totInc": 6_000_000},
        {"year": 2025, "status": "single", "pAge": 24, "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "magi": 5_000_000, "taxInt": 500_000, "treas": 200_000, "totInc": 6_000_000},
        {"year": 2025, "status": "mfj", "pAge": 23, "sAge": 23, "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "magi": 5_000_000, "taxInt": 500_000, "treas": 200_000, "totInc": 6_000_000},
        {"year": 2025, "status": "mfj", "pAge": 23, "sAge": 24, "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "magi": 5_000_000, "taxInt": 500_000, "treas": 200_000, "totInc": 6_000_000},
        {"year": 2025, "status": "mfj", "pAge": 24, "sAge": 23, "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "magi": 5_000_000, "taxInt": 500_000, "treas": 200_000, "totInc": 6_000_000},
        {"year": 2025, "status": "mfj", "pAge": 23, "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "magi": 5_000_000, "taxInt": 500_000, "treas": 200_000, "totInc": 6_000_000},
        # Proceeds / interest / net expenses / zero & 1-cent boundaries
        {"year": 2025, "status": "single", "proceeds": 0, "interest": 100_000, "qual": 500_000, "magi": 5_000_000, "taxInt": 500_000, "treas": 200_000, "totInc": 6_000_000},
        {"year": 2025, "status": "single", "proceeds": 1, "interest": 1, "qual": 1, "magi": 5_000_000, "taxInt": 500_000, "treas": 200_000, "totInc": 6_000_000},
        {"year": 2025, "status": "single", "proceeds": 100, "interest": 1, "qual": 100, "magi": 5_000_000, "taxInt": 500_000, "treas": 200_000, "totInc": 6_000_000},
        {"year": 2025, "status": "single", "proceeds": 2, "interest": 2, "qual": 1, "magi": 5_000_000, "taxInt": 500_000, "treas": 200_000, "totInc": 6_000_000},
        {"year": 2025, "status": "single", "proceeds": 1_000_000, "interest": 0, "qual": 500_000, "magi": 5_000_000, "taxInt": 500_000, "treas": 200_000, "totInc": 6_000_000},
        {"year": 2025, "status": "single", "proceeds": 1_000_000, "interest": 1_500_000, "qual": 500_000, "magi": 5_000_000, "taxInt": 2_000_000, "treas": 200_000, "totInc": 6_000_000},
        {"year": 2025, "status": "single", "proceeds": 1_000_000, "interest": 300_000, "qual": 200_000, "ben": 300_000, "magi": 5_000_000, "taxInt": 500_000, "treas": 200_000, "totInc": 6_000_000},
        {"year": 2025, "status": "single", "proceeds": 1_000_000, "interest": 300_050, "qual": 700_050, "ben": 200_000, "magi": 5_000_000, "taxInt": 500_000, "treas": 100_000, "totInc": 6_000_000},
        # Partial proration vs >= proceeds, phaseout boundaries, s911 override vs input fields, adoption add-back, negative MAGI
        {"year": 2025, "status": "single", "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "magi": 9_950_000, "taxInt": 500_000, "treas": 400_000, "totInc": 10_000_000},
        {"year": 2025, "status": "single", "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "magi": 10_700_000, "taxInt": 500_000, "treas": 400_000, "totInc": 10_700_000},
        {"year": 2025, "status": "single", "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "magi": 11_450_000, "taxInt": 500_000, "treas": 400_000, "totInc": 11_450_000},
        {"year": 2025, "status": "single", "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "feie": 500_000, "housing": 300_000, "adopt": 200_000, "magi": 9_500_000, "taxInt": 500_000, "treas": 200_000, "totInc": 10_000_000},
        {"year": 2025, "status": "single", "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "feie": 1_000_000, "housing": 500_000, "s911": 400_000, "magi": 9_900_000, "taxInt": 500_000, "treas": 200_000, "totInc": 10_000_000},
        {"year": 2025, "status": "single", "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "adopt": 100_000, "adoptOverride": 450_000, "magi": 9_900_000, "taxInt": 500_000, "treas": 200_000, "totInc": 10_000_000},
        {"year": 2025, "status": "single", "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "s911": 200_000, "territory": 550_000, "magi": 9_950_000, "taxInt": 500_000, "treas": 200_000, "totInc": 10_000_000},
        {"year": 2025, "status": "single", "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "magi": -500_000, "taxInt": 100_000, "treas": 50_000, "totInc": 1_000_000},
        # Taxable interest capping & negative taxable interest & treasury cap
        {"year": 2025, "status": "single", "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "magi": 5_000_000, "taxInt": 100_000, "treas": 100_000, "totInc": 5_000_000},
        {"year": 2025, "status": "single", "proceeds": 1_000_000, "interest": 300_000, "qual": 1_000_000, "magi": 5_000_000, "taxInt": -50_000, "treas": 0, "totInc": 5_000_000},
        # 2026 & 2022 phaseouts
        {"year": 2026, "status": "single", "proceeds": 1_000_000, "interest": 400_000, "qual": 1_000_000, "magi": 10_930_000, "taxInt": 500_000, "treas": 500_000, "totInc": 11_000_000},
        {"year": 2022, "status": "hoh", "proceeds": 1_000_000, "interest": 400_000, "qual": 1_000_000, "magi": 9_330_000, "taxInt": 500_000, "treas": 100_000, "totInc": 10_000_000},
    ]
    return [{"mode": mode, **r} for mode in ROUNDING_MODES for r in base]


def form_8815_sync_expected(case: dict) -> dict:
    has_in = case.get("hasInput", True)
    is_qss = bool(case.get("qss", False))
    status = case["status"]
    phase = FORM_8815_PHASEOUTS[case["year"]]["single" if is_qss else status]
    includes_spouse = status == "mfj" and not is_qss
    fields, _ = form_8815_full_model(
        BoolVal(has_in),
        BoolVal(phase is not None),
        IntVal(phase[0] if phase else 0),
        IntVal(phase[1] if phase else 1),
        BoolVal(includes_spouse),
        BoolVal("pAge" in case), IntVal(case.get("pAge", 0)),
        BoolVal("sAge" in case), IntVal(case.get("sAge", 0)),
        BoolVal(case.get("age24", True)),
        IntVal(case.get("proceeds", 0)),
        IntVal(case.get("interest", 0)),
        IntVal(case.get("qual", 0)),
        IntVal(case.get("ben", 0)),
        IntVal(case.get("feie", 0)),
        IntVal(case.get("housing", 0)),
        IntVal(case.get("adopt", 0)),
        BoolVal("s911" in case),
        IntVal(case.get("s911", 0)),
        BoolVal("adoptOverride" in case),
        IntVal(case.get("adoptOverride", 0)),
        IntVal(case.get("territory", 0)),
        IntVal(case["magi"]),
        IntVal(case["taxInt"]),
        IntVal(case["treas"]),
        IntVal(case["totInc"]),
        case["mode"],
    )
    v = concrete_values(fields)
    for k in ("present", "knownAgeOwner24", "disallowedMfs", "disallowedAge", "warnCapped"):
        v[k] = bool(v[k])
    v["directMagiCents"] = v["magiCents"]
    return v
