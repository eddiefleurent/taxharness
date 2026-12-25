"""Z3 model, proofs, and certified Bun-sync cases for src/tax/rental-safe-harbors.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, _min2, concrete_values, expect_counterexample, prove

SHORT_TERM_RENTAL_MAX_AVG_STAY_DAYS = 7
SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS = 100_000_000
SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS = 1_000_000_000
SMALL_LANDLORD_ANNUAL_CAP_CENTS = 1_000_000


def str_activity_model(is_royalty, has_avg_stay, avg_stay_days, material_participation, mutant: str | None = None) -> dict:
    """Treas. Reg. 1.469-1T(e)(3)(ii)(A): average stay <= 7 days is not a rental activity."""
    max_days = 8 if mutant == "eight_day_cutoff" else SHORT_TERM_RENTAL_MAX_AVG_STAY_DAYS
    royalty_ok = BoolVal(True) if mutant == "allow_royalty" else Not(is_royalty)
    is_str = And(royalty_ok, has_avg_stay, avg_stay_days > 0, avg_stay_days <= max_days)
    non_passive = And(material_participation, is_str)
    return {"isStr": is_str, "nonPassive": non_passive}


def small_landlord_model(
    elected,
    raw_basis,
    raw_gross_receipts,
    raw_qualifying,
    raw_repairs,
    raw_cleaning,
    mode: str,
    mutant: str | None = None,
) -> dict:
    """Treas. Reg. 1.263(a)-3(h): small landlord safe harbor cap is min(2% of basis, $10,000)."""
    basis = _line_nonneg(raw_basis, mode)
    gross = _line_nonneg(raw_gross_receipts, mode)
    qual = _line_nonneg(raw_qualifying, mode)
    other_maint = _line_nonneg(raw_repairs, mode) + _line_nonneg(raw_cleaning, mode)
    total_maint = other_maint + qual
    gross_ok = BoolVal(True) if mutant == "ignore_gross_receipts" else gross <= SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS
    eligible = And(elected, basis > 0, basis <= SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS, gross_ok)
    two_pct = (basis * 4 + 100) / 200
    cap = two_pct if mutant == "uncapped_two_pct" else _min2(two_pct, IntVal(SMALL_LANDLORD_ANNUAL_CAP_CENTS))
    annual_cap = If(eligible, cap, IntVal(0))
    cap_exceeded = BoolVal(False) if mutant == "ignore_cap_exceeded" else And(eligible, total_maint > annual_cap)
    allowed = If(And(eligible, Not(cap_exceeded)), qual, IntVal(0))
    return {
        "elected": elected,
        "eligible": eligible,
        "unadjustedBuildingBasisCents": If(elected, basis, IntVal(0)),
        "averageAnnualGrossReceiptsCents": If(elected, gross, IntVal(0)),
        "annualCapCents": annual_cap,
        "totalAnnualMaintenanceCents": If(elected, total_maint, IntVal(0)),
        "allowedCents": allowed,
        "capExceeded": cap_exceeded,
        "warnIneligible": And(elected, Not(eligible)),
        "warnCapExceeded": cap_exceeded,
        "warnElection": And(eligible, Not(cap_exceeded), allowed > 0),
    }


def prove_rental_safe_harbors_sync() -> None:
    stay, basis, gross, qual, rep, clean = Ints("rsh_stay rsh_basis rsh_gross rsh_qual rsh_rep rsh_clean")
    is_roy, has_stay, mp, elected = Bool("rsh_roy"), Bool("rsh_has_stay"), Bool("rsh_mp"), Bool("rsh_elected")

    def str_law(mutant):
        r = str_activity_model(is_roy, has_stay, stay, mp, mutant)
        return And(
            Implies(is_roy, Not(r["isStr"])),
            Implies(stay > SHORT_TERM_RENTAL_MAX_AVG_STAY_DAYS, Not(r["isStr"])),
            Implies(r["nonPassive"], And(mp, r["isStr"])),
        )

    prove("rental_safe_harbors str rules", [Not(str_law(None))])
    for mut in ("eight_day_cutoff", "allow_royalty"):
        expect_counterexample(f"rental_safe_harbors str {mut}", [Not(str_law(mut))])

    dom = [basis >= 0, gross >= 0, qual >= 0, rep >= 0, clean >= 0]
    for mode in ROUNDING_MODES:
        def sl_law(mutant, m_mode=mode):
            r = small_landlord_model(elected, basis, gross, qual, rep, clean, m_mode, mutant)
            return And(
                r["annualCapCents"] <= SMALL_LANDLORD_ANNUAL_CAP_CENTS,
                r["allowedCents"] <= r["annualCapCents"],
                Implies(r["allowedCents"] > 0, And(elected, r["eligible"], r["totalAnnualMaintenanceCents"] <= r["annualCapCents"])),
                Implies(_line_nonneg(gross, m_mode) > SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS, Not(r["eligible"])),
            )

        prove(f"rental_safe_harbors small_landlord {mode}", [*dom, Not(sl_law(None))])
        for mut in ("ignore_gross_receipts", "uncapped_two_pct", "ignore_cap_exceeded"):
            expect_counterexample(f"rental_safe_harbors small_landlord {mode} {mut}", [*dom, Not(sl_law(mut))])


def _is_royalty_prop(prop: dict) -> bool:
    return bool(prop.get("isRoyalty")) or prop.get("propertyType") == "6" or (prop.get("royaltiesReceivedCents", 0) > 0 and prop.get("rentsReceivedCents", 0) == 0)


def _is_masters_excluded(prop: dict) -> bool:
    if _is_royalty_prop(prop) or prop.get("propertyType") in ("4", "5"):
        return False
    fair = prop.get("fairRentalDays")
    personal = prop.get("personalUseDays", 0)
    return fair is not None and personal > 14 and personal * 10 > fair and 1 <= fair < 15


def rental_safe_harbors_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for kind in ("rental", "royalty"):
        for stay in (None, 0, 1, 7, 8):
            for mp in (False, True):
                cases.append({"kind": "str", "activityKind": kind, "averageGuestStayDays": stay, "materialParticipation": mp})
    for mode in ROUNDING_MODES:
        cases.extend([
            {"kind": "smallLandlord", "mode": mode, "prop": {"repairsCents": 50_000, "cleaningAndMaintenanceCents": 20_000}},
            {"kind": "smallLandlord", "mode": mode, "prop": {
                "repairsCents": 50_000, "cleaningAndMaintenanceCents": 20_000,
                "smallLandlordSafeHarbor": {"electSafeHarbor": False, "unadjustedBuildingBasisCents": 40_000_000, "averageAnnualGrossReceiptsCents": 5_000_000, "qualifyingMaintenanceAndImprovementsCents": 100_000},
            }},
            {"kind": "smallLandlord", "mode": mode, "prop": {
                "address": "  123 Oak St  ", "repairsCents": 0, "cleaningAndMaintenanceCents": 0,
                "smallLandlordSafeHarbor": {"electSafeHarbor": True, "unadjustedBuildingBasisCents": 0, "averageAnnualGrossReceiptsCents": 5_000_000, "qualifyingMaintenanceAndImprovementsCents": 10_000},
            }},
            {"kind": "smallLandlord", "mode": mode, "prop": {
                "address": "   ", "name": "  Duplex B ", "repairsCents": 0, "cleaningAndMaintenanceCents": 0,
                "smallLandlordSafeHarbor": {"electSafeHarbor": True, "unadjustedBuildingBasisCents": 100_000_001, "averageAnnualGrossReceiptsCents": 1_000_000_000, "qualifyingMaintenanceAndImprovementsCents": 10_000},
            }},
            {"kind": "smallLandlord", "mode": mode, "prop": {
                "repairsCents": 0, "cleaningAndMaintenanceCents": 0,
                "smallLandlordSafeHarbor": {"electSafeHarbor": True, "unadjustedBuildingBasisCents": 100_000_000, "averageAnnualGrossReceiptsCents": 1_000_000_001, "qualifyingMaintenanceAndImprovementsCents": 10_000},
            }},
            {"kind": "smallLandlord", "mode": mode, "prop": {
                "address": "10 Main St", "repairsCents": 100_050, "cleaningAndMaintenanceCents": 50_050,
                "smallLandlordSafeHarbor": {"electSafeHarbor": True, "unadjustedBuildingBasisCents": 20_000_050, "averageAnnualGrossReceiptsCents": 1_000_000_000, "qualifyingMaintenanceAndImprovementsCents": 250_000},
            }},
            {"kind": "smallLandlord", "mode": mode, "prop": {
                "address": "20 Main St", "repairsCents": 100_000, "cleaningAndMaintenanceCents": 50_000,
                "smallLandlordSafeHarbor": {"electSafeHarbor": True, "unadjustedBuildingBasisCents": 20_000_000, "averageAnnualGrossReceiptsCents": 500_000_000, "qualifyingMaintenanceAndImprovementsCents": 250_000},
            }},
            {"kind": "smallLandlord", "mode": mode, "prop": {
                "address": "30 Main St", "repairsCents": 100_000, "cleaningAndMaintenanceCents": 50_000,
                "smallLandlordSafeHarbor": {"electSafeHarbor": True, "unadjustedBuildingBasisCents": 20_000_000, "averageAnnualGrossReceiptsCents": 500_000_000, "qualifyingMaintenanceAndImprovementsCents": 250_001},
            }},
            {"kind": "smallLandlord", "mode": mode, "prop": {
                "name": "Cap Building", "repairsCents": 0, "cleaningAndMaintenanceCents": 0,
                "smallLandlordSafeHarbor": {"electSafeHarbor": True, "unadjustedBuildingBasisCents": 100_000_000, "averageAnnualGrossReceiptsCents": 1_000_000_000, "qualifyingMaintenanceAndImprovementsCents": 1_000_000},
            }},
            {"kind": "smallLandlord", "mode": mode, "prop": {
                "repairsCents": 50_000, "cleaningAndMaintenanceCents": 0,
                "smallLandlordSafeHarbor": {"electSafeHarbor": True, "unadjustedBuildingBasisCents": 50_000_000, "averageAnnualGrossReceiptsCents": 500_000_000, "qualifyingMaintenanceAndImprovementsCents": 0},
            }},
            {"kind": "smallLandlord", "mode": mode, "prop": {
                "repairsCents": 0, "cleaningAndMaintenanceCents": 0,
                "smallLandlordSafeHarbor": {"electSafeHarbor": True, "unadjustedBuildingBasisCents": 100, "averageAnnualGrossReceiptsCents": 100, "qualifyingMaintenanceAndImprovementsCents": 1},
            }},
            {"kind": "smallLandlord", "mode": mode, "prop": {
                "repairsCents": 0, "cleaningAndMaintenanceCents": 0,
                "smallLandlordSafeHarbor": {"electSafeHarbor": True, "unadjustedBuildingBasisCents": 1, "averageAnnualGrossReceiptsCents": 100, "qualifyingMaintenanceAndImprovementsCents": 0},
            }},
            {"kind": "evaluate", "mode": mode, "properties": None},
            {"kind": "evaluate", "mode": mode, "properties": []},
            {"kind": "evaluate", "mode": mode, "properties": [
                {"address": "Solo STR", "averageGuestStayDays": 4, "materialParticipation": False},
            ]},
            {"kind": "evaluate", "mode": mode, "properties": [
                {"isRoyalty": True, "averageGuestStayDays": 3, "materialParticipation": False, "smallLandlordSafeHarbor": {"electSafeHarbor": True, "unadjustedBuildingBasisCents": 0, "averageAnnualGrossReceiptsCents": 0, "qualifyingMaintenanceAndImprovementsCents": 10_000}},
                {"fairRentalDays": 10, "personalUseDays": 20, "averageGuestStayDays": 3, "materialParticipation": False, "smallLandlordSafeHarbor": {"electSafeHarbor": True, "unadjustedBuildingBasisCents": 0, "averageAnnualGrossReceiptsCents": 0, "qualifyingMaintenanceAndImprovementsCents": 10_000}},
                {"address": "  Beach House  ", "averageGuestStayDays": 7, "materialParticipation": False},
                {"address": "   ", "name": "  Cabin  ", "averageGuestStayDays": 1, "materialParticipation": False},
                {"averageGuestStayDays": 5, "materialParticipation": False, "smallLandlordSafeHarbor": {"electSafeHarbor": True, "unadjustedBuildingBasisCents": 20_000_000, "averageAnnualGrossReceiptsCents": 1_000_000, "qualifyingMaintenanceAndImprovementsCents": 50_000}},
                {"averageGuestStayDays": 7, "materialParticipation": True},
                {"averageGuestStayDays": 8, "materialParticipation": False},
                {"averageGuestStayDays": 0, "materialParticipation": False},
            ]},
        ])
    return cases


def _eval_small_landlord(prop: dict, mode: str) -> dict:
    sh = prop.get("smallLandlordSafeHarbor") or {}
    m = small_landlord_model(
        BoolVal(bool(sh.get("electSafeHarbor"))),
        IntVal(sh.get("unadjustedBuildingBasisCents", 0)),
        IntVal(sh.get("averageAnnualGrossReceiptsCents", 0)),
        IntVal(sh.get("qualifyingMaintenanceAndImprovementsCents", 0)),
        IntVal(prop.get("repairsCents", 0)),
        IntVal(prop.get("cleaningAndMaintenanceCents", 0)),
        mode,
    )
    vals = concrete_values(m)
    label = (prop.get("address") or "").strip() or (prop.get("name") or "").strip() or "Rental property"
    warnings = []
    if vals["warnIneligible"]:
        warnings.append({"code": "SCHEDULE_E_SMALL_LANDLORD_INELIGIBLE", "label": label})
    elif vals["warnCapExceeded"]:
        warnings.append({"code": "SCHEDULE_E_SMALL_LANDLORD_CAP_EXCEEDED", "label": label, "firstCents": vals["totalAnnualMaintenanceCents"], "secondCents": vals["annualCapCents"]})
    elif vals["warnElection"]:
        warnings.append({"code": "SCHEDULE_E_SMALL_LANDLORD_ELECTION_STATEMENT", "label": label, "firstCents": vals["allowedCents"], "secondCents": vals["annualCapCents"]})
    return {
        "elected": vals["elected"],
        "eligible": vals["eligible"],
        "unadjustedBuildingBasisCents": vals["unadjustedBuildingBasisCents"],
        "averageAnnualGrossReceiptsCents": vals["averageAnnualGrossReceiptsCents"],
        "annualCapCents": vals["annualCapCents"],
        "totalAnnualMaintenanceCents": vals["totalAnnualMaintenanceCents"],
        "allowedCents": vals["allowedCents"],
        "capExceeded": vals["capExceeded"],
        "warnings": warnings,
    }


def rental_safe_harbors_sync_expected(case: dict) -> dict:
    if case["kind"] == "str":
        stay = case["averageGuestStayDays"]
        m = str_activity_model(
            BoolVal(case["activityKind"] == "royalty"),
            BoolVal(stay is not None),
            IntVal(stay or 0),
            BoolVal(case["materialParticipation"]),
        )
        return concrete_values(m)
    if case["kind"] == "smallLandlord":
        return _eval_small_landlord(case["prop"], case["mode"])
    props = case["properties"]
    if not props:
        return {"warnings": []}
    warnings = []
    for prop in props:
        if _is_royalty_prop(prop) or _is_masters_excluded(prop):
            continue
        stay = prop.get("averageGuestStayDays")
        str_vals = concrete_values(str_activity_model(BoolVal(False), BoolVal(stay is not None), IntVal(stay or 0), BoolVal(bool(prop.get("materialParticipation")))))
        if str_vals["isStr"] and not str_vals["nonPassive"]:
            label = (prop.get("address") or "").strip() or (prop.get("name") or "").strip() or "Short-term rental"
            warnings.append({"code": "SCHEDULE_E_STR_MATERIAL_PARTICIPATION_REQUIRED", "label": label, "days": stay})
        warnings.extend(_eval_small_landlord(prop, case["mode"])["warnings"])
    return {"warnings": warnings}
