"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/oil-gas-breaks.ts (IRC 57(a), 263(c), 613A)."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Int, Ints, IntVal, Not

from business_property_sync_common import allocate, line
from capital_assets_sync_common import bounded, scalar
from common import ROUNDING_MODES, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove, zmax
from oil_gas_property_sync_cases import oil_gas_property_sync_cases as oil_gas_property_sync_cases

PROPERTY_MUTANTS = ("ignore_net_income_limit", "amortize_in_full", "excess_over_full_cost")
EXCEPTION_MUTANTS = ("cap_on_reduced_income", "no_exception")


def property_terms_z3(gross, expenses, idc, amortize, independent, percent, carry, mode: str, mutant: str | None = None) -> dict:
    """IRC 263(c)/59(e) drilling costs and the IRC 613A(c)/613(a) 100%-of-net-income depletion limit."""
    deducted = idc if mutant == "amortize_in_full" else If(amortize, _round_nonneg(idc, 5, mode), idc)
    net = _max0(gross - expenses - deducted)
    tentative = If(independent, _round_nonneg(gross * percent, 100, mode), 0)
    limited = tentative if mutant == "ignore_net_income_limit" else _min2(tentative, net)
    ratable = IntVal(0) if mutant == "excess_over_full_cost" else _round_nonneg(idc, 10, mode)
    return dict(deducted=deducted, net=net, tentative=tentative, limited=limited, available=limited + carry, excess=If(amortize, 0, _max0(idc - ratable)))


def idc_preference_z3(excess, net_income, mode: str):
    """IRC 57(a)(2)(A): excess drilling costs count only above 65% of net oil and gas income."""
    return _max0(excess - _round_nonneg(_max0(net_income) * 65, 100, mode))


def independent_exception_z3(amti, excess, mode: str, mutant: str | None = None):
    """IRC 57(a)(2)(E): the independent-producer exclusion is limited to 40% of AMTI computed with the preference."""
    if mutant == "no_exception":
        return excess
    base = amti if mutant == "cap_on_reduced_income" else amti + excess
    return If(excess == 0, 0, _max0(excess - _round_nonneg(_max0(base) * 40, 100, mode)))


def prove_oil_gas_property_sync() -> None:
    gross, expenses, idc, percent, carry = Ints("og_gross og_expenses og_idc og_percent og_carry")
    amortize, independent = Bool("og_amortize"), Bool("og_independent")
    dom = [bounded(0, 10_000_000, gross, expenses, idc, carry), bounded(0, 25, percent), *[value % 1_000 == 0 for value in (gross, expenses, idc, carry)]]
    for mode in ROUNDING_MODES:
        def property_law(mutant: str | None, m_mode: str = mode):
            r = property_terms_z3(gross, expenses, idc, amortize, independent, percent, carry, m_mode, mutant)
            return And(
                r["limited"] >= 0, r["limited"] <= _max0(gross - expenses - r["deducted"]), Implies(Not(independent), r["limited"] == 0),
                Implies(amortize, And(5 * r["deducted"] <= idc + 250, r["excess"] == 0)), Implies(Not(amortize), And(r["deducted"] == idc, 10 * r["excess"] <= 9 * idc + 500)),
            )

        prove(f"oil-gas property deductions respect net-income and amortization limits {mode}", [*dom, Not(property_law(None))])
        for mutant in PROPERTY_MUTANTS:
            expect_counterexample(f"oil-gas property {mode} {mutant}", [*dom, Not(property_law(mutant))])

        amti, excess, net_income = Int("og_amti"), Int("og_excess"), Int("og_net")
        pref_dom = [bounded(-100_000_000, 100_000_000, amti, net_income), bounded(0, 100_000_000, excess), *[value % 1_000 == 0 for value in (amti, net_income, excess)]]

        def exception_law(mutant: str | None, m_mode: str = mode):
            taxed = independent_exception_z3(amti, excess, m_mode, mutant)
            return And(taxed >= 0, taxed <= excess, 10 * (excess - taxed) <= 4 * _max0(amti + excess), Implies(4 * (amti + excess) >= 10 * excess, taxed == 0))

        prove(f"independent-producer IDC exception is capped at 40% of AMTI {mode}", [*pref_dom, Not(exception_law(None))])
        for mutant in EXCEPTION_MUTANTS:
            expect_counterexample(f"independent-producer IDC exception {mode} {mutant}", [*pref_dom, Not(exception_law(mutant))])
        taxed = idc_preference_z3(excess, net_income, mode)
        prove(f"IDC preference is the excess over 65% of net oil and gas income {mode}", [*pref_dom, Not(100 * taxed == _max0(100 * excess - 65 * _max0(net_income)))] if mode == "cents" else [*pref_dom, Not(And(taxed >= 0, taxed <= excess))])


