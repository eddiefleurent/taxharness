"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/core/charitable-gifts.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove

APPRAISAL_THRESHOLD = 500_000
SECTION_A_THRESHOLD = 50_000


def charitable_gifts_full_model(
    miles,
    general_noncash,
    has_cga,
    cga_is_cash,
    cga_fmv,
    cga_pv,
    cga_basis,
    cga_lt,
    has_1099r_f,
    has_8949_match,
    has_rr,
    rr_cert,
    rr_fmv,
    rr_basis,
    rr_lt,
    rr_appraised,
    has_art,
    art_fmv,
    art_basis,
    art_rel,
    art_lt,
    has_life,
    life_fmv,
    life_basis,
    life_owner,
    has_ce,
    ce_fmv,
    ce_carry,
    ce_farmer,
    mode: str,
    mutant: str | None = None,
):
    vol_cents = _line_nonneg(_max0(miles) * 14, mode)

    fmv_l = _line_nonneg(cga_fmv, mode)
    pv_l = _line_nonneg(cga_pv, mode)
    bas_l = _line_nonneg(cga_basis, mode)
    gift_val = _max0(fmv_l - pv_l)
    capped_pv = _min2(pv_l, fmv_l)
    sale_basis = (
        IntVal(0)
        if mutant == "drop_sale_basis"
        else If(fmv_l > 0, _round_nonneg(bas_l * capped_pv, fmv_l, mode), IntVal(0))
    )
    raw_gain = If(And(has_cga, Not(cga_is_cash)), _max0(capped_pv - sale_basis), IntVal(0))
    gift_basis = _max0(bas_l - sale_basis)

    cga_cash = If(And(has_cga, cga_is_cash), gift_val, IntVal(0))
    cga_30 = If(And(has_cga, Not(cga_is_cash), cga_lt), gift_val, IntVal(0))
    cga_50 = If(And(has_cga, Not(cga_is_cash), Not(cga_lt)), _min2(gift_val, gift_basis), IntVal(0))
    cga_noncash = cga_30 + cga_50

    already_rep = BoolVal(False) if mutant == "ignore_1099r_8949_dedupe" else Or(has_1099r_f, has_8949_match)
    schd_total = If(And(raw_gain > 0, Not(already_rep)), raw_gain, IntVal(0))
    schd_st = If(cga_lt, IntVal(0), schd_total)
    schd_lt = If(cga_lt, schd_total, IntVal(0))

    rr_cert_l = _line_nonneg(rr_cert, mode)
    rr_fmv_l = _line_nonneg(rr_fmv, mode)
    rr_bas_l = _line_nonneg(rr_basis, mode)
    rr_eff = If(rr_fmv_l > 0, _min2(rr_cert_l, rr_fmv_l), rr_cert_l)
    rr_raw = If(rr_lt, rr_eff, _min2(rr_eff, rr_bas_l))
    rr_disallowed = (
        BoolVal(False)
        if mutant == "ignore_rr_appraisal_gate"
        else And(has_rr, Not(rr_appraised), rr_raw > APPRAISAL_THRESHOLD)
    )
    rr_allowed = If(And(has_rr, Not(rr_disallowed)), rr_raw, IntVal(0))
    rr_30 = If(rr_lt, rr_allowed, IntVal(0))
    rr_50 = If(Not(rr_lt), rr_allowed, IntVal(0))
    rr_ded = rr_30 + rr_50

    art_fmv_l = _line_nonneg(art_fmv, mode)
    art_bas_l = _line_nonneg(art_basis, mode)
    art_30 = If(And(has_art, art_rel, art_lt), art_fmv_l, IntVal(0))
    art_50 = If(And(has_art, Not(And(art_rel, art_lt))), _min2(art_fmv_l, art_bas_l), IntVal(0))
    art_ded = art_30 + art_50

    life_fmv_l = _line_nonneg(life_fmv, mode)
    life_bas_l = _line_nonneg(life_basis, mode)
    life_50 = If(And(has_life, life_owner), _min2(life_fmv_l, life_bas_l), IntVal(0))

    ce_fmv_l = _line_nonneg(ce_fmv, mode)
    ce_carry_l = _line_nonneg(ce_carry, mode)
    ce_cur = If(has_ce, ce_fmv_l, IntVal(0))
    ce_cf = If(has_ce, ce_carry_l, IntVal(0))
    ce_pool = ce_cur + ce_cf
    ce_100 = And(has_ce, ce_farmer)
    ce_ded = ce_cur

    gen_nc = _line_nonneg(general_noncash, mode)
    total_nc = gen_nc + cga_noncash + ce_ded + rr_ded + art_ded + life_50
    needs_appraisal = (
        Or(
            gen_nc >= APPRAISAL_THRESHOLD,
            cga_noncash >= APPRAISAL_THRESHOLD,
            ce_ded >= APPRAISAL_THRESHOLD,
            rr_ded >= APPRAISAL_THRESHOLD,
            art_ded >= APPRAISAL_THRESHOLD,
            life_50 >= APPRAISAL_THRESHOLD,
        )
        if mutant == "appraisal_ge"
        else Or(
            gen_nc > APPRAISAL_THRESHOLD,
            cga_noncash > APPRAISAL_THRESHOLD,
            ce_ded > APPRAISAL_THRESHOLD,
            rr_ded > APPRAISAL_THRESHOLD,
            art_ded > APPRAISAL_THRESHOLD,
            life_50 > APPRAISAL_THRESHOLD,
        )
    )
    warn_section_a = And(Not(needs_appraisal), total_nc > SECTION_A_THRESHOLD)
    warn_cga_1099r = And(has_cga, fmv_l > 0, pv_l > 0)

    fields = dict(
        volunteerMileageCents=vol_cents,
        giftAnnuityCashCents=cga_cash,
        giftAnnuityNonCash30Cents=cga_30,
        giftAnnuityNonCash50Cents=cga_50,
        giftAnnuityBargainSaleGainCents=raw_gain,
        residenceRemainder30Cents=rr_30,
        residenceRemainder50Cents=rr_50,
        museumArt30Cents=art_30,
        museumArt50Cents=art_50,
        lifeInsurance50Cents=life_50,
        conservationCurrentCents=ce_cur,
        conservationCarryforwardInCents=ce_cf,
        conservationPoolCents=ce_pool,
        conservationIs100Pct=ce_100,
        additionalCash60Cents=vol_cents + cga_cash,
        additionalNonCash30Cents=cga_30 + rr_30 + art_30,
        additionalNonCash50Cents=cga_50 + rr_50 + art_50 + life_50,
        scheduleDShortTermGainCents=schd_st,
        scheduleDLongTermGainCents=schd_lt,
        scheduleDTotalGainCents=schd_total,
        warnAppraisal=needs_appraisal,
        warnSectionA=warn_section_a,
        warnCga1099R=warn_cga_1099r,
        warnRrAppraisal=rr_disallowed,
    )
    sb_tol = 1 if mode == "cents" else 100
    law = And(
        raw_gain >= 0,
        schd_st + schd_lt == schd_total,
        Implies(Or(Not(has_cga), cga_is_cash), And(raw_gain == 0, schd_total == 0, cga_noncash == 0)),
        Implies(And(has_cga, Not(cga_is_cash), fmv_l > 0, bas_l > 0, capped_pv > 0), raw_gain <= capped_pv),
        Implies(Or(has_1099r_f, has_8949_match), schd_total == 0),
        Implies(
            And(has_cga, Not(cga_is_cash), fmv_l > 0, bas_l <= fmv_l),
            And(
                2 * (fmv_l * (capped_pv - raw_gain) - bas_l * capped_pv) <= sb_tol * fmv_l,
                2 * (fmv_l * (capped_pv - raw_gain) - bas_l * capped_pv) > -sb_tol * fmv_l,
            ),
        ),
        Not(And(needs_appraisal, warn_section_a)),
        Implies(
            And(
                gen_nc <= APPRAISAL_THRESHOLD,
                cga_noncash <= APPRAISAL_THRESHOLD,
                ce_ded <= APPRAISAL_THRESHOLD,
                rr_ded <= APPRAISAL_THRESHOLD,
                art_ded <= APPRAISAL_THRESHOLD,
                life_50 <= APPRAISAL_THRESHOLD,
            ),
            Not(needs_appraisal),
        ),
        Implies(Not(has_rr), And(rr_30 == 0, rr_50 == 0, Not(rr_disallowed))),
        Implies(And(has_rr, Not(rr_appraised), rr_raw > APPRAISAL_THRESHOLD), And(rr_30 == 0, rr_50 == 0, rr_disallowed)),
        Implies(And(has_rr, Or(rr_appraised, rr_raw <= APPRAISAL_THRESHOLD)), And(rr_ded == rr_raw, Not(rr_disallowed))),
        Implies(Not(has_life), life_50 == 0),
        Implies(Not(has_ce), And(ce_pool == 0, Not(ce_100))),
    )
    return fields, law


