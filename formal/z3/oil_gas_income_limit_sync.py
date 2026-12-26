"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/oil-gas-fixed-point.ts (IRC 57(a)(2), 469, 613A(d)(1))."""

from __future__ import annotations

from z3 import And, BoolVal, Ints, IntVal, Not

from business_property_sync_common import allocate, line, rated
from capital_assets_sync_common import bounded, scalar
from common import ROUNDING_MODES, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove
from oil_gas_fixed_point import _passive_amt_adjustments_model
from oil_gas_income_limit_sync_cases import oil_gas_income_limit_sync_cases as oil_gas_income_limit_sync_cases
from oil_gas_property_sync import idc_preference_z3, oil_gas_breaks_expected, refreshed_warnings
from social_security import social_security_model

STANDARD_DEDUCTION_SINGLE = {2025: 1_575_000, 2026: 1_610_000}
NONITEMIZER_CHARITY_CAP = {2025: 0, 2026: 100_000}
MAX_PASSES = 24


def income_limit_step_z3(base, other_income, benefits, available, mode: str, mutant: str | None = None):
    """One pass of the IRC 613A(d)(1) limit: 65% of taxable income computed without the percentage depletion itself."""
    limit = base if mutant == "limit_on_full_income" else _round_nonneg(base * 65, 100, mode)
    depletion = _min2(available, limit)
    net = other_income - depletion
    taxable_benefits = social_security_model("single", benefits, net, IntVal(0), BoolVal(False), mode)["taxableCents"]
    addback = IntVal(0) if mutant == "limit_after_depletion" else depletion
    return _max0(net + taxable_benefits - STANDARD_DEDUCTION_SINGLE[2025] + addback)


def prove_oil_gas_income_limit_sync() -> None:
    first, second, other, benefits, available = Ints("oil_first oil_second oil_other oil_benefits oil_available")
    dom = [bounded(0, 50_000_000, first, second, other, benefits, available), first < second]
    for mode in ROUNDING_MODES:
        unit = 1 if mode == "cents" else 100
        whole = [value % unit == 0 for value in (first, second, other, benefits, available)] if unit > 1 else []

        def without_benefits(mutant: str | None, m_mode: str = mode):
            return income_limit_step_z3(first, other, IntVal(0), available, m_mode, mutant) == _max0(other - STANDARD_DEDUCTION_SINGLE[2025])

        prove(f"oil-gas income limit base excludes its own percentage depletion {mode}", [*dom, *whole, Not(without_benefits(None))])
        expect_counterexample(f"oil-gas income limit base {mode} limit_after_depletion", [*dom, *whole, Not(without_benefits("limit_after_depletion"))])

        taxable = income_limit_step_z3(first, other, benefits, available, mode)
        prove(f"oil-gas income limit base stays between zero and all income {mode}", [*dom, *whole, Not(And(taxable >= 0, taxable <= other + benefits))])

        def contracts(mutant: str | None, m_mode: str = mode, m_unit: int = unit):
            low, high = (income_limit_step_z3(base, other, benefits, available, m_mode, mutant) for base in (first, second))
            return And(10_000 * (low - high) <= 5_525 * (second - first) + 30_000 * m_unit, high <= low + 3 * m_unit)

        prove(f"oil-gas income limit feedback through taxable benefits contracts {mode}", [*dom, *whole, Not(contracts(None))])
        expect_counterexample(f"oil-gas income limit feedback {mode} limit_on_full_income", [*dom, *whole, Not(contracts("limit_on_full_income"))])


def _percentage_depletion(prop: dict) -> int:
    allowed = prop["allowedPercentageDepletionCents"]
    return allowed if prop["allowedDepletionCents"] == allowed else 0


def _is_passive(prop: dict) -> bool:
    return prop["source"] == "standalone" and prop["isWorkingInterest"] and not prop["nonpassiveWorkingInterest"]