def _depletion_shares(rows: list[dict], cap: int, mode: str) -> tuple[list[int], list[bool], int, int]:
    """IRC 613A(d)(1): cap percentage depletion at 65% of taxable income, reverting to cost depletion when cost is no smaller."""
    active = [row["available"] > row["cost"] for row in rows]
    while True:
        weights = [row["available"] if on else 0 for row, on in zip(rows, active, strict=True)]
        shares = allocate(min(sum(weights), cap), weights, mode)
        kept = [on and not (row["cost"] > 0 and share <= row["cost"]) for row, on, share in zip(rows, active, shares, strict=True)]
        if kept == active:
            return shares, active, sum(weights), min(sum(weights), cap)
        active = kept


def _idc_warning(result: dict) -> dict:
    shown = [result["totalIdcDeductionCents"], *(cents for cents in (result["totalIdcAmtPreferenceCents"], result.get("passiveAmtAdjustmentCents") or 0) if cents > 0)]
    working = [row for row in result["properties"] if row["isWorkingInterest"]]
    return {
        "code": "OIL_GAS_IDC_WORKING_INTEREST", "cents": shown,
        "nonpassive": any(row["nonpassiveWorkingInterest"] for row in result["properties"]), "limited": any(not row["nonpassiveWorkingInterest"] for row in working),
    }


def _depletion_warning(result: dict) -> dict:
    optional = (result["depletionCarryforwardOutCents"], result["totalExcessDepletionAmtPreferenceCents"])
    return {"code": "OIL_GAS_PERCENTAGE_DEPLETION", "cents": [result["totalAllowedDepletionCents"], *(cents for cents in optional if cents > 0)], "nonpassive": False, "limited": False}


def _entries(case: dict) -> list[tuple[dict, dict]]:
    standalone = [(prop, {"owner": "primary", "source": "standalone"}) for prop in (case["input"] or {}).get("properties", [])]
    attached = [
        (extra["property"], {"owner": extra["owner"], "source": "schedule_c", "businessIndex": extra["businessIndex"]}) if "property" in extra
        else (extra, {"owner": "primary", "source": "schedule_c"}) for extra in case["extras"]
    ]
    return standalone + attached


