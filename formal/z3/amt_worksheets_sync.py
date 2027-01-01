"""Form 6251 Part III, the IRC 911(f) AMT worksheet, AMT foreign tax credit baskets and Form 8801 exclusion items."""

from __future__ import annotations

from z3 import And, BoolVal, If, Ints, IntVal, Not, Or, Sum

from amt_worksheets_sync_cases import amt_worksheets_sync_cases as cases
from common import (
    _alloc_prop_exact_z3, _line_nonneg, _line_signed, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove,
)
from form_1116 import form_1116_model
from form_6251 import AMT_PARAMS, KIDDIE_AMT_ADDON, _amt_schedule_tax_z3, form_6251_model
from form_8801 import iso_warning
from individual_return_sync_common import CAPITAL_GAIN_EDGES, ORDINARY_EDGES

__all__ = ["cases", "expected", "proof"]
BASKETS = ("passive", "general", "foreignBranch", "section951a")
DEFERRAL_KEYS = (
    "depreciationAdjustmentCents", "passiveActivitiesAdjustmentCents", "lossLimitationsAdjustmentCents",
    "intangibleDrillingCostsCents", "otherAdjustmentsCents",
)


def schedule_d_worksheet(gain, *, excess=0, cap_1250=True):
    """Schedule D Tax Worksheet lines 6 to 13 after the capital gain excess modifications for Form 2555 filers."""
    line9 = _max0(gain["longTerm"] - excess)
    line6 = _max0(gain["dividends"] - _max0(excess - gain["longTerm"]))
    rate28 = _max0(gain["rate28"] - excess)
    loss_over_28 = _max0(excess - gain["rate28"])
    rate25 = _max0(gain["section1250"] - loss_over_28)
    line10 = line6 + line9
    return {"line10": line10, "line13": line10 - _min2(line9, rate28 + rate25), "line14": _min2(rate25, line9) if cap_1250 else rate25}


def part_three(excess, income, gain, edges, mode, *, amt_excess=0, regular_excess=0, cap_1250=True, tax_25=25):
    """Form 6251 lines 12 to 40; lines 20 and 27 keep the regular-tax worksheet and its own excess."""
    amt = schedule_d_worksheet(gain, excess=amt_excess, cap_1250=cap_1250)
    regular = schedule_d_worksheet(gain, excess=regular_excess)
    zero_top, fifteen_top, bracket_24_top, rate28_start = edges
    v = {12: excess, 13: amt["line13"], 14: amt["line14"], 19: zero_top, 25: fifteen_top}
    v[15] = _min2(v[13] + v[14], amt["line10"])
    v[16] = _min2(v[12], v[15])
    v[17] = v[12] - v[16]
    v[18] = _amt_schedule_tax_z3(v[17], rate28_start, mode)
    v[20] = _max0(income - regular["line13"])
    v[21] = _max0(v[19] - v[20])
    v[22] = _min2(v[12], v[13])
    v[23] = _min2(v[21], v[22])
    v[24] = v[22] - v[23]
    v[26] = v[21]
    ordinary, below_24 = _max0(income - regular["line10"]), _min2(v[20], bracket_24_top)
    v[27] = If(ordinary > below_24, ordinary, below_24)
    v[28] = v[26] + v[27]
    v[29] = _max0(v[25] - v[28])
    v[30] = _min2(v[24], v[29])
    v[31] = _round_nonneg(15 * v[30], 100, mode)
    v[32] = v[23] + v[30]
    v[33] = v[22] - v[32]
    v[34] = _round_nonneg(20 * v[33], 100, mode)
    v[35] = v[17] + v[32] + v[33]
    v[36] = v[12] - v[35]
    v[37] = _round_nonneg(tax_25 * v[36], 100, mode)
    v[38] = v[18] + v[31] + v[34] + v[37]
    v[39] = _amt_schedule_tax_z3(v[12], rate28_start, mode)
    v[40] = _min2(v[38], v[39])
    return v


