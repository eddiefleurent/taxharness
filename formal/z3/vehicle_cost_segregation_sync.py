"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/form-4562-vehicles-costseg.ts (IRC 168(k), 179(b)(5), 280F)."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, Int, Ints, IntVal, Not

from business_property_sync_common import allocate, decimal_rate, line, rated
from capital_assets_sync_common import bounded, date_z3, scalar
from common import ROUNDING_MODES, _alloc_prop_exact_z3, _max0, _min2, concrete_values, expect_counterexample, prove, z3_round_half_up_nonneg
from sync_dates import date_before_z3
from vehicle_cost_segregation_sync_cases import vehicle_cost_segregation_sync_cases as vehicle_cost_segregation_sync_cases

SUV_179_CAPS = {2022: 2_700_000, 2023: 2_890_000, 2024: 3_050_000, 2025: 3_130_000, 2026: 3_200_000}
AUTO_CAPS = {
    2022: (1_920_000, 1_120_000, 1_800_000, 1_080_000, 646_000), 2023: (2_020_000, 1_220_000, 1_950_000, 1_170_000, 696_000),
    2024: (2_040_000, 1_240_000, 1_980_000, 1_190_000, 716_000), 2025: (2_020_000, 1_220_000, 1_960_000, 1_180_000, 706_000),
    2026: (2_030_000, 1_230_000, 1_980_000, 1_190_000, 716_000),
}
BONUS_PERCENT = {2022: (100, 100), 2023: (80, 80), 2024: (60, 60), 2025: (100, 40), 2026: (100, 20)}
ACQUIRED_AFTER = (2025, 1, 19)
COMPONENTS = (("5yr", 5, "5-yr cost seg"), ("7yr", 7, "7-yr cost seg"), ("15yr", 15, "15-yr cost seg"))
CAP_MUTANTS = ("uncapped_macrs", "bonus_first_uncapped")


def auto_cap_z3(cap, sec179, bonus, macrs, mutant: str | None = None) -> dict:
    """IRC 280F(a): the annual limit absorbs section 179 first, then bonus, then regular MACRS."""
    allowed179 = _min2(sec179, cap)
    allowed_bonus = bonus if mutant == "bonus_first_uncapped" else _min2(bonus, cap - allowed179)
    allowed_macrs = macrs if mutant == "uncapped_macrs" else _min2(macrs, _max0(cap - allowed179 - allowed_bonus))
    return dict(section179TentativeAssetCents=allowed179, bonusCents=allowed_bonus, macrsCents=allowed_macrs)


def auto_year_cap_z3(year: int, recovery_year, with_bonus):
    first_bonus, first, second, third, later = (IntVal(cap) for cap in AUTO_CAPS[year])
    return If(recovery_year <= 1, If(with_bonus, first_bonus, first), If(recovery_year == 2, second, If(recovery_year == 3, third, later)))


def bonus_rate_z3(tax_year, statutory, transition, has_acquired, acquired, has_placed, placed, elects_forty) -> dict:
    """IRC 168(k)(10) and P.L. 119-21 section 70301: 100% only for property acquired after January 19, 2025."""
    before = And(has_acquired, Not(date_before_z3(ACQUIRED_AFTER, acquired)))
    placed_before = And(has_placed, Not(date_before_z3(ACQUIRED_AFTER, placed)))
    old_law = If(tax_year < 2025, True, If(before, True, placed_before))
    elected = And(Not(old_law), tax_year == 2025, elects_forty)
    late = And(has_acquired, _after(acquired, has_placed, placed, tax_year))
    return dict(
        bonusRatePercent=If(old_law, transition, If(elected, 40, statutory)), electedForty=elected,
        acquisitionDateUnconfirmed=If(old_law, late, If(late, True, And(Not(elected), Not(has_acquired)))),
    )


def _after(acquired, has_placed, placed, tax_year):
    year_end = (tax_year, IntVal(12), IntVal(31))
    return If(has_placed, date_before_z3(placed, acquired), date_before_z3(year_end, acquired))