def oil_gas_breaks_expected(case: dict) -> dict | None:
    mode, entries = case["mode"], _entries(case)
    if not entries:
        return None
    rows = []
    for prop, _ in entries:
        amounts = [line(prop[key], mode) for key in ("grossIncomeCents", "operatingExpensesCents", "intangibleDrillingCostsCents", "priorDepletionCarryforwardCents")]
        gross, expenses, idc, carry = (IntVal(amount) for amount in amounts)
        terms = concrete_values(property_terms_z3(
            gross, expenses, idc, BoolVal(prop["electIdcAmortization60Months"]), BoolVal(prop["isIndependentProducer"]), IntVal(prop["percentageDepletionRatePercent"]), carry, mode,
        ))
        rows.append({**terms, "gross": amounts[0], "expenses": amounts[1], "idc": amounts[2], "cost": line(prop["costDepletionCents"], mode), "basis": line(prop["adjustedBasisBeforeDepletionCents"], mode)})
    override = (case["input"] or {}).get("taxableIncomeBeforeDepletionOverrideCents")
    base = max(0, case["taxableBase"]) if override is None else line(override, mode)
    cap = scalar(_round_nonneg(IntVal(base) * 65, 100, mode))
    shares, active, wanted, allowed = _depletion_shares(rows, cap, mode)
    for (prop, _), row, share in zip(entries, rows, shares, strict=True):
        row["depletion"] = scalar(zmax(IntVal(row["cost"]), IntVal(share)))
        row["excessDepletion"] = 0 if prop["isIndependentProducer"] else max(0, row["depletion"] - row["basis"])
        row["netIncome"] = row["gross"] - row["expenses"] - row["deducted"] - row["depletion"]
    amt_net = sum(row["netIncome"] + row["excess"] + row["excessDepletion"] for row in rows)
    excesses = [row["excess"] for row in rows]
    preferences = allocate(scalar(idc_preference_z3(IntVal(sum(excesses)), IntVal(amt_net), mode)), excesses, mode)
    properties = [
        {
            **({"id": prop["id"]} if prop.get("id") else {}), "propertyName": prop["propertyName"].strip(), **origin, "isWorkingInterest": prop["isWorkingInterest"],
            "nonpassiveWorkingInterest": prop["isWorkingInterest"] and not prop["limitedLiability"], "grossIncomeCents": row["gross"], "operatingExpensesCents": row["expenses"],
            "idcIncurredCents": row["idc"], "idcDeductionCents": row["deducted"], "excessIdcCents": row["excess"], "tentativePercentageDepletionCents": row["tentative"],
            "propertyNetIncomeLimitCents": row["net"], "propertyLimitedPercentageDepletionCents": row["limited"], "allowedPercentageDepletionCents": share,
            "allowedDepletionCents": row["depletion"], "depletionCarryforwardOutCents": row["available"] - share if on else 0, "isIndependentProducer": prop["isIndependentProducer"],
            "idcAmtPreferenceCents": 0 if prop["isIndependentProducer"] else preference, "independentProducerExcessIdcCents": preference if prop["isIndependentProducer"] else 0,
            "excessDepletionAmtPreferenceCents": row["excessDepletion"], "netOilGasIncomeCents": row["netIncome"],
        }
        for (prop, origin), row, share, on, preference in zip(entries, rows, shares, active, preferences, strict=True)
    ]

    def total(key: str) -> int:
        return sum(prop[key] for prop in properties)

    preference, depletion_preference = total("idcAmtPreferenceCents"), total("excessDepletionAmtPreferenceCents")
    result = {
        "properties": properties, "totalGrossIncomeCents": total("grossIncomeCents"), "totalIdcDeductionCents": total("idcDeductionCents"),
        "totalTentativePercentageDepletionCents": total("tentativePercentageDepletionCents"), "taxableIncome65PercentCapCents": cap, "totalAllowedPercentageDepletionCents": allowed,
        "totalAllowedDepletionCents": total("allowedDepletionCents"), "depletionCarryforwardOutCents": wanted - allowed, "nonIndependentIdcAmtPreferenceCents": preference,
        "independentProducerExcessIdcCents": total("independentProducerExcessIdcCents"), "totalIdcAmtPreferenceCents": preference,
        "totalExcessDepletionAmtPreferenceCents": depletion_preference, "totalAmtPreferenceCents": preference + depletion_preference,
        "totalDeductionDeltaCents": total("idcDeductionCents") + total("allowedDepletionCents"),
    }
    warnings = [_idc_warning(result)] if result["totalIdcDeductionCents"] > 0 else []
    warnings += [_depletion_warning(result)] if result["totalAllowedDepletionCents"] + result["depletionCarryforwardOutCents"] > 0 else []
    return {"result": result, "warnings": warnings}


def refreshed_warnings(result: dict, codes: list[str]) -> list[dict]:
    fresh = {"OIL_GAS_IDC_WORKING_INTEREST": _idc_warning, "OIL_GAS_PERCENTAGE_DEPLETION": _depletion_warning}
    return [fresh[code](result) if code in fresh else {"code": code, "cents": [], "nonpassive": False, "limited": False} for code in codes]


def _capped(case: dict) -> dict:
    evaluated = oil_gas_breaks_expected(case["breaks"])
    stale = [{"code": code, "cents": [], "nonpassive": False, "limited": False} for code in case["codes"]]
    if evaluated is None:
        return {"result": None, "warnings": stale}
    result = {**evaluated["result"], **case["overrides"]}
    if case["capped"] <= 0:
        return {"result": result, "warnings": stale}
    total = result["nonIndependentIdcAmtPreferenceCents"] + case["capped"]
    result |= {"totalIdcAmtPreferenceCents": total, "totalAmtPreferenceCents": total + result["totalExcessDepletionAmtPreferenceCents"] + result.get("passiveAmtAdjustmentCents", 0)}
    return {"result": result, "warnings": refreshed_warnings(result, case["codes"])}


def oil_gas_property_sync_expected(case: dict):
    if case["kind"] == "breaks":
        return oil_gas_breaks_expected(case)
    if case["kind"] == "capped":
        return _capped(case)
    if case["kind"] == "warnings":
        result = {**oil_gas_breaks_expected(case["breaks"])["result"], **case["overrides"]}
        return refreshed_warnings(result, case["codes"])
    excess = _max0(IntVal(line(case["excess"] or 0, case["mode"])))
    return scalar(independent_exception_z3(IntVal(case["amti"]), excess, case["mode"]))