def line_7(excess, income, gain, stack, edges, mode, *, reduce_gain=True):
    """Foreign Earned Income Tax Worksheet for AMT: tax with the exclusion added back, less tax on the exclusion alone."""
    total = gain["dividends"] + gain["longTerm"]
    over = [If(And(stack > 0, BoolVal(reduce_gain)), _max0(total - limit), 0) for limit in (excess, income)]
    taxed = excess > 0
    lines = part_three(
        If(taxed, excess + stack, 0), If(taxed, income + stack, income), gain, edges, mode, amt_excess=over[0], regular_excess=over[1],
    )
    excluded = If(taxed, _amt_schedule_tax_z3(stack, edges[3], mode), 0)
    return {"tax": _max0(lines[40] - excluded), "excluded": excluded, "lines": lines, "usesPartThree": And(taxed, lines[16] > 0)}


def credit_baskets(credits, limit, mode, ratio_vars=None):
    """IRC 59(a): the baskets together cannot exceed the tentative minimum tax before the credit."""
    over = _max0(Sum(credits) - limit)
    cuts, _ = _alloc_prop_exact_z3(over, credits, mode, ratio_vars)
    return [credit - If(over > 0, cut, 0) for credit, cut in zip(credits, cuts, strict=True)], over


def prove_part_three():
    excess, income, dividends, long_term, r28, s1250, stack = Ints("p3_excess p3_income p3_dividends p3_long p3_28 p3_1250 p3_stack")
    gain = {"dividends": dividends, "longTerm": long_term, "rate28": r28, "section1250": s1250}
    domain = [value >= 0 for value in (excess, income, dividends, long_term, r28, s1250, stack)]
    edges = (*CAPITAL_GAIN_EDGES[(2025, "single")], ORDINARY_EDGES[(2025, "single")][3], AMT_PARAMS[(2025, "single")][2])
    v = part_three(excess, income, gain, edges, "cents")
    prove("Form 6251 Part III taxes every dollar of line 12 at exactly one rate", [*domain, Not(And(
        v[17] + v[23] + v[30] + v[33] + v[36] == v[12], *[v[line] >= 0 for line in (17, 23, 30, 33, 36)],
    ))])
    prove("Form 6251 line 40 never exceeds the 26 and 28 percent tax", [*domain, Or(v[40] > v[39], v[40] < 0)])
    prove("zero-rate AMT gain fits under the bracket left by regular ordinary income", [*domain, v[23] > 0, v[23] + v[20] > v[19]])
    raw = part_three(excess, income, gain, edges, "cents", cap_1250=False)
    prove("capping line 14 at the net long-term gain changes no later line", [*domain, Or(*[raw[line] != v[line] for line in range(15, 41)])])
    at_20 = part_three(excess, income, gain, edges, "cents", tax_25=20)
    expect_counterexample("unrecaptured section 1250 gain taxed at 20 percent", [*domain, at_20[40] < v[40]])


def prove_foreign_income_worksheet():
    excess, income, dividends, long_term, r28, s1250, stack = Ints("fw_excess fw_income fw_dividends fw_long fw_28 fw_1250 fw_stack")
    gain = {"dividends": dividends, "longTerm": long_term, "rate28": r28, "section1250": s1250}
    domain = [value >= 0 for value in (excess, income, dividends, long_term, r28, s1250, stack)]
    edges = (*CAPITAL_GAIN_EDGES[(2025, "single")], ORDINARY_EDGES[(2025, "single")][3], AMT_PARAMS[(2025, "single")][2])
    over = _max0(dividends + long_term - excess)
    reduced = schedule_d_worksheet(gain, excess=over)
    prove("the AMT capital gain excess leaves no more gain than the taxable excess", [*domain, reduced["line10"] > excess])
    worksheet = line_7(excess, income, gain, stack, edges, "cents")
    prove("excluded foreign income fills the bottom AMT brackets and never absorbs capital gain", [
        *domain, excess > 0, worksheet["lines"][17] < stack,
    ])
    prove("excluded foreign income never lowers the AMT on an ordinary taxable excess", [
        *domain, dividends + long_term == 0, r28 + s1250 == 0, worksheet["tax"] + 1 < _amt_schedule_tax_z3(excess, edges[3], "cents"),
    ])
    plain = line_7(excess, income, gain, IntVal(0), edges, "cents")
    prove("without excluded foreign income line 7 is the Part III result", [*domain, excess > 0, plain["tax"] != part_three(excess, income, gain, edges, "cents")[40]])
    skipped = line_7(excess, income, gain, stack, edges, "cents", reduce_gain=False)
    expect_counterexample("IRC 911(f)(2)(B) capital gain excess left in Part III", [*domain, excess > 0, stack > 0, skipped["tax"] < worksheet["tax"]])