def prove_vehicle_cost_segregation_sync() -> None:
    cap, sec179, bonus, macrs = Ints("veh_cap veh_179 veh_bonus veh_macrs")
    dom = [bounded(0, 50_000_000, cap, sec179, bonus, macrs)]

    def cap_law(mutant: str | None):
        r = auto_cap_z3(cap, sec179, bonus, macrs, mutant)
        a, b, c = r["section179TentativeAssetCents"], r["bonusCents"], r["macrsCents"]
        return And(
            a >= 0, b >= 0, c >= 0, a <= sec179, b <= bonus, c <= macrs, a + b + c == _min2(cap, sec179 + bonus + macrs),
            Implies(c > 0, And(a == sec179, b == bonus)), Implies(b > 0, a == sec179),
        )

    prove("IRC 280F passenger-auto cap absorbs section 179, bonus, then MACRS", [*dom, Not(cap_law(None))])
    for mutant in CAP_MUTANTS:
        expect_counterexample(f"IRC 280F cap {mutant}", [*dom, Not(cap_law(mutant))])
    recovery_year = Int("veh_recovery_year")
    for year in AUTO_CAPS:
        first = auto_year_cap_z3(year, IntVal(1), BoolVal(True)) - auto_year_cap_z3(year, IntVal(1), BoolVal(False))
        later = auto_year_cap_z3(year, recovery_year, BoolVal(True))
        prove(f"IRC 280F(a)(1) bonus uplift is $8,000 and later years fall to the succeeding-year cap {year}", [
            recovery_year >= 4, Not(And(first == 800_000, later == auto_year_cap_z3(year, IntVal(4), BoolVal(False)), later < AUTO_CAPS[year][3])),
        ])

    five, seven, fifteen, building = Ints("seg_five seg_seven seg_fifteen seg_building")
    total = Int("seg_total")
    weights = [five, seven, fifteen, building]
    seg_dom = [bounded(0, 1_000, *weights), bounded(0, 1_000, total), sum(weights) > 0, total <= sum(weights)]
    for mode in ROUNDING_MODES:
        quotients = [tuple(Ints(f"seg_{mode}_q{index} seg_{mode}_r{index}")) for index in range(4)]
        shares, division = _alloc_prop_exact_z3(total, weights, mode, quotients)
        prove(f"cost-segregation component allocation conserves the parent amount {mode}", [*seg_dom, division, Not(sum(shares) == total)])


def _label(raw: str | None, fallback: str) -> str:
    return (raw or "").strip() or fallback


def _depreciable(cost: int, percent: float, mode: str) -> int:
    num, den = decimal_rate(percent)
    return rated(cost, scalar(z3_round_half_up_nonneg(IntVal(num * 10_000), IntVal(den))), 1_000_000, mode)


def _classify(asset: dict) -> str:
    if asset.get("vehicleCategory") is not None:
        return asset["vehicleCategory"]
    weight = asset.get("gvwrLbs") or 0
    return "none" if weight <= 0 else "passenger_auto" if weight <= 6_000 else "heavy_suv" if weight <= 14_000 else "heavy_non_suv"


def _split(asset: dict, segments: list[int], parent: int, mode: str, warnings: list[dict]) -> list[dict]:
    if sum(segments) > parent:
        warnings.append({"code": "FORM_4562_COST_SEG_BASIS_EXCEEDED", "cents": [sum(segments), parent]})
        segments = allocate(parent, segments, mode)
    building = parent - sum(segments)
    label, life = _label(asset.get("description"), "Building"), asset["recoveryPeriodYears"]
    warnings.append({"code": "FORM_4562_COST_SEGREGATION_STUDY", "cents": [sum(segments), building], "label": label})
    parts = [(cents, *component, asset["bonusEligible"]) for cents, component in zip(segments, COMPONENTS, strict=True) if cents > 0]
    parts += [(building, "building", life, f"{life}-yr building", False)] if building > 0 else []
    costs = [part[0] for part in parts]
    depreciable = allocate(_depreciable(parent, asset["businessUsePercent"], mode), costs, mode)
    short_life = [0 if part[1] == "building" else basis for part, basis in zip(parts, depreciable, strict=True)]
    prior = allocate(line(asset["priorDepreciationCents"], mode), costs, mode)
    expensing = asset.get("priorExpensingCents")
    expensed = [expensing] * len(parts) if not expensing or line(expensing, mode) == 0 else allocate(line(expensing, mode), costs, mode)
    elected = allocate(min(line(asset["section179ElectedCents"], mode), sum(short_life)), short_life, mode)
    carried = allocate(line(asset["priorYearSection179CarryforwardCents"], mode) if sum(short_life) > 0 else 0, short_life, mode)
    keep = ("activity", "businessUsePercent", "placedInServiceYear", "vehicleCategory")
    return [
        {
            "asset": {
                **{key: asset.get(key) for key in keep}, "description": f"{label} ({suffix})", "costBasisCents": cents, "recoveryPeriodYears": years,
                "convention": asset.get("convention") if tag == "building" else None, "method": asset.get("method") if tag == "building" else None,
                "bonusEligible": bonus, "section179ElectedCents": elected[index], "priorDepreciationCents": prior[index], "priorExpensingCents": expensed[index],
                "priorYearSection179CarryforwardCents": carried[index], "costSegregation": None,
            },
            "exactDepreciableBasisCents": depreciable[index], "costSegComponent": tag,
        }
        for index, (cents, tag, years, suffix, bonus) in enumerate(parts)
    ]


ASSET_KEYS = (
    "activity", "businessUsePercent", "placedInServiceYear", "vehicleCategory", "description", "costBasisCents", "recoveryPeriodYears", "convention", "method",
    "bonusEligible", "section179ElectedCents", "priorDepreciationCents", "priorExpensingCents", "priorYearSection179CarryforwardCents", "costSegregation",
)