def prove_charitable_gifts_sync() -> None:
    iv = Ints("cgf_m cgf_gn cgf_cf cgf_cp cgf_cb cgf_rc cgf_rf cgf_rb cgf_af cgf_ab cgf_lf cgf_lb cgf_ef cgf_ec")
    bv = [Bool(f"cgf_b{k}") for k in range(13)]
    dom = [iv[0] >= -100, iv[0] <= 10_000, *[And(v >= 0, v <= 20_000_000) for v in iv[1:]]]
    for mode in ROUNDING_MODES:
        _, law = charitable_gifts_full_model(
            iv[0], iv[1], bv[0], bv[1], iv[2], iv[3], iv[4], bv[2], bv[3], bv[4],
            bv[5], iv[5], iv[6], iv[7], bv[6], Bool("cgf_ra"),
            bv[7], iv[8], iv[9], bv[8], bv[9],
            bv[10], iv[10], iv[11], bv[11],
            bv[12], iv[12], iv[13], Bool("cgf_bf"), mode,
        )
        prove(f"charitable-gifts full {mode}", [*dom, Not(law)])
        for mut in ("drop_sale_basis", "ignore_1099r_8949_dedupe", "appraisal_ge", "ignore_rr_appraisal_gate"):
            _, bad = charitable_gifts_full_model(
                iv[0], iv[1], bv[0], bv[1], iv[2], iv[3], iv[4], bv[2], bv[3], bv[4],
                bv[5], iv[5], iv[6], iv[7], bv[6], Bool("cgf_ra"),
                bv[7], iv[8], iv[9], bv[8], bv[9],
                bv[10], iv[10], iv[11], bv[11],
                bv[12], iv[12], iv[13], Bool("cgf_bf"), mode, mutant=mut,
            )
            expect_counterexample(f"charitable-gifts full {mode} {mut}", [*dom, Not(bad)])


