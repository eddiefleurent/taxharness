"""Schedule 2 surtaxes: IRC 1411 on net investment income and IRC 3101(b)(2) with 1401(b)(2) on all Medicare pay."""

from __future__ import annotations

from z3 import And, If, Implies, IntVal, Ints, Not, Sum

from common import OASDI_BASES, ROUNDING_MODES, _alloc_prop_exact_z3, _line_signed, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove
from form_1116 import form_1116_model
from form_8960 import FORM_8960_THRESHOLDS
from surtax_lines_sync_cases import surtax_lines_sync_cases as cases

__all__ = ["cases", "expected", "proof"]
SECTION_67G_YEAR = 2026
UNCOLLECTED_CODES = {"A", "B", "M", "N"}


def total(values):
    return Sum([IntVal(0), *values])


def threshold(case):
    """The $250,000, $200,000 and $125,000 amounts are the same in IRC 1411(b) and 3101(b)(2)."""
    return FORM_8960_THRESHOLDS[case["status"]]


def excluded_gain(gain, active_gain, section_1231, prior_losses):
    """Regs. 1.1411-4(d)(4): active business property gain leaves the base only as far as Schedule D really holds it."""
    on_schedule_d = _max0(_max0(section_1231) - _max0(prior_losses))
    return _max0(_min2(_max0(gain), _min2(active_gain, on_schedule_d)))


def allowed_deductions(interest, state_tax, itemized, mode, limited):
    """Investment interest and state tax cannot exceed the itemized deductions left after IRC 68."""
    interest, state_tax = _max0(interest), _max0(state_tax)
    if not limited:
        return interest, state_tax
    allowed = _min2(interest + state_tax, _max0(itemized))
    shares, _ = _alloc_prop_exact_z3(allowed, [interest, state_tax], mode)
    return tuple(If(allowed >= interest + state_tax, whole, share) for whole, share in zip((interest, state_tax), shares, strict=True))


def investment_surtax(income, deductions, magi, limit, mode, *, ignore_magi=False):
    net = _max0(income - deductions)
    over = _max0(magi - limit)
    base = net if ignore_magi else _min2(net, over)
    return {"net": net, "over": over, "base": base, "tax": _round_nonneg(base * 38, 1_000, mode)}


def medicare_surtax(wages, unreported, self_employment, railroad, limit, mode, *, fresh_threshold=False):
    """Form 8959: wages use the threshold first, self-employment income gets the rest, railroad pay has its own."""
    pay = wages + unreported
    left = limit if fresh_threshold else _max0(limit - pay)
    rate = [_round_nonneg(_max0(amount) * 9, 1_000, mode) for amount in (pay - limit, self_employment - left, railroad - limit)]
    return dict(zip(("wages", "selfEmployment", "railroad"), rate, strict=True))


def prove_investment_surtax():
    income, deductions, magi, more = Ints("st_income st_deductions st_magi st_more")
    gain, active, business, prior = Ints("st_gain st_active st_business st_prior")
    limit = FORM_8960_THRESHOLDS["mfj"]
    domain = [deductions >= 0, more >= 0]
    for mode in ROUNDING_MODES:
        tax, higher = (investment_surtax(income, deductions, agi, limit, mode) for agi in (magi, magi + more))
        prove(f"section 1411 taxes the lesser of net investment income and excess MAGI {mode}", [*domain, Not(And(
            tax["base"] >= 0, tax["base"] <= tax["net"], tax["base"] <= tax["over"], higher["tax"] >= tax["tax"],
            Implies(magi <= limit, tax["tax"] == 0), Implies(income <= deductions, tax["tax"] == 0),
        ))])
        unlimited = investment_surtax(income, deductions, magi, limit, mode, ignore_magi=True)
        expect_counterexample(f"section 1411 tax below the MAGI threshold {mode}", [*domain, magi < limit, unlimited["tax"] > 0])
    left_out = excluded_gain(gain, active, business, prior)
    prove("active business gain never turns a taxable capital gain into a loss", [active >= 0, Not(And(
        left_out >= 0, left_out <= active, Implies(gain >= 0, gain - left_out >= 0), Implies(gain <= 0, left_out == 0),
        Implies(prior >= business, left_out == 0),
    ))])