def prove_credits_and_exclusion_items():
    credits, limit = list(Ints("bk_passive bk_general bk_branch bk_951a")), Ints("bk_limit")[0]
    ratio_vars = [tuple(Ints(f"bk_q{index} bk_r{index}")) for index in range(4)]
    allowed, over = credit_baskets(credits, limit, "cents", ratio_vars)
    domain = [limit >= 0, *[credit >= 0 for credit in credits]]
    prove("AMT foreign tax credit baskets total the smaller of the credits and the tentative minimum tax", [
        *domain, Sum(allowed) != _min2(Sum(credits), limit),
    ])
    expect_counterexample("each AMT basket limited alone, without the overall limit", [
        *domain, *[credit <= limit for credit in credits], over > 0, Sum(credits) > limit,
    ])
    paid, carried, income, amti, tax = 100_000, *Ints("bk_carried bk_income"), IntVal(40_000_000), IntVal(9_000_000)
    basket = [carried >= 0, carried <= 10**9, income >= 0, income <= 40_000_000]
    with_carry = form_1116_model(IntVal(paid), income, amti, tax, "cents", prior_carryforward=carried)["allowedCreditCents"]
    without = form_1116_model(IntVal(paid), income, amti, tax, "cents")["allowedCreditCents"]
    prove("a section 951A basket never claims more than this year's tax", [*basket, Or(without > paid, without > with_carry)])
    expect_counterexample("IRC 904(c) carryover allowed in the section 951A basket", [*basket, with_carry > paid])
    iso, deferral, other, base = Ints("xi_iso xi_deferral xi_other xi_base")
    amounts = [iso >= 0, deferral >= 0, other >= 0, base >= 0]
    every_item = ordinary_minimum_tax(base + other + iso)
    prove("tax on exclusion items alone never exceeds the tentative minimum tax", [
        *amounts, ordinary_minimum_tax(exclusion_base(base, other, deferral)) > every_item,
    ])
    expect_counterexample("deferral items kept among the exclusion items", [
        *amounts, ordinary_minimum_tax(base + other) > ordinary_minimum_tax(exclusion_base(base, other, deferral)),
    ])


def ordinary_minimum_tax(income):
    exemption, phaseout, rate28_start, percent = AMT_PARAMS[(2025, "single")]
    left = _max0(exemption - _round_nonneg(_max0(income - phaseout) * percent, 100, "cents"))
    return _amt_schedule_tax_z3(_max0(income - left), IntVal(rate28_start), "cents")


def proof():
    prove_bond_interest()
    prove_part_three()
    prove_foreign_income_worksheet()
    prove_credits_and_exclusion_items()


def exclusion_base(base, other, deferral):
    """Form 8801 line 1 to 3 income: only exclusion items stay in, because deferral items reverse later."""
    return base + other - deferral


def rounded(given, keys, mode):
    return [_line_signed(IntVal((given or {}).get(key, 0)), mode) for key in keys]


def bond_interest(entered, payer_boxes, excluded, *, capped=True):
    """Form 6251 line 2g: private activity bond interest less the part IRC 57(a)(5)(C) leaves out, never below zero."""
    gross = entered + Sum([IntVal(0), *payer_boxes])
    left_out = _max0(excluded)
    return gross - (_min2(gross, left_out) if capped else left_out)


