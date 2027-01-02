"""Z3 proofs and concrete evaluator for Form 5329 Part IX (IRC 4974 RMD) and orchestrator."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_cents
from form_5329_part1 import FORM_5329_PARAMS, evaluate_owner_part1_concrete


def form_5329_part9_model(
    rmd_in,
    actual_in,
    waiver_in,
    timely_corrected: bool,
    year: int,
    mode: str,
    *,
    allow_pre2023_reduced: bool = False,
):
    yp = FORM_5329_PARAMS[year]
    rmd = _line_nonneg(rmd_in, mode)
    actual = _line_nonneg(actual_in, mode)
    raw_shortfall = _max0(rmd - actual)
    waiver = _min2(raw_shortfall, _line_nonneg(waiver_in, mode))
    taxable = raw_shortfall - waiver
    use_reduced = timely_corrected and (bool(yp["rmdRedAvail"]) or allow_pre2023_reduced)
    rate_num = int(yp["rmdRedNum"]) if use_reduced else int(yp["rmdStdNum"])
    rate_den = int(yp["rmdRedDen"]) if use_reduced else int(yp["rmdStdDen"])
    if allow_pre2023_reduced and timely_corrected and not bool(yp["rmdRedAvail"]):
        rate_num, rate_den = 1, 10
    tax = _round_nonneg(taxable * rate_num, rate_den, mode)
    has_act = raw_shortfall > 0
    return {
        "requiredMinimumDistributionCents": rmd,
        "actualDistributionCents": actual,
        "rawShortfallCents": raw_shortfall,
        "reasonableCauseWaiverCents": waiver,
        "taxableShortfallCents": taxable,
        "line52aCents": If(has_act, rmd if use_reduced else IntVal(0), IntVal(0)),
        "line52bCents": If(has_act, IntVal(0) if use_reduced else rmd, IntVal(0)),
        "line53aCents": If(has_act, actual if use_reduced else IntVal(0), IntVal(0)),
        "line53bCents": If(has_act, IntVal(0) if use_reduced else actual, IntVal(0)),
        "line54aCents": If(has_act, tax if use_reduced else IntVal(0), IntVal(0)),
        "line54bCents": If(has_act, IntVal(0) if use_reduced else tax, IntVal(0)),
        "line55AdditionalTaxCents": tax,
        "appliedRatePercent": 10 if use_reduced else (50 if int(yp["rmdStdDen"]) == 2 else 25),
    }


def _eval_part9_concrete(rmd_input: dict | None, year: int, mode: str, age: int | None) -> tuple[dict, list[str]]:
    if not rmd_input:
        return {
            "rawShortfallCents": 0, "reasonableCauseWaiverCents": 0, "taxableShortfallCents": 0,
            "appliedRatePercent": 25, "line52aCents": 0, "line52bCents": 0, "line53aCents": 0,
            "line53bCents": 0, "line54aCents": 0, "line54bCents": 0, "line55AdditionalTaxCents": 0,
            "hasActivity": False,
        }, []
    yp = FORM_5329_PARAMS[year]
    timely = bool(rmd_input.get("timelyCorrectedWithinTwoYears", False))
    m = form_5329_part9_model(
        IntVal(rmd_input["requiredMinimumDistributionCents"]),
        IntVal(rmd_input["actualDistributionCents"]),
        IntVal(rmd_input["reasonableCauseWaiverCents"]),
        timely,
        year,
        mode,
    )
    vals = concrete_cents({k: v for k, v in m.items() if k != "appliedRatePercent"})
    warns: list[str] = []
    if age is not None and age < int(yp["rmdAge"]) and vals["rawShortfallCents"] > 0:
        warns.append("FORM_5329_RMD_AGE_REVIEW")
    if timely and not bool(yp["rmdRedAvail"]) and vals["rawShortfallCents"] > 0:
        warns.append("FORM_5329_RMD_REDUCED_RATE_PRE_2023")
    if vals["reasonableCauseWaiverCents"] > 0:
        warns.append("FORM_5329_RMD_REASONABLE_CAUSE_WAIVER")
    has_act = vals["rawShortfallCents"] > 0 or vals["line55AdditionalTaxCents"] > 0
    return {
        "rawShortfallCents": vals["rawShortfallCents"],
        "reasonableCauseWaiverCents": vals["reasonableCauseWaiverCents"],
        "taxableShortfallCents": vals["taxableShortfallCents"],
        "appliedRatePercent": m["appliedRatePercent"],
        "line52aCents": vals["line52aCents"],
        "line52bCents": vals["line52bCents"],
        "line53aCents": vals["line53aCents"],
        "line53bCents": vals["line53bCents"],
        "line54aCents": vals["line54aCents"],
        "line54bCents": vals["line54bCents"],
        "line55AdditionalTaxCents": vals["line55AdditionalTaxCents"],
        "hasActivity": has_act,
    }, warns


def form_5329_expected(case: dict) -> dict:
    year = case["year"]
    mode = case["mode"]
    joint = bool(case["includesSpouseWages"])
    p1 = evaluate_owner_part1_concrete(case["primaryForms"], year, mode, case.get("primaryAge"))
    p9, p9_w = _eval_part9_concrete(case.get("primaryRmd"), year, mode, case.get("primaryAge"))
    warnings = [*p1["warningCodes"], *p9_w]
    warning_labels = [*["1099-R"] * len(p1["warningCodes"]), *["Form 5329 Part IX"] * len(p9_w)]
    s1_tax = 0
    s9_tax = 0
    s_def = 0
    s_def_ira = 0
    s_dist = 0
    spouse_has_act = False
    has_spouse = False
    if joint:
        s1 = evaluate_owner_part1_concrete(case.get("spouseForms", []), year, mode, case.get("spouseAge"))
        s_dist = s1["disasterDistributionCents"]
        s9, s9_w = _eval_part9_concrete(case.get("spouseRmd"), year, mode, case.get("spouseAge"))
        warnings.extend(s1["warningCodes"])
        warnings.extend(s9_w)
        warning_labels.extend(["Spouse 1099-R"] * len(s1["warningCodes"]))
        warning_labels.extend(["Spouse Form 5329 Part IX"] * len(s9_w))
        spouse_has_act = s1["hasActivity"] or s9["hasActivity"]
        if spouse_has_act or s_dist > 0:
            has_spouse = True
            s1_tax = s1["line4AdditionalTaxCents"]
            s9_tax = s9["line55AdditionalTaxCents"]
            s_def = s1["disasterDeferredIncomeCents"]
            s_def_ira = s1["disasterDeferredIraIncomeCents"]
    elif case.get("spouseRmd") and case["spouseRmd"]["requiredMinimumDistributionCents"] > 0:
        warnings.append("SPOUSE_FORM_5329_ON_NON_JOINT_RETURN")
        warning_labels.append("Spouse Form 5329")
    total_p1 = p1["line4AdditionalTaxCents"] + s1_tax
    total_p9 = p9["line55AdditionalTaxCents"] + s9_tax
    return {
        "primaryPartNine": p9,
        "directPrimaryPartNineTaxCents": p9["line55AdditionalTaxCents"],
        "directPrimaryPartNineWarnings": p9_w,
        "primaryHasActivity": p1["hasActivity"] or p9["hasActivity"],
        "spouseHasActivity": spouse_has_act,
        "hasSpouse": has_spouse,
        "totalPartOneTaxCents": total_p1,
        "totalPartNineTaxCents": total_p9,
        "totalAdditionalTaxCents": total_p1 + total_p9,
        "totalDisasterDeferredIncomeCents": p1["disasterDeferredIncomeCents"] + s_def,
        "totalDisasterDistributionCents": p1["disasterDistributionCents"] + s_dist,
        "primaryDisasterDeferredIraCents": p1["disasterDeferredIraIncomeCents"],
        "spouseDisasterDeferredIraCents": s_def_ira,
        "warningCodes": warnings,
        "warningLabels": warning_labels,
    }


def prove_form_5329(prove, expect_counterexample) -> None:
    rmd, actual, waiver = Ints("p9Rmd p9Actual p9Waiver")
    dom = [rmd >= 0, actual >= 0, waiver >= 0]
    for mode in ROUNDING_MODES:
        for year in (2022, 2025):
            for timely in (False, True):
                m = form_5329_part9_model(rmd, actual, waiver, timely, year, mode)
                prove(
                    f"form-5329-part9 {year} timely={timely} {mode} IRC 4974 shortfall, waiver, and excise bounds",
                    [
                        *dom,
                        Not(And(
                            m["rawShortfallCents"] >= 0,
                            m["reasonableCauseWaiverCents"] >= 0,
                            m["taxableShortfallCents"] >= 0,
                            m["reasonableCauseWaiverCents"] + m["taxableShortfallCents"] == m["rawShortfallCents"],
                            m["line54aCents"] + m["line54bCents"] == m["line55AdditionalTaxCents"],
                            Implies(m["rawShortfallCents"] == 0, m["line55AdditionalTaxCents"] == 0),
                            Implies(m["taxableShortfallCents"] == 0, m["line55AdditionalTaxCents"] == 0),
                        )),
                    ],
                )
        # Mutant: applying 10% reduced rate to pre-2023 RMD shortfall violates SECURE 2.0 effective date
        good22 = form_5329_part9_model(rmd, actual, waiver, True, 2022, mode, allow_pre2023_reduced=False)
        bad22 = form_5329_part9_model(rmd, actual, waiver, True, 2022, mode, allow_pre2023_reduced=True)
        expect_counterexample(
            f"form-5329-part9 mutant pre-2023 reduced 10% rate {mode}",
            [*dom, good22["taxableShortfallCents"] > 0, Not(good22["line55AdditionalTaxCents"] == bad22["line55AdditionalTaxCents"])],
        )