def _evaluate(case: dict, base: int, initial: bool) -> dict:
    mode, year = case["mode"], case["taxYear"]
    amounts = {key: line(case[key], mode) for key in ("wages", "contractorWages", "benefits", "reitDividends")}
    duplicates = {royalty["name"].strip().lower() for royalty in case["royalties"]}

    def reported(prop: dict) -> bool:
        return prop["isWorkingInterest"] or prop["propertyName"].strip().lower() not in duplicates

    if initial:
        before = [line(p["grossIncomeCents"], mode) - line(p["operatingExpensesCents"], mode) - line(p["intangibleDrillingCostsCents"], mode) for p in case["properties"] if reported(p)]
        base = max(0, max(0, amounts["wages"] + amounts["reitDividends"] + sum(line(b["grossReceiptsCents"], mode) for b in case["businesses"])) + sum(before))
    owned = [{"property": b["oilGas"], "owner": "primary", "businessIndex": i} for i, b in enumerate(case["businesses"]) if b.get("oilGas")]
    breaks = oil_gas_breaks_expected({"input": {"properties": case["properties"], "taxableIncomeBeforeDepletionOverrideCents": case["override"]}, "extras": owned, "taxableBase": base, "mode": mode})
    props = breaks["result"]["properties"] if breaks else []
    passive = [prop for prop in props if _is_passive(prop)]
    royalties = [prop for prop in props if prop["source"] == "standalone" and not prop["isWorkingInterest"] and reported(prop)]
    active = [prop for prop in props if prop["nonpassiveWorkingInterest"] and prop["source"] == "standalone"]
    business = sum(line(b["grossReceiptsCents"], mode) for b in case["businesses"]) - sum(p["idcDeductionCents"] + p["allowedDepletionCents"] for p in props if p["source"] == "schedule_c")
    activities = [line(cents, mode) for cents in case["passiveIncome"]] + [prop["netOilGasIncomeCents"] for prop in passive]
    suspended = allocate(max(0, -sum(activities)), [max(0, -net) for net in activities], mode)[len(case["passiveIncome"]):] if activities else []
    royalty_net = sum(prop["netOilGasIncomeCents"] for prop in royalties) + sum(line(r["cents"], mode) for r in case["royalties"])
    wages = amounts["wages"] + amounts["contractorWages"]
    other = wages + amounts["reitDividends"] + business + sum(prop["netOilGasIncomeCents"] for prop in active) + royalty_net + max(0, sum(activities))
    agi = other + scalar(social_security_model("single", IntVal(amounts["benefits"]), IntVal(other), IntVal(0), BoolVal(False), mode)["taxableCents"])
    charity = min(line(case["charity"], mode), NONITEMIZER_CHARITY_CAP[year], rated(max(0, agi), 3, 5, mode))
    before_qbi = agi - STANDARD_DEDUCTION_SINGLE[year] - charity
    taxable = before_qbi - min(rated(amounts["reitDividends"], 1, 5, mode), rated(max(0, before_qbi), 1, 5, mode))
    limits = {id(prop): held for prop, held in zip(passive, suspended, strict=True)}
    addback = sum(
        max(0, _percentage_depletion(prop) - limits[id(prop)]) if id(prop) in limits else _percentage_depletion(prop) if any(prop is row for row in (*active, *royalties)) or prop["source"] == "schedule_c" else 0
        for prop in props
    )
    return {
        "breaks": breaks, "passive": passive, "suspended": limits, "otherPassive": sum(activities) - sum(p["netOilGasIncomeCents"] for p in passive),
        "wages": wages, "agi": agi, "beforeQbi": before_qbi, "taxable": taxable, "scheduleE": royalty_net + max(0, sum(activities)), "nextBase": max(0, taxable + addback),
    }


def _resolved(case: dict) -> dict:
    current = _evaluate(case, 0, True)
    if current["breaks"] is None or case["override"] is not None:
        return current
    seen: set[int] = set()
    for _ in range(MAX_PASSES):
        base = current["nextBase"]
        if base in seen:
            break
        seen.add(base)
        current = _evaluate(case, base, False)
    return current