def charitable_gifts_sync_cases() -> list[dict]:
    cases: list[dict] = []
    base_rows = [
        # Empty / omitted everything + negative miles clamp + undefined miles
        {},
        {"miles": -10},
        {"miles": 0, "generalNonCash": 50_000},
        {"miles": 1, "generalNonCash": 50_001},
        {"generalNonCash": 500_000},
        {"generalNonCash": 500_001},
        # Cash CGA: transferFmv > pv, transferFmv < pv, pv=0, fmv=0, 1-cent boundary
        {"cga": {"propertyType": "cash", "fmv": 600_000, "pv": 200_000, "basis": 0, "lt": False}},
        {"cga": {"propertyType": "cash", "fmv": 200_000, "pv": 300_000, "basis": 0, "lt": False}},
        {"cga": {"propertyType": "cash", "fmv": 1, "pv": 1, "basis": 0, "lt": False}},
        {"cga": {"propertyType": "cash", "fmv": 0, "pv": 100, "basis": 0, "lt": False}},
        {"cga": {"propertyType": "cash", "fmv": 100, "pv": 0, "basis": 0, "lt": False}},
        # Non-cash CGA: LT vs ST, fmv=0, fmv=1, pv>fmv, basis>pv (0 gain), gain=1, 1099-R F vs 7, 8949 match/mismatch
        {"cga": {"propertyType": "appreciated_property", "fmv": 1_000_050, "pv": 400_050, "basis": 300_050, "lt": True}},
        {"cga": {"propertyType": "appreciated_property", "fmv": 1_000_050, "pv": 400_050, "basis": 300_050, "lt": False}},
        {"cga": {"propertyType": "appreciated_property", "fmv": 1_000_000, "pv": 500_000, "basis": 200_000, "lt": False}},
        {"cga": {"propertyType": "appreciated_property", "fmv": 1_000_000, "pv": 499_999, "basis": 800_000, "lt": False}},
        {"cga": {"propertyType": "appreciated_property", "fmv": 1_000_000, "pv": 499_999, "basis": 1_000_000, "lt": False}},
        {"cga": {"propertyType": "appreciated_property", "fmv": 1_000_000, "pv": 1_200_000, "basis": 400_000, "lt": True}},
        {"cga": {"propertyType": "appreciated_property", "fmv": 500_000, "pv": 200_000, "basis": 600_000, "lt": True}},
        {"cga": {"propertyType": "appreciated_property", "fmv": 0, "pv": 100_000, "basis": 50_000, "lt": False}},
        {"cga": {"propertyType": "appreciated_property", "fmv": 1, "pv": 1, "basis": 0, "lt": False}},
        {"cga": {"propertyType": "appreciated_property", "fmv": 1, "pv": 1, "basis": 1, "lt": False}},
        {"cga": {"propertyType": "appreciated_property", "fmv": 1, "pv": 1, "basis": 0, "lt": False}, "rCode": "F"},
        {"cga": {"propertyType": "appreciated_property", "fmv": 20_000, "pv": 9_900, "basis": 100, "lt": True}},
        {"generalNonCash": 50_000, "cga": {"propertyType": "appreciated_property", "fmv": 100, "pv": 50, "basis": 0, "lt": False}},
        {"generalNonCash": 50_000, "cga": {"propertyType": "appreciated_property", "fmv": 100, "pv": 200, "basis": 100, "lt": True}},
        {"cga": {"propertyType": "appreciated_property", "fmv": 900_000, "pv": 400_000, "basis": 200_000, "lt": True}, "rCode": "F"},
        {"cga": {"propertyType": "appreciated_property", "fmv": 900_000, "pv": 400_000, "basis": 200_000, "lt": True}, "rCode": "7"},
        {"cga": {"propertyType": "appreciated_property", "fmv": 900_000, "pv": 400_000, "basis": 200_000, "lt": True}, "lot": {"desc": "Charitable Gift Annuity", "proceeds": 400_000, "basis": 88_889, "adj": 0}},
        {"cga": {"propertyType": "appreciated_property", "fmv": 900_000, "pv": 400_000, "basis": 200_000, "lt": True}, "lot": {"desc": "Bargain sale IRC 1011(b)", "proceeds": 400_000, "basis": 100_000, "adj": 11_111}},
        {"cga": {"propertyType": "appreciated_property", "fmv": 900_000, "pv": 400_000, "basis": 200_000, "lt": True}, "lot": {"desc": "Bargain sale", "proceeds": 400_000, "basis": 100_000, "adj": 0}},
        {"cga": {"propertyType": "appreciated_property", "fmv": 900_000, "pv": 400_000, "basis": 200_000, "lt": True}, "lot": {"desc": "Regular stock sale", "proceeds": 400_000, "basis": 88_889, "adj": 0}},
        # CGA appraisal threshold 500_000 vs 500_001 (LT and ST)
        {"cga": {"propertyType": "appreciated_property", "fmv": 700_000, "pv": 200_000, "basis": 700_000, "lt": True}},
        {"cga": {"propertyType": "appreciated_property", "fmv": 700_001, "pv": 200_000, "basis": 700_001, "lt": True}},
        {"cga": {"propertyType": "appreciated_property", "fmv": 700_001, "pv": 200_000, "basis": 700_001, "lt": False}},
        # Residence remainder: propFmv=0, propFmv=1, propFmv>cert, propFmv<cert, LT vs ST, 500_000 vs 500_001, appraised vs unappraised
        {"rr": {"cert": 500_000, "fmv": 0, "basis": 200_000, "lt": True}},
        {"rr": {"cert": 500_001, "fmv": 0, "basis": 200_000, "lt": True}},
        {"rr": {"cert": 500_000, "fmv": 0, "basis": 200_000, "lt": True, "appraised": False}},
        {"rr": {"cert": 500_001, "fmv": 0, "basis": 200_000, "lt": True, "appraised": False}},
        {"rr": {"cert": 600_000, "fmv": 1, "basis": 200_000, "lt": True}},
        {"rr": {"cert": 400_000, "fmv": 600_000, "basis": 300_000, "lt": False}},
        {"rr": {"cert": 600_000, "fmv": 500_000, "basis": 700_000, "lt": False}},
        {"rr": {"cert": 600_000, "fmv": 500_000, "basis": 700_000, "lt": False, "appraised": False}},
        {"rr": {"cert": 600_000, "fmv": 500_001, "basis": 500_000, "lt": False, "appraised": False}},
        {"rr": {"cert": 600_000, "fmv": 500_001, "basis": 500_001, "lt": False}},
        {"rr": {"cert": 600_000, "fmv": 500_001, "basis": 500_001, "lt": False, "appraised": False}},
        {"generalNonCash": 100_000, "rr": {"cert": 600_000, "fmv": 1_000_000, "basis": 400_000, "lt": True, "appraised": False}},
        # Museum art: related+LT, related+ST, unrelated+LT, fmv<basis vs basis<fmv, 500_000 vs 500_001
        {"art": {"fmv": 500_000, "basis": 200_000, "rel": True, "lt": True}},
        {"art": {"fmv": 500_001, "basis": 200_000, "rel": True, "lt": True}},
        {"art": {"fmv": 600_000, "basis": 200_000, "rel": True, "lt": False}},
        {"art": {"fmv": 600_000, "basis": 200_000, "rel": False, "lt": True}},
        {"art": {"fmv": 150_000, "basis": 300_000, "rel": False, "lt": False}},
        # Life insurance: owner true vs false, fmv<basis vs basis<fmv, 500_000 vs 500_001
        {"life": {"fmv": 600_000, "basis": 200_000, "owner": False}},
        {"life": {"fmv": 500_000, "basis": 600_000, "owner": True}},
        {"life": {"fmv": 600_000, "basis": 500_001, "owner": True}},
        {"life": {"fmv": 300_000, "basis": 200_000, "owner": True}},
        # Conservation easement: farmer true/false, carry, 500_000 vs 500_001
        {"ce": {"fmv": 500_000, "carry": 100_050, "farmer": True}},
        {"ce": {"fmv": 500_001, "carry": 0, "farmer": False}},
        # Section A aggregate crossing 50_000 across multiple components
        {
            "generalNonCash": 10_000,
            "cga": {"propertyType": "appreciated_property", "fmv": 20_000, "pv": 10_000, "basis": 20_000, "lt": True},
            "ce": {"fmv": 10_000, "carry": 50_000, "farmer": False},
            "rr": {"cert": 10_000, "fmv": 20_000, "basis": 10_000, "lt": True},
            "art": {"fmv": 5_000, "basis": 5_000, "rel": True, "lt": True},
            "life": {"fmv": 5_001, "basis": 10_000, "owner": True},
        },
        {
            "generalNonCash": 10_000,
            "cga": {"propertyType": "appreciated_property", "fmv": 20_000, "pv": 10_000, "basis": 20_000, "lt": True},
            "ce": {"fmv": 10_000, "carry": 50_000, "farmer": False},
            "rr": {"cert": 10_000, "fmv": 20_000, "basis": 10_000, "lt": True},
            "art": {"fmv": 5_000, "basis": 5_000, "rel": True, "lt": True},
            "life": {"fmv": 5_000, "basis": 10_000, "owner": True},
        },
    ]
    for mode in ROUNDING_MODES:
        for r in base_rows:
            cases.append({"mode": mode, **r})
    return cases


