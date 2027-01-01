"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/form-8829.ts (IRC 280A)."""

from __future__ import annotations

from z3 import And, Ints, IntVal, Implies, Not, Or

from business_property_sync_common import decimal_rate, line, rated
from capital_assets_sync_common import bounded, scalar
from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, concrete_values, expect_counterexample, prove, zmax, z3_round_half_up_nonneg

RATE_CENTS, MAX_SQFT = 500, 300
TIER_ONE = ((9, "Casualty", "CasualtyLossesCents"), (10, "Mortgage", "MortgageInterestCents"), (11, "Taxes", "RealEstateTaxesCents"))
OPERATING = (
    (16, "ExcessMortgage", "ExcessMortgageInterestCents"), (17, "ExcessTaxes", "ExcessRealEstateTaxesCents"), (18, "Insurance", "InsuranceCents"),
    (19, "Rent", "RentCents"), (20, "Repairs", "RepairsCents"), (21, "Utilities", "UtilitiesCents"), (22, "Other", "OtherExpensesCents"),
)
SHARED_ACTUALS = (
    "priorYearOperatingCarryoverCents", "excessCasualtyLossesCents", "priorYearDepreciationCarryoverCents",
    "homeBasisOrFmvCents", "depreciationAllowableCents",
)
ACTUAL_FIELDS = (*(f"{side}{field}" for _, _, field in (*TIER_ONE, *OPERATING) for side in ("direct", "indirect")), *SHARED_ACTUALS)
MUTANTS = ("depreciation_first", "ignore_income_limit", "drop_carryover")


def expense_tiers_z3(limit, tier_one, operating, depreciation, casualty, mutant: str | None = None) -> dict:
    """IRC 280A(c)(5): mortgage/taxes, then operating costs, then depreciation against the income limit."""
    after_one = _max0(limit - tier_one)
    if mutant == "depreciation_first":
        allowed_dep = _min2(after_one, depreciation)
        allowed_op = _min2(after_one - allowed_dep, operating)
    else:
        allowed_op = operating if mutant == "ignore_income_limit" else _min2(after_one, operating)
        allowed_dep = _min2(_max0(after_one - allowed_op), depreciation)
    before_casualty = tier_one + allowed_op + allowed_dep
    casualty_portion = _min2(before_casualty, casualty)
    return dict(
        line15LimitAfterTier1Cents=after_one, line27AllowableOperatingCents=allowed_op, line28LimitForDepreciationCents=after_one - allowed_op,
        line33AllowableDepreciationTierCents=allowed_dep, line34TotalBeforeCasualtyReductionCents=before_casualty,
        line35CasualtyLossPortionCents=casualty_portion, line36AllowableDeductionCents=before_casualty - casualty_portion,
        line43OperatingCarryoverOutCents=IntVal(0) if mutant == "drop_carryover" else _max0(operating - allowed_op),
        line44DepreciationCarryoverOutCents=_max0(depreciation - allowed_dep),
    )


def simplified_z3(square_feet, limit, mode: str, mutant: str | None = None) -> dict:
    """Rev. Proc. 2013-13: $5 per square foot, at most 300 square feet, limited to income, no carryover."""
    capped = _max0(square_feet) if mutant == "uncapped_area" else _min2(_max0(square_feet), IntVal(MAX_SQFT))
    tentative = _line_nonneg(capped * RATE_CENTS, mode)
    allowed = tentative if mutant == "ignore_income_limit" else _min2(tentative, limit)
    return dict(cappedSquareFeet=capped, tentativeDeductionCents=tentative, deductionCents=allowed, disallowedByIncomeLimitCents=tentative - allowed)