def prove_medicare_surtax():
    wages, unreported, earnings, railroad = Ints("st_wages st_unreported st_earnings st_railroad")
    limit = FORM_8960_THRESHOLDS["single"]
    domain = [value >= 0 for value in (wages, unreported, earnings, railroad)]
    for mode in ROUNDING_MODES:
        tax = medicare_surtax(wages, unreported, earnings, railroad, limit, mode)
        moved = medicare_surtax(wages + unreported, IntVal(0), earnings, railroad, limit, mode)
        excess = _max0(wages + unreported + earnings - limit)
        slack = 1_000 * (1 if mode == "cents" else 100)
        prove(f"one threshold covers wages, unreported pay and self-employment income {mode}", [*domain, Not(And(
            *[tax[key] == moved[key] for key in tax],
            1_000 * (tax["wages"] + tax["selfEmployment"]) - 9 * excess <= slack, 9 * excess - 1_000 * (tax["wages"] + tax["selfEmployment"]) <= slack,
        ))])
        twice = medicare_surtax(wages, unreported, earnings, railroad, limit, mode, fresh_threshold=True)
        expect_counterexample(f"self-employment income given a second full threshold {mode}", [*domain, twice["selfEmployment"] < tax["selfEmployment"]])


def proof():
    prove_investment_surtax()
    prove_medicare_surtax()


def rounded(cents, mode):
    return _line_signed(IntVal(cents or 0), mode)


def business_rents(case):
    """Net rent of nonpassive activities that are a trade or business, taken from the property each activity came from."""
    given, found = case["input"], []
    for index, activity in enumerate(case["values"].get("form8582", {}).get("activities", [])):
        kind, position = activity["sourceKind"], activity.get("sourceIndex")
        rows = {"schedule_e_property": given.get("scheduleEProperties", []), "k1": [], "oil_gas_working_interest": []}.get(kind, given.get("passiveActivities", []))
        position = index if position is None and kind == "passive_activity" else position
        source = rows[position] if position is not None and position < len(rows) else {}
        net = activity["netScheduleECents"]
        business = source.get("section162RentalBusiness") or source.get("niitRealEstateSafeHarbor") or (source.get("selfRentalRecharacterization") and net > 0)
        if activity["treatedAsNonPassive"] and business:
            found.append(IntVal(net))
    return total(found)


def annuity_income(given, joint, mode):
    """Form 8960 Line 3: taxable non-qualified annuity distributions (Form 1099-R Box 7 code D, non-IRA)."""
    rows = []
    for form in given.get("form1099Rs", []):
        if not joint and form.get("owner") == "spouse":
            continue
        if form.get("iraSepSimple"):
            continue
        code = (form.get("box7DistributionCode") or "").strip().upper().replace(" ", "")
        if "D" not in code:
            continue
        net_gross = max(0, form.get("box1GrossDistributionCents", 0) - form.get("rolloverCents", 0))
        box2a = form.get("box2aTaxableAmountCents")
        taxable = min(box2a, net_gross) if box2a is not None else net_gross
        rows.append(IntVal(taxable))
    return _line_signed(total(rows), mode)