def _expand(case: dict) -> dict:
    mode, rows, warnings = case["mode"], [], []
    for asset in case["assets"]:
        whole = {"asset": {key: asset.get(key) for key in ASSET_KEYS}, "exactDepreciableBasisCents": None, "costSegComponent": None}
        study = asset.get("costSegregation")
        segments = [line(study[key], mode) for key in ("fiveYearCents", "sevenYearCents", "fifteenYearCents")] if study else [0]
        parent = line(asset["costBasisCents"], mode)
        if sum(segments) == 0 or parent == 0:
            rows.append(whole)
        elif not study["studyCompleted"]:
            warnings.append({"code": "FORM_4562_COST_SEG_STUDY_INCOMPLETE", "cents": [sum(segments)], "label": _label(asset.get("description"), "Building")})
            rows.append(whole)
        else:
            rows += _split(asset, segments, parent, mode, warnings)
    return {"expanded": rows, "warnings": warnings}


def _pre_rules(case: dict) -> dict:
    asset, category, eligible, method, year = (case[key] for key in ("asset", "category", "eligible", "method", "taxYear"))
    if category == "none":
        return {"eligible179Cents": eligible, "allowBonus": True, "method": method, "warnings": []}
    if asset["businessUsePercent"] <= 50:
        warning = {"code": "FORM_4562_VEHICLE_BUSINESS_USE_50_OR_LESS", "cents": [], "label": asset.get("description") or "Listed vehicle"}
        return {"eligible179Cents": 0, "allowBonus": False, "method": "SL", "warnings": [warning]}
    cap = SUV_179_CAPS[year]
    capped = category == "heavy_suv" and eligible > cap
    warnings = [{"code": "FORM_4562_HEAVY_SUV_179_CAPPED", "cents": [cap]}] if capped else []
    return {"eligible179Cents": cap if capped else eligible, "allowBonus": True, "method": method, "warnings": warnings}


def _auto_cap(case: dict) -> dict:
    placed, year, percent = case["placedYear"], case["taxYear"], case["businessUsePercent"]
    amounts = [case[key] for key in ("section179", "bonus", "macrs")]
    asked = dict(zip(("section179TentativeAssetCents", "bonusCents", "macrsCents"), amounts, strict=True))
    if case["category"] != "passenger_auto" or placed > year:
        return {**asked, "capAppliedCents": None, "warnings": []}
    table_year = max(2022, placed) if placed <= 2026 else case["paramsYear"]
    full = auto_year_cap_z3(table_year, IntVal(year - placed + 1), BoolVal(case["bonusNow"] and percent > 50))
    cap = _depreciable(scalar(full), percent, case["mode"])
    if sum(amounts) <= cap:
        return {**asked, "capAppliedCents": None, "warnings": []}
    allowed = concrete_values(auto_cap_z3(IntVal(cap), *(IntVal(amount) for amount in amounts)))
    warning = {"code": "FORM_4562_PASSENGER_AUTO_280F_CAPPED", "cents": [cap], "recoveryYear": year - placed + 1}
    return {**allowed, "capAppliedCents": cap, "warnings": [warning]}


def _bonus(case: dict) -> dict:
    asset, year = case["asset"], case["taxYear"]
    (has_acquired, acquired), (has_placed, placed) = date_z3(asset.get("acquisitionDate")), date_z3(asset.get("placedInServiceDate"))
    statutory, transition = BONUS_PERCENT[year]
    rate = bonus_rate_z3(IntVal(year), statutory, transition, has_acquired, acquired, has_placed, placed, BoolVal(asset.get("bonusElection") == "40_percent"))
    return {**concrete_values(rate), "warningLabel": _label(asset.get("description"), "Bonus-eligible asset")}


def _placed(case: dict) -> dict:
    asset, raw = case["asset"], case["asset"].get("placedInServiceDate")
    if raw and len(raw) == 10:
        return {"year": int(raw[:4]), "month": max(1, min(12, int(raw[5:7])))}
    return {"year": asset.get("placedInServiceYear") or case["fallbackYear"], "month": 1}


def _election(case: dict) -> list[str]:
    electing = {claim["owner"] for claim in case["claims"] if claim["electedForty"]}
    mixed = any(claim["owner"] in electing and claim["bonusRatePercent"] == 100 for claim in case["claims"])
    codes = ("FORM_4562_BONUS_40_PERCENT_ELECTION_STATEMENT", *(["FORM_4562_BONUS_40_PERCENT_ELECTION_INCONSISTENT"] if mixed else []))
    return list(codes) if electing else []


_KINDS = {
    "classify": lambda case: _classify(case["asset"]), "expand": _expand, "preRules": _pre_rules,
    "autoCap": _auto_cap, "bonus": _bonus, "placed": _placed, "election": _election,
}


def vehicle_cost_segregation_sync_expected(case: dict):
    return _KINDS[case["kind"]](case)