def prove_form_8829_home_office_sync() -> None:
    limit, tier_one, operating, depreciation, casualty, area = Ints("ho_limit ho_tier1 ho_operating ho_depreciation ho_casualty ho_area")
    dom = [bounded(0, 500_000_000, limit, tier_one, operating, depreciation, casualty), bounded(-10, 100_000, area)]

    def tier_law(mutant: str | None):
        r = expense_tiers_z3(limit, tier_one, operating, depreciation, casualty, mutant)
        op, dep = r["line27AllowableOperatingCents"], r["line33AllowableDepreciationTierCents"]
        return And(
            r["line36AllowableDeductionCents"] >= 0, r["line34TotalBeforeCasualtyReductionCents"] <= zmax(limit, tier_one),
            op + r["line43OperatingCarryoverOutCents"] == operating, dep + r["line44DepreciationCarryoverOutCents"] == depreciation,
            Implies(dep > 0, op == operating), Or(op + dep == operating + depreciation, tier_one + op + dep >= limit),
        )

    prove("home-office deduction tiers respect the income limit and conserve carryovers", [*dom, Not(tier_law(None))])
    for mutant in MUTANTS:
        expect_counterexample(f"home-office tiers {mutant}", [*dom, Not(tier_law(mutant))])
    allowed = expense_tiers_z3(limit, tier_one, operating, depreciation, casualty)["line36AllowableDeductionCents"]
    expect_counterexample("home-office zero income limit does not exclude tier-one deductions", [*dom, limit == 0, allowed != 0])
    for mode in ROUNDING_MODES:
        def flat_law(mutant: str | None, m_mode: str = mode):
            r = simplified_z3(area, limit, m_mode, mutant)
            return And(
                r["deductionCents"] >= 0, r["deductionCents"] <= 150_000, r["deductionCents"] <= limit,
                r["deductionCents"] + r["disallowedByIncomeLimitCents"] == 500 * _min2(_max0(area), IntVal(300)),
            )

        prove(f"home-office simplified method cap {mode}", [*dom, Not(flat_law(None))])
        for mutant in ("uncapped_area", "ignore_income_limit"):
            expect_counterexample(f"home-office simplified {mode} {mutant}", [*dom, Not(flat_law(mutant))])


def _regular(entry: dict, owner: str, limit: int, mode: str) -> dict:
    def amount(key: str) -> int:
        return line(entry.get(key) or 0, mode)

    area, home = max(0, entry["squareFeet"]), max(0, entry.get("totalHomeSquareFeet") or 0)
    share = min(1, area / home) if home > 0 else 0
    num, den = decimal_rate(float(share))
    hundredths = scalar(z3_round_half_up_nonneg(IntVal(min(area, home) * 10_000), IntVal(home))) if home > 0 else 0
    basis, land = amount("homeBasisOrFmvCents"), amount("landValueCents")
    building = max(0, basis - land)
    business_building = rated(building, num, den, mode)
    percent = entry.get("depreciationPercent") or 0
    stated = entry.get("depreciationAllowableCents")
    depreciation = rated(business_building, *decimal_rate(percent / 100), mode) if stated is None else line(stated, mode)
    rows = {
        f"line{number}{side}{label}Cents": amount(f"{side.lower()}{field}")
        for number, label, field in (*TIER_ONE, *OPERATING) for side in ("Direct", "Indirect")
    }

    def subtotal(group, side: str) -> int:
        return sum(rows[f"line{number}{side}{label}Cents"] for number, label, _ in group)

    one_direct, one_indirect, op_direct, op_indirect = (subtotal(group, side) for group in (TIER_ONE, OPERATING) for side in ("Direct", "Indirect"))
    one_business, op_business = rated(one_indirect, num, den, mode), rated(op_indirect, num, den, mode)
    tier_one = one_direct + one_business
    prior_operating, casualty_excess, prior_depreciation = (amount(key) for key in SHARED_ACTUALS[:3])
    operating = op_direct + op_business + prior_operating
    depreciation_tier = casualty_excess + depreciation + prior_depreciation
    tiers = concrete_values(expense_tiers_z3(*(IntVal(v) for v in (limit, tier_one, operating, depreciation_tier, amount("casualtyLossPortionCents")))))
    deduction = tiers["line36AllowableDeductionCents"]
    carry_op, carry_dep = tiers["line43OperatingCarryoverOutCents"], tiers["line44DepreciationCarryoverOutCents"]
    return {
        "method": "regular", "owner": owner, "squareFeet": entry["squareFeet"], "cappedSquareFeet": area,
        "ratePerSquareFootCents": rated(deduction, 1, area, "cents") if area > 0 else 0,
        "tentativeDeductionCents": max(0, tier_one + operating + depreciation_tier - tiers["line35CasualtyLossPortionCents"]),
        "grossIncomeLimitCents": limit, "deductionCents": deduction, "disallowedByIncomeLimitCents": carry_op + carry_dep,
        "operatingCarryoverOutCents": carry_op, "depreciationCarryoverOutCents": carry_dep, "totalCarryoverOutCents": carry_op + carry_dep,
        "regular": {
            "totalHomeSquareFeet": home, "businessPercent": share, "businessPercentDisplay": hundredths / 100, "line8TentativeProfitCents": limit,
            **rows, "line12DirectSubtotalCents": one_direct, "line12IndirectSubtotalCents": one_indirect,
            "line13IndirectBusinessCents": one_business, "line14SubtotalCents": tier_one,
            "line23DirectOperatingSubtotalCents": op_direct, "line23IndirectOperatingSubtotalCents": op_indirect,
            "line24IndirectOperatingBusinessCents": op_business, "line25PriorOperatingCarryoverCents": prior_operating,
            "line26TotalOperatingCents": operating, "line29ExcessCasualtyCents": casualty_excess, "line30DepreciationCents": depreciation,
            "line31PriorDepreciationCarryoverCents": prior_depreciation, "line32TotalDepreciationTierCents": depreciation_tier,
            "line37HomeBasisOrFmvCents": basis, "line38LandValueCents": land, "line39BuildingBasisCents": building,
            "line40BusinessBuildingBasisCents": business_building, "line41DepreciationPercent": percent,
            "line42DepreciationAllowableCents": depreciation, **tiers,
        },
    }