def investment_lines(case):
    given, values, mode = case["input"], case["values"], case["mode"]
    active = [k1 for k1 in given.get("k1s", []) if not k1["tradingFinancialInstrumentsOrCommodities"]]
    earned = total([rounded(k1["nonpassiveIncomeCents"], mode) - rounded(k1["nonpassiveLossCents"], mode) - rounded(k1["section179Cents"], mode) for k1 in active])
    rents, gain = business_rents(case), IntVal(values["allowableCapitalGainLossCents"])
    joint = case["status"] == "mfj" and not case["survivingSpouse"]
    annuities = annuity_income(given, joint, mode)
    trading = values.get("traderMtmNetOrdinaryGainLossCents", values.get("traderMtm", {}).get("netOrdinaryGainLossCents", 0))
    has_4797 = "form4797OrdinaryLossCents" in values
    non_mtm_4797 = IntVal(values["form4797OrdinaryLossCents"] - trading) if has_4797 else IntVal(0)
    property_gain = gain + non_mtm_4797
    active_gain_raw = total([rounded(k1.get("nonpassiveSection1231GainCents"), mode) for k1 in active])
    active_loss_raw = total([rounded(k1.get("nonpassiveSection1231LossCents"), mode) for k1 in active])
    active_net = active_gain_raw - active_loss_raw
    active_gain = _max0(active_net)
    sec1231 = rounded(given["form4797Section1231GainCents"], mode)
    prior_1231 = rounded(given["priorNonrecapturedSection1231LossCents"], mode)
    sec1231_gain = _max0(sec1231)
    recaptured = _min2(sec1231_gain, _max0(prior_1231))
    on_schedule_d = sec1231_gain - recaptured
    sec1231_ordinary = _min2(IntVal(0), sec1231) + recaptured
    excluded_sch_d_raw = _min2(active_gain, on_schedule_d)
    left_out_sch_d = _max0(_min2(_max0(gain), excluded_sch_d_raw))
    remaining_active = _max0(active_gain - excluded_sch_d_raw)
    excluded_recapture = _min2(remaining_active, recaptured) if has_4797 else IntVal(0)
    excluded_ord_loss = _min2(_max0(-active_net), _max0(-sec1231_ordinary)) if has_4797 else IntVal(0)
    k1_4797_adj = excluded_ord_loss - excluded_recapture
    direct_4797 = non_mtm_4797 + k1_4797_adj
    prop_adj = -left_out_sch_d + k1_4797_adj
    included_prop = property_gain + prop_adj
    substitutes = [misc["box8SubstitutePaymentsCents"] for misc in given.get("form1099Miscs", []) if not misc.get("subjectToSeTax") and (joint or misc.get("owner") != "spouse")]
    other = _line_signed(total([IntVal(cents) for cents in substitutes]) + trading, mode)
    schedule_e = IntVal(values["scheduleEOrdinaryIncomeCents"]) - rents - earned
    income = total([IntVal(values["taxableInterestCents"]), IntVal(values["ordinaryDividendsCents"]), annuities, included_prop, schedule_e, other])
    itemized = values.get("itemizedAfterSection68Cents")
    interest, state_tax = allowed_deductions(
        IntVal(values.get("investmentInterestCents", 0)), IntVal(values.get("niitAllocableStateTaxCents", 0)), IntVal(itemized or 0), mode,
        case["year"] >= SECTION_67G_YEAR and itemized is not None,
    )
    abroad = given.get("form2555", {})
    excluded = rounded(abroad.get("foreignEarnedIncomeExclusionCents"), mode) + rounded(abroad.get("foreignHousingExclusionCents"), mode)
    magi = values["agiCents"] + _max0(excluded - rounded(abroad.get("disallowedDeductionsCents"), mode))
    tax = investment_surtax(income, interest + state_tax + rounded(given["niitAdditionalModificationsCents"], mode), magi, threshold(case), mode)
    return {
        "annuityIncomeCents": annuities,
        "rentalAdjustmentCents": -rents, "nonPassiveK1AdjustmentCents": -earned, "scheduleEAdjustmentCents": -rents - earned, "includedScheduleECents": schedule_e,
        "propertyGainCents": property_gain, "propertyGainAdjustmentCents": prop_adj, "includedPropertyGainCents": included_prop,
        "directForm4797OrdinaryCents": direct_4797,
        "otherInvestmentIncomeCents": other, "investmentIncomeCents": income,
        "investmentInterestCents": interest, "niitAllocableStateTaxCents": state_tax, "netInvestmentIncomeCents": tax["net"], "magiCents": magi,
        "thresholdCents": IntVal(threshold(case)), "excessMagiCents": tax["over"], "baseCents": tax["base"], "niitCents": tax["tax"],
    }


def unreported_pay(form, w2s, year, mode, *, earlier=0):
    """Forms 4137 and 8919: Medicare tax on all of it, social security tax up to the wage base left over."""
    pay = rounded(form, mode)
    room = _max0(OASDI_BASES[year] - total([rounded(w2.get("box3SsWagesCents"), mode) for w2 in w2s]) - earlier)
    social = _min2(pay, room)
    return pay, social, _round_nonneg(social * 62, 1_000, mode) + _round_nonneg(pay * 145, 10_000, mode)