def prove_bond_interest():
    entered, box9, box13, excluded = Ints("pab_entered pab_box9 pab_box13 pab_excluded")
    domain = [entered >= 0, box9 >= 0, box13 >= 0]
    kept = bond_interest(entered, [box9, box13], excluded)
    gross = entered + box9 + box13
    prove("bond interest preference stays between zero and the interest received", [*domain, Not(And(kept >= 0, kept <= gross))])
    prove("excluded bond interest comes out dollar for dollar", [*domain, excluded >= 0, excluded <= gross, kept != gross - excluded])
    uncapped = bond_interest(entered, [box9, box13], excluded, capped=False)
    expect_counterexample("exclusion larger than the interest received", [*domain, uncapped < 0])


def bond_interest_row(given):
    boxes = [IntVal(entry.get(key, 0)) for rows, key in (
        ("form1099Ints", "box9PrivateActivityBondInterestCents"), ("form1099Divs", "box13SpecifiedPrivateActivityBondInterestCents"),
    ) for entry in given[rows]]
    kept = bond_interest(IntVal(given["privateActivityBondInterestCents"]), boxes, IntVal(given.get("privateActivityBondExcludedCents", 0)))
    return concrete_values({"v": kept})["v"]


def preference_total(case, *, deferral_only=False):
    keys = DEFERRAL_KEYS if deferral_only else (*DEFERRAL_KEYS, "depletionPreferenceCents")
    oil_gas = _line_signed(IntVal(case.get("oilGas", 0)), case["mode"])
    return Sum(rounded(case.get("prefs"), keys, case["mode"])) + oil_gas


def law(case):
    key = (case["year"], case["status"])
    return tuple(IntVal(edge) for edge in (*CAPITAL_GAIN_EDGES[key], ORDINARY_EDGES[key][3], AMT_PARAMS[key][2]))


def entered_gain(given):
    total = max(0, given["netCapitalGainCents"])
    long_term = min(total, max(0, given.get("scheduleDLine10Cents", total)))
    kinds = {key: IntVal(max(0, given.get(field, 0))) for key, field in (("rate28", "rate28GainCents"), ("section1250", "unrecapturedSection1250GainCents"))}
    return {"dividends": IntVal(total - long_term), "longTerm": IntVal(long_term), **kinds}


def shown_gain(given):
    """Schedule D lines 18 and 19 as entered, limited to the net long-term gain and before any excess."""
    gain = entered_gain(given)
    held = _min2(gain["section1250"], gain["longTerm"])
    v = concrete_values({"unrecapturedSection1250GainCents": held, "rate28GainCents": _min2(gain["rate28"], gain["longTerm"] - held)})
    return {key: cents for key, cents in v.items() if cents > 0}


def part_three_shape(lines, given):
    v = concrete_values({str(line): lines[line] for line in range(12, 41)})
    return {
        "resultFields": shown_gain(given), "rates": {f"line{line}": v[str(line)] for line in (13, 17, 30, 33, 36)},
        **{f"line{line}": v[str(line)] for line in (16, 38, 39, 40)}, "lines": [v[str(line)] for line in range(12, 41)],
    }


def part_three_expected(case):
    given = case["input"]
    lines = part_three(IntVal(max(0, given["amtTaxableExcessCents"])), IntVal(given["taxableIncomeCents"]), entered_gain(given), law(case), case["mode"])
    return part_three_shape(lines, given)


def line_7_result(given, case):
    excess, stack = (IntVal(max(0, given.get(key, 0))) for key in ("amtTaxableExcessCents", "form2555StackingCents"))
    return line_7(excess, IntVal(given["taxableIncomeCents"]), entered_gain(given), stack, law(case), case["mode"])


def line_7_expected(case):
    result = line_7_result(case["input"], case)
    v = concrete_values({"line7Cents": result["tax"], "excludedTaxCents": result["excluded"], "usesPartThree": result["usesPartThree"]})
    return {**v, "partThree": part_three_shape(result["lines"], case["input"])}