def form_8829_home_office_sync_expected(case: dict) -> dict:
    constants = {"rateCents": RATE_CENTS, "maxSquareFeet": MAX_SQFT, "maxDeductionCents": RATE_CENTS * MAX_SQFT}
    entry = case["input"]
    if entry is None:
        return {**constants, "result": None}
    owner = entry.get("owner") or case["defaultOwner"]
    if owner == "spouse" and not case["joint"]:
        return {**constants, "result": None}
    profit = case["primaryProfit"] if owner == "primary" else case["spouseProfit"]
    limit = max(0, profit)
    method = entry.get("method") or ("regular" if any((entry.get(key) or 0) > 0 for key in ACTUAL_FIELDS) else "simplified")
    if method == "regular":
        return {**constants, "result": _regular(entry, owner, limit, case["mode"])}
    flat = concrete_values(simplified_z3(IntVal(entry["squareFeet"]), IntVal(limit), case["mode"]))
    return {**constants, "result": {
        "method": "simplified", "owner": owner, "squareFeet": entry["squareFeet"], "ratePerSquareFootCents": RATE_CENTS, "grossIncomeLimitCents": limit, **flat,
    }}


def form_8829_home_office_sync_cases() -> list[dict]:
    def case(entry: dict | None, profit: int = 5_000_000, mode: str = "cents", **extra) -> dict:
        return {"input": entry, "defaultOwner": "primary", "primaryProfit": profit, "spouseProfit": 777_777, "joint": True, "mode": mode, **extra}

    full = {key: 10_037 + 7_531 * index for index, key in enumerate(ACTUAL_FIELDS)}
    full |= {"homeBasisOrFmvCents": 31_234_567, "landValueCents": 6_000_049, "casualtyLossPortionCents": 4_321, "method": "regular", "squareFeet": 333, "totalHomeSquareFeet": 1_789}
    computed = {key: value for key, value in full.items() if key != "depreciationAllowableCents"} | {"depreciationPercent": 2.564}
    rows = [case(None), case({"squareFeet": 200})]
    rows += [case({"squareFeet": 200, "totalHomeSquareFeet": 1_000, key: 1}) for key in ACTUAL_FIELDS]
    for mode in ROUNDING_MODES:
        rows += [case(entry, profit, mode) for entry in (full, computed) for profit in (90_000_000, 1_250_000, 400_000, 150_050, 0, -500)]
        rows += [case({**computed, "squareFeet": area, "totalHomeSquareFeet": home}, 2_000_000, mode) for area, home in ((0, 1_000), (1, 1), (1, 3), (1_500, 1_000), (3_000, 1_000), (0, 0), (250, 0))]
        rows += [case({"method": "simplified", "squareFeet": area}, profit, mode) for area in (0, 1, 299, 300, 301) for profit in (0, 499, 149_950, 150_000, 9_000_000)]
    rows += [
        case({"method": "regular", "squareFeet": 0}, 0), case({"method": "regular", "squareFeet": 0}), case({"method": "regular", "squareFeet": 100}),
        case({"method": "simplified", "squareFeet": 100, "directRentCents": 5_000}),
        case({"method": "regular", "squareFeet": 100, "totalHomeSquareFeet": 400, "homeBasisOrFmvCents": 500, "landValueCents": 900, "depreciationPercent": 100}),
        case({"method": "regular", "squareFeet": 100, "totalHomeSquareFeet": 400, "directInsuranceCents": 50, "casualtyLossPortionCents": 900}),
    ]
    rows += [
        case({"squareFeet": 200, **({"owner": owner} if owner else {})}, 60_000, defaultOwner=default, spouseProfit=45_000, joint=joint)
        for owner in (None, "primary", "spouse") for default in ("primary", "spouse") for joint in (True, False)
    ]
    return rows