def schedule_two_expected(case):
    given, values, mode, year = case["input"], case["values"], case["mode"], case["year"]
    joint = case["status"] == "mfj"
    surtax = investment_lines(case)
    w2s = given.get("w2s", [])
    own = [w2 for w2 in w2s if joint or w2["owner"] != "spouse"]
    paid = {key: _line_signed(total([IntVal(w2.get(key, 0)) for w2 in w2s]), mode) for key in ("box5MedicareWagesCents", "rrtaCompensationCents", "box6MedicareWithheldCents")}
    wages, railroad, withheld = paid.values()
    tips, tips_social, tips_tax = unreported_pay(given.get("form4137", {}).get("cashTipsReceivedCents"), w2s, year, mode)
    salary, _, salary_tax = unreported_pay(given.get("form8919", {}).get("totalWagesCents"), w2s, year, mode, earlier=tips_social)
    medicare = medicare_surtax(wages, tips + salary, IntVal(values["seNetEarningsCents"]), railroad, threshold(case), mode)
    uncollected = _line_signed(total([IntVal(box["amountCents"]) for w2 in own for box in w2.get("box12", []) if box["code"] in UNCOLLECTED_CODES]), mode)
    household = rounded(given.get("scheduleH", {}).get("federalIncomeTaxWithheldCents"), mode)
    education = total([_round_nonneg(rounded(form["box2EarningsCents"], mode), 10, mode) for form in given.get("form1099Qs", [])])
    income_tax, foreign = values["incomeTaxCents"], IntVal(values["foreignTaxCreditCents"])
    credit = _min2(foreign, IntVal(income_tax))
    general = "foreignGeneralIncomeCents" in given
    interest = values.get("form1116Itemized", {})
    allocation = form_1116_model(
        IntVal(0), IntVal(given.get("foreignGeneralIncomeCents", 0)), IntVal(0), IntVal(income_tax), mode,
        worldwide_gross=IntVal(values.get("grossCents", 0)), home_mortgage_interest=IntVal(interest.get("mortgageInterestCents", 0)),
        investment_interest=IntVal(interest.get("investmentInterestCents", 0)), foreign_assets=IntVal(given.get("foreignGeneralAssetsCents", 0)),
        worldwide_assets=IntVal(given.get("worldwideTotalAssetsCents", 0)),
    ) if interest else None
    attached = {"form1116General": general, "form1116Baskets": general, "scheduleH": "scheduleH" in given, "form1099Q": "form1099Qs" in given, "form4137": "form4137" in given, "form8919": "form8919" in given}
    return {
        "attached": sorted(form for form, present in attached.items() if present),
        **concrete_values({
            "otherTaxesCents": household + education + tips_tax + salary_tax + uncollected,
            "uncollectedFicaTaxCents": uncollected,
            "niitMagiCents": surtax["magiCents"], "netInvestmentIncomeCents": surtax["netInvestmentIncomeCents"], "niitCents": surtax["niitCents"],
            "additionalMedicareTaxCents": total(medicare.values()), "additionalMedicareSeTaxCents": medicare["selfEmployment"],
            "additionalMedicareWageAndRrtaTaxCents": medicare["wages"] + medicare["railroad"], "additionalMedicareWageTaxCents": medicare["wages"],
            "additionalMedicareWithheldCents": If(withheld > 0, _max0(withheld - _round_nonneg(wages * 145, 10_000, mode)), IntVal(0)),
            "foreignTaxCreditCents": credit, "regularTaxAfterForeignCreditCents": income_tax - credit,
            "amtRegularTaxAfterForeignCreditCents": values.get("preScheduleJIncomeTaxCents", income_tax) - credit,
            "form1116MortgageCents": allocation["line4aInterestCents"] if allocation else IntVal(0),
            "form1116InvestmentCents": allocation["line4bInterestCents"] if allocation else IntVal(0),
            "form1116Line18Cents": _max0(IntVal(values["taxableIncomeBeforeFloorCents"] + values.get("seniorDeductionCents", 0))) if general else IntVal(0),
            "form1116GeneralGrossCents": rounded(given["foreignGeneralIncomeCents"], mode) + surtax["magiCents"] - values["agiCents"] if general else IntVal(0),
            "niitWarningCount": If(And(surtax["excessMagiCents"] > 0, surtax["directForm4797OrdinaryCents"] != 0), IntVal(1), IntVal(0)),
        }),
    }


def expected(case):
    return concrete_values(investment_lines(case)) if case["kind"] == "investment" else schedule_two_expected(case)