def basket_credits(given, facts, tax, deduction, mode):
    itemized = given.get("deductionUsed") == "itemized"
    interest = given.get("form1116Itemized") or {}
    mortgage = IntVal(interest.get("mortgageInterestCents", 0) if itemized else 0)
    investment = IntVal(interest.get("investmentInterestCents", 0) if itemized else 0)
    credits = []
    for name in BASKETS:
        row = given["amtForm1116Baskets"].get(name)
        if row is None:
            credits.append(IntVal(0))
            continue
        gross = _max0(IntVal(row["worldwideGrossIncomeCents"]) + facts["isoBargainElementCents"] + facts["privateActivityBondInterestCents"])
        total_foreign = IntVal(row["totalGrossForeignIncomeCents"]) if "totalGrossForeignIncomeCents" in row else None
        credit = form_1116_model(
            IntVal(row["foreignTaxPaidCents"]), IntVal(row["foreignIncomeCents"]), facts["amtiCents"], tax, mode,
            prior_carryforward=IntVal(0 if name == "section951a" else row.get("priorCarryforwardCents", 0)), worldwide_gross=gross,
            deduction=deduction, related_expenses=IntVal(row["relatedExpensesCents"]), gross_foreign=IntVal(row["grossForeignIncomeCents"]),
            home_mortgage_interest=mortgage, investment_interest=investment, total_gross_foreign=total_foreign,
            foreign_assets=IntVal(row.get("foreignAssetsCents", 0)), worldwide_assets=IntVal(row.get("worldwideTotalAssetsCents", 0)),
        )
        credits.append(IntVal(concrete_values({"v": credit["allowedCreditCents"]})["v"]))
    return credits


def tentative(given, case, *, other=None):
    """Form 6251 lines 1 to 11, or None when no preference exists and income is under the exemption."""
    mode, itemized = case["mode"], given["deductionUsed"] == "itemized"
    exemption, phaseout, rate28_start, percent = AMT_PARAMS[(case["year"], case["status"])]
    other = _line_signed(IntVal(given.get("otherAmtPreferencesCents", 0)), mode) if other is None else other
    refund = _line_nonneg(IntVal(given.get("taxRefundCents", 0)), mode)
    taxes = given["saltCappedCents"] + given.get("otherTaxesCents", 0) - given.get("section68ReductionCents", 0)
    add_back = IntVal(taxes if itemized else given["deductionCents"])
    kiddie = _line_nonneg(IntVal(max(0, given.get("childEarnedIncomeCents", 0))), mode) + KIDDIE_AMT_ADDON[case["year"]] if given.get("kiddieTaxApplies") else None
    facts = form_6251_model(
        IntVal(given["isoBargainElementCents"]), IntVal(given["priorYearAmtCreditCents"]), IntVal(given["taxableIncomeBeforeFloorCents"]) + other - refund,
        IntVal(0), IntVal(0), add_back, IntVal(exemption), IntVal(phaseout), IntVal(rate28_start), percent, law(case)[:2], IntVal(0), IntVal(0), IntVal(0), mode,
        senior=IntVal(given.get("seniorDeductionCents", 0)), pab=IntVal(given.get("privateActivityBondInterestCents", 0)),
        married_separate=case["status"] == "mfs", kiddie_cap=kiddie,
    )
    preferences = (facts["isoBargainElementCents"], facts["privateActivityBondInterestCents"], other, facts["priorYearAmtCreditAvailableCents"])
    gate = IntVal(exemption) if kiddie is None else _min2(IntVal(exemption), kiddie)
    if concrete_values({"v": And(facts["rawAmti"] <= gate, *[value == 0 for value in preferences])})["v"]:
        return None
    facts = {key: IntVal(cents) for key, cents in concrete_values({key: facts[key] for key in (
        "amtiCents", "amtTaxableExcessCents", "isoBargainElementCents", "privateActivityBondInterestCents", "deductionAddBackCents",
        "seniorDeductionAddBackCents", "mfsHighIncomeAdjustmentCents", "baseExemptionCents", "exemptionReductionCents", "exemptionCents",
        "priorYearAmtCreditAvailableCents",
    )}).items()}
    stack = _line_nonneg(IntVal(given.get("form2555StackingCents", 0)), mode)
    seventh = line_7(facts["amtTaxableExcessCents"], IntVal(given["taxableIncomeCents"]), entered_gain(given), stack, law(case), mode)
    tax = IntVal(concrete_values({"v": seventh["tax"]})["v"])
    named = given.get("amtForm1116Baskets") or {}
    out = {**facts, "otherAmtPreferencesCents": other, "taxRefundCents": refund, "tentativeMinimumTaxBeforeFtcCents": tax}
    if any(named.get(name) for name in BASKETS):
        left = _max0(IntVal(given["deductionCents"]) - add_back - given.get("amtLine3aExcludedDeductionsCents", 0)) if itemized else IntVal(0)
        allowed, over = credit_baskets(basket_credits(given, facts, tax, left, mode), tax, mode)
        credit = Sum(allowed)
        out["baskets"] = {**{f"{name}AllowedCreditCents": cents for name, cents in zip(BASKETS, allowed, strict=True)},
                          "tentativeMinimumTaxCapCents": tax, "tentativeMinimumTaxCapAppliedCents": over}
    else:
        credit = _min2(tax, _max0(IntVal(given["appliedForeignTaxCreditCents"])))
    minimum = _max0(tax - credit)
    return {**out, "amtForeignTaxCreditCents": credit, "tentativeMinimumTaxCents": minimum, "stack": stack,
            "amtCents": _max0(minimum - given["taxAfterForeignCreditCents"])}