def _lot_matches_pattern(desc: str) -> bool:
    low = " ".join(desc.lower().split())
    return ("gift annuity" in low) or ("bargain sale" in low) or ("1011(b)" in low) or ("1011 (b)" in low)


def charitable_gifts_sync_expected(case: dict) -> dict:
    mode = case["mode"]
    cga = case.get("cga")
    rr = case.get("rr")
    art = case.get("art")
    life = case.get("life")
    ce = case.get("ce")
    lot = case.get("lot")

    has_cga = cga is not None
    cga_is_cash = bool(cga and cga["propertyType"] == "cash")
    cga_fmv = (cga or {}).get("fmv", 0)
    cga_pv = (cga or {}).get("pv", 0)
    cga_basis = (cga or {}).get("basis", 0)
    cga_lt = bool((cga or {}).get("lt", False))

    # First evaluate raw gain via Z3 AST so 8949 lot gain comparison matches exact Z3 rounding
    pre_fields, _ = charitable_gifts_full_model(
        IntVal(case.get("miles", 0)), IntVal(case.get("generalNonCash", 0)),
        BoolVal(has_cga), BoolVal(cga_is_cash), IntVal(cga_fmv), IntVal(cga_pv), IntVal(cga_basis), BoolVal(cga_lt),
        BoolVal(False), BoolVal(False),
        BoolVal(rr is not None), IntVal((rr or {}).get("cert", 0)), IntVal((rr or {}).get("fmv", 0)), IntVal((rr or {}).get("basis", 0)), BoolVal(bool((rr or {}).get("lt", False))), BoolVal(bool((rr or {}).get("appraised", True))),
        BoolVal(art is not None), IntVal((art or {}).get("fmv", 0)), IntVal((art or {}).get("basis", 0)), BoolVal(bool((art or {}).get("rel", False))), BoolVal(bool((art or {}).get("lt", False))),
        BoolVal(life is not None), IntVal((life or {}).get("fmv", 0)), IntVal((life or {}).get("basis", 0)), BoolVal(bool((life or {}).get("owner", False))),
        BoolVal(ce is not None), IntVal((ce or {}).get("fmv", 0)), IntVal((ce or {}).get("carry", 0)), BoolVal(bool((ce or {}).get("farmer", False))),
        mode,
    )
    raw_gain_val = concrete_values({"g": pre_fields["giftAnnuityBargainSaleGainCents"]})["g"]
    has_1099r_f = "F" in (case.get("rCode") or "")
    has_8949_match = False
    if lot is not None and _lot_matches_pattern(lot["desc"]):
        lot_raw = lot["proceeds"] - lot["basis"] + lot["adj"]
        lot_gain_val = concrete_values({"lg": _line_nonneg(IntVal(lot_raw), mode) if lot_raw >= 0 else -_line_nonneg(IntVal(-lot_raw), mode)})["lg"]
        has_8949_match = lot_gain_val == raw_gain_val

    fields, _ = charitable_gifts_full_model(
        IntVal(case.get("miles", 0)), IntVal(case.get("generalNonCash", 0)),
        BoolVal(has_cga), BoolVal(cga_is_cash), IntVal(cga_fmv), IntVal(cga_pv), IntVal(cga_basis), BoolVal(cga_lt),
        BoolVal(has_1099r_f), BoolVal(has_8949_match),
        BoolVal(rr is not None), IntVal((rr or {}).get("cert", 0)), IntVal((rr or {}).get("fmv", 0)), IntVal((rr or {}).get("basis", 0)), BoolVal(bool((rr or {}).get("lt", False))), BoolVal(bool((rr or {}).get("appraised", True))),
        BoolVal(art is not None), IntVal((art or {}).get("fmv", 0)), IntVal((art or {}).get("basis", 0)), BoolVal(bool((art or {}).get("rel", False))), BoolVal(bool((art or {}).get("lt", False))),
        BoolVal(life is not None), IntVal((life or {}).get("fmv", 0)), IntVal((life or {}).get("basis", 0)), BoolVal(bool((life or {}).get("owner", False))),
        BoolVal(ce is not None), IntVal((ce or {}).get("fmv", 0)), IntVal((ce or {}).get("carry", 0)), BoolVal(bool((ce or {}).get("farmer", False))),
        mode,
    )
    v = concrete_values(fields)
    for k in ("conservationIs100Pct", "warnAppraisal", "warnSectionA", "warnCga1099R", "warnRrAppraisal"):
        v[k] = bool(v[k])
    return v