def _reallocated(props: list[dict], suspended: dict[int, int], mode: str) -> list[dict]:
    """Re-run the 65% drilling-cost offset with only the deductions that IRC 469 allowed this year."""
    excess, net = [], []
    for prop in props:
        held = suspended.get(id(prop), 0)
        deductions = prop["operatingExpensesCents"] + prop["idcDeductionCents"] + prop["allowedDepletionCents"]
        kept = [rated(prop[key], deductions - held, deductions, mode) if held else prop[key] for key in ("excessIdcCents", "excessDepletionAmtPreferenceCents")]
        excess.append(kept[0])
        net.append(prop["netOilGasIncomeCents"] + held + sum(kept))
    shares = allocate(scalar(idc_preference_z3(IntVal(sum(excess)), IntVal(sum(net)), mode)), excess, mode)
    rows = []
    for prop, share in zip(props, shares, strict=True):
        key = next((name for name in ("independentProducerExcessIdcCents", "idcAmtPreferenceCents") if prop[name] > 0), None)
        rows.append({**prop, key: share} if key and id(prop) not in suspended else prop)
    return rows


def _reconciled(state: dict, mode: str) -> tuple[dict, bool]:
    result, passive, suspended = state["breaks"]["result"], state["passive"], state["suspended"]
    if not passive:
        return result, False

    def total(rows: list[dict], key: str) -> int:
        return sum(prop[key] for prop in rows)

    net, depletion, drilling, independent = (IntVal(total(passive, key)) for key in ("netOilGasIncomeCents", "excessDepletionAmtPreferenceCents", "idcAmtPreferenceCents", "independentProducerExcessIdcCents"))
    shift = concrete_values(_passive_amt_adjustments_model(net, IntVal(state["otherPassive"]), depletion, drilling, independent)[0])
    props = _reallocated(result["properties"], suspended, mode) if any(suspended.values()) else result["properties"]
    outside = [prop for prop in props if id(prop) not in suspended]
    preference, depletion_preference = total(outside, "idcAmtPreferenceCents"), total(outside, "excessDepletionAmtPreferenceCents")
    shown = {key: shift[key] for key in ("passiveAmtAdjustmentCents", "passiveDepletionAmtAdjustmentCents") if shift[key] != 0}
    return {
        **result, "properties": props, "nonIndependentIdcAmtPreferenceCents": preference, "totalIdcAmtPreferenceCents": preference,
        "independentProducerExcessIdcCents": total(outside, "independentProducerExcessIdcCents") + shift["passiveIndependentIdcAmtDeltaCents"],
        "totalExcessDepletionAmtPreferenceCents": depletion_preference, **shown, "totalAmtPreferenceCents": preference + depletion_preference + shift["passiveAmtAdjustmentCents"],
    }, True


def oil_gas_income_limit_sync_expected(case: dict) -> dict | int:
    if case["kind"] == "deferral":
        amounts = case["breaks"] or {}
        return amounts.get("nonIndependentIdcAmtPreferenceCents", 0) + amounts.get("passiveAmtAdjustmentCents", 0) - amounts.get("passiveDepletionAmtAdjustmentCents", 0)
    state = _resolved(case)
    resolved = {
        "wagesCents": state["wages"], "agiCents": state["agi"], "scheduleECents": state["scheduleE"],
        "taxableBeforeQbiCents": state["beforeQbi"], "taxableIncomeBeforeFloorCents": state["taxable"],
    }
    if state["breaks"] is None:
        return {**resolved, "oilGas": None, "reconciled": None, "reorderedMatches": True, "warnings": [], "deferralCents": 0}
    reconciled, refreshed = _reconciled(state, case["mode"])
    codes = ["OIL_GAS_IDC_WORKING_INTEREST", "OIL_GAS_PERCENTAGE_DEPLETION"]
    stale = [{"code": code, "cents": [], "nonpassive": False, "limited": False} for code in codes]
    deferral = reconciled["nonIndependentIdcAmtPreferenceCents"] + reconciled.get("passiveAmtAdjustmentCents", 0) - reconciled.get("passiveDepletionAmtAdjustmentCents", 0)
    return {**resolved, "oilGas": state["breaks"]["result"], "reconciled": reconciled, "reorderedMatches": True, "warnings": refreshed_warnings(reconciled, codes) if refreshed else stale, "deferralCents": deferral}