def tentative_expected(case):
    result = tentative(case["input"], case)
    if result is None:
        return None
    baskets, stack = result.pop("baskets", None), result.pop("stack")
    v = concrete_values({**result, "stack": stack})
    optional = {"form2555StackingCents": v.pop("stack"), "otherAmtPreferencesCents": v.pop("otherAmtPreferencesCents"), "taxRefundCents": v.pop("taxRefundCents")}
    return {
        **v, **{key: cents for key, cents in optional.items() if cents != 0}, **shown_gain(case["input"]),
        "netCapitalGainCents": case["input"]["netCapitalGainCents"], "priorYearAmtCreditUsedCents": 0,
        "amtCreditCarryforwardOutCents": v["priorYearAmtCreditAvailableCents"],
        **({"amtForm1116Baskets": concrete_values(baskets)} if baskets else {}),
    }


def exclusion_expected(case):
    entered = (case.get("prefs") or {}).get("taxRefundAdjustmentCents", 0)
    given = {**case["input"], "taxRefundCents": max(entered, case["input"].get("taxRefundCents", 0))}
    full = tentative(given, case)
    if full is None:
        return {"tentative": None, "exclusion": 0}
    left = exclusion_base(IntVal(0), IntVal(given.get("otherAmtPreferencesCents", 0)), preference_total(case, deferral_only=True))
    only = tentative({**given, "isoBargainElementCents": 0, "priorYearAmtCreditCents": 0}, case, other=_line_signed(left, case["mode"]))
    return concrete_values({"tentative": full["tentativeMinimumTaxCents"], "exclusion": only["tentativeMinimumTaxCents"] if only else 0})


def attached_expected(case):
    form = case.get("form")
    if form is None:
        return False
    above = [IntVal(form["tentativeMinimumTaxBeforeFtcCents"]) > case["regularTax"]] if "regularTax" in case else []
    entries = ("amtCents", "isoBargainElementCents", "privateActivityBondInterestCents", "qsbsAmtPreferenceCents", "otherAmtPreferencesCents", "priorYearAmtCreditAvailableCents")
    return concrete_values({"v": Or(BoolVal(False), *above, *[IntVal(form.get(key, 0)) != 0 for key in entries])})["v"]


KINDS = {
    "bondInterest": lambda case: bond_interest_row(case["input"]),
    "preferences": lambda case: concrete_values({"v": preference_total(case)})["v"],
    "partThree": part_three_expected, "line7": line_7_expected, "tentative": tentative_expected, "exclusionItems": exclusion_expected,
    "attached": attached_expected, "isoDisposition": lambda case: int(iso_warning({"facts": case["input"].get("equityCompFacts", []), "lots": case["input"].get("capitalLots", [])})),
}


def expected(case):
    return KINDS[case["kind"]](case)
