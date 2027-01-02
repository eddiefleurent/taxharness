"""How capital gain, investment interest, itemizing, and business income fit together between AGI and taxable income."""

from __future__ import annotations

from z3 import And, BoolVal, Bools, If, Implies, Ints, IntVal, Not

from capital_assets_sync_common import bounded
from common import ROUNDING_MODES, _max0, _min2, concrete_values, expect_counterexample, prove
from federal_worksheet_models import investment
from form_8995a import qbi_expected
from form_8995a_multi import qbi_multi_trade_expected
from individual_return_sync_common import line
from itemize_or_standard_sync import itemize_or_standard_sync_expected
from k1_qbi import k1_qbi_expected

__all__ = ["cases", "expected", "proof"]
QBI_THRESHOLDS = {
    (2024, "single"): (19_195_000, 5_000_000), (2024, "mfj"): (38_390_000, 10_000_000), (2025, "single"): (19_730_000, 5_000_000), (2025, "mfj"): (39_460_000, 10_000_000),
    (2025, "mfs"): (19_730_000, 5_000_000), (2026, "single"): (20_175_000, 7_500_000), (2026, "mfj"): (40_350_000, 15_000_000),
}
QBI_LINES = ("qbiDeductionCents", "qbiLossCarryforwardOutCents", "qbiSstbLossCarryforwardOutCents")
SELECTED = (
    "effectiveQualifiedDisasterLossCents", "casualtyAndDisasterLossCents", "scheduleA", "stateScheduleA", "section68ReductionCents", "useItemized", "deductionUsed", "deductionCents",
    "form1116Line3aDeductionCents", "form1116Itemized", "amtForm1116ExcludedDeductionsCents", "obbbDeductions", "obbbDeductionsCents",
)
ELECTION_INPUTS = ("investmentInterestExpenseCents", "priorYearInvestmentInterestCarryforwardCents", "electQualifiedDividendsAndLtcgCents")
FACTS = {
    "qualified": 0, "ordinary": 0, "interest": 0, "long": 0, "combined": 0, "short": 0, "home": None, "installment": None, "exchange": None, "fund1250": 0, "rate28Gain": None,
    "rate28Total": 0, "royalties": 0, "royaltyCosts": 0, "scheduleC": 0, "scheduleF": 0, "halfSe": 0, "k1HalfSe": 0, "wages": 0, "reit": 0, "mcc": None,
}


def net_capital_gain(long_term, combined):
    """IRC 1222(11): net long-term gain counts only as far as it survives the year's short-term loss."""
    return If(And(long_term > 0, combined > 0), _min2(long_term, combined), IntVal(0))


def reported_gain(qualified, gain, elected, elected_gain, itemizes, mutant: str | None = None):
    """IRC 163(d)(4)(B): gain counted as investment income gives up its lower rate, but only a filer who itemizes uses the interest."""
    uses = BoolVal(True) if mutant == "always_elect" else itemizes
    return qualified + gain - If(uses, elected, IntVal(0)), If(uses, _max0(gain - elected_gain), gain)


def unrecaptured_1250(depreciation, gain, short_loss, carryover, rate_28, mutant: str | None = None):
    """Schedule D line 19: straight-line depreciation gain left after losses that the 28% group did not absorb."""
    losses = IntVal(0) if mutant == "ignore_losses" else _max0(short_loss + carryover - rate_28)
    left = _max0(depreciation - losses)
    return left if mutant == "ignore_net_gain" else _min2(gain, left)


def proof() -> None:
    qualified, long_term, combined, elected, elected_gain = Ints("fd_qualified fd_long fd_combined fd_elected fd_elected_gain")
    depreciation, short_loss, carryover, rate_28 = Ints("fd_depreciation fd_short_loss fd_carryover fd_rate_28")
    itemizes = Bools("fd_itemizes")[0]
    gain = net_capital_gain(long_term, combined)
    dom = [
        bounded(-10_000_000_000, 10_000_000_000, long_term, combined, rate_28), bounded(0, 10_000_000_000, qualified, depreciation, short_loss, carryover, elected),
        elected <= qualified + gain, elected_gain == _min2(elected, gain),
    ]

    def interest_law(mutant: str | None = None):
        net, line_10 = reported_gain(qualified, gain, elected, elected_gain, itemizes, mutant)
        return And(
            net >= 0, line_10 >= 0, line_10 <= gain, net <= qualified + gain, Implies(Not(itemizes), And(net == qualified + gain, line_10 == gain)),
            Implies(itemizes, And(net + elected == qualified + gain, line_10 + elected >= gain)),
        )

    prove("gain counted as investment income leaves the lower rate only on an itemized return", [*dom, Not(interest_law())])
    expect_counterexample("a standard-deduction filer also gives up the lower rate", [*dom, Not(interest_law("always_elect"))])

    def depreciation_law(mutant: str | None = None):
        cents = unrecaptured_1250(depreciation, gain, short_loss, carryover, rate_28, mutant)
        return And(
            cents >= 0, cents <= gain, cents <= depreciation, Implies(And(gain >= depreciation, short_loss + carryover <= rate_28), cents == depreciation),
            Implies(short_loss + carryover >= rate_28 + depreciation, cents == 0),
        )

    prove("25% gain never exceeds net capital gain or the depreciation left after losses", [*dom, Not(depreciation_law())])
    for mutant in ("ignore_losses", "ignore_net_gain"):
        expect_counterexample(f"25% gain {mutant}", [*dom, Not(depreciation_law(mutant))])


def _investment_interest(case: dict, facts: dict) -> tuple[dict | None, int, int]:
    """Form 4952, with gain from selling a home left out because a home is not investment property."""
    entry, mode, nested = case["input"], case["mode"], case["input"].get("scheduleA", {}).get("investmentInterest")
    if nested is None and not any(entry.get(key, 0) > 0 for key in ELECTION_INPUTS):
        return None, 0, 0
    nested = nested or {}
    home = (facts["home"] or {}).get("recognized", 0)
    long_term, combined = max(0, facts["long"] - home), max(0, facts["combined"] - home)
    current, prior, elect = (entry.get(top, 0) + nested.get(key, 0) for top, key in zip(ELECTION_INPUTS, ("expensesCents", "carryforwardCents", "electionCents"), strict=True))
    amounts = (
        current, prior, elect, nested.get("investmentExpensesCents", 0), facts["interest"], facts["ordinary"] - facts["qualified"], facts["qualified"], combined, long_term,
        facts["royalties"], facts["royaltyCosts"],
    )
    form = concrete_values(investment([IntVal(cents) for cents in amounts], mode, False, None)[0])
    current, prior = line(current, mode), line(prior, mode)
    result = {**form, "currentYearExpenseCents": current, "priorYearCarryforwardCents": prior, "totalInvestmentInterestCents": current + prior}
    elected = form["electedQualifiedDividendsAndLtcgCents"]
    return result, elected, min(elected, long_term, combined)


def _k1_model(case: dict, facts: dict) -> dict:
    entry = case["input"]
    k1s = [
        {"id": k1.get("id"), "w2": k1.get("qbiW2WagesCents", 0), "ubia": k1.get("qbiUbiaCents", 0), "qbi": k1.get("qbi") and {
            "trade": k1["qbi"]["trade"], "qbiCents": k1["qbi"]["qbiCents"], "ptp": k1["qbi"]["ptpCents"], "sstb": k1["qbi"]["isSstb"], "material": k1["qbi"]["materialParticipation"],
        }}
        for k1 in entry.get("k1s", [])
    ]
    shops = entry.get("scheduleCBusinesses", [])
    return k1_qbi_expected({
        "k1s": k1s, "halfSe": 0, "activities": case.get("activities") or [], "reit": facts["reit"], "ebl": case.get("excessLoss", 0),
        "sources": {"active": bool(shops), "c": facts["scheduleC"], "f": facts["scheduleF"], "w2": sum(shop["wagesCents"] for shop in shops), "ubia": sum(shop["ubiaCents"] for shop in shops)},
        "input": {"w2": entry.get("qbiW2WagesCents", 0), "ubia": entry.get("qbiUbiaCents", 0), "sstb": entry.get("qbiIsSstb", False), "material": entry.get("qbiMaterialParticipation", True)},
    })


def _business_income(case: dict, facts: dict, k1: dict, gain: int):
    """Form 8995-A at a given income: Schedule C and F less the self-employment deductions, or each K-1 trade on its own."""
    entry, retirement, health = case["input"], case.get("retirement") or {}, case.get("health") or {}
    threshold, phase = QBI_THRESHOLDS[(case["taxYear"], case["status"])]
    common = {
        "year": case["taxYear"], "mode": case["mode"], "gain": gain, "threshold": threshold, "phase": phase, "reit": max(0, facts["reit"] + k1["ptp"]),
        "prior": entry.get("priorQbiLossCarryforwardCents", 0), "priorSstb": entry.get("priorQbiSstbLossCarryforwardCents", 0),
    }
    paying = [*entry.get("scheduleCBusinesses", []), *[{"wagesCents": k.get("qbiW2WagesCents", 0), "ubiaCents": k.get("qbiUbiaCents", 0)} for k in entry.get("k1s", [])]]

    def at(income: int) -> dict:
        if case.get("excludeQbi"):
            return dict.fromkeys(QBI_LINES, 0)
        if k1["trades"]:
            keys = ("name", "id", "qbiCents", "w2WagesCents", "ubiaCents", "isSstb", "materialParticipation")
            trades = [{key: value for key, value in zip(keys, trade[:7], strict=True) if value is not None} for trade in k1["trades"]]
            return qbi_multi_trade_expected({**common, "taxable": max(0, income), "trades": trades, "aggregations": entry.get("qbiAggregations")})
        return qbi_expected({
            **common, "taxable": max(0, income), "scheduleC": facts["scheduleC"] + facts["scheduleF"], "halfSe": facts["halfSe"] - facts["k1HalfSe"],
            "seRetirement": retirement.get("deductionCents", 0), "seHealth": health.get("deductionCents", 0), "wages": entry.get("qbiW2WagesCents", 0), "ubia": entry.get("qbiUbiaCents", 0),
            "extractedWages": sum(item["wagesCents"] for item in paying), "extractedUbia": sum(item["ubiaCents"] for item in paying), "sstb": entry.get("qbiIsSstb", False),
            "matPart": entry.get("qbiMaterialParticipation", True),
        })

    return at


def expected(case: dict) -> dict:
    facts, entry, mode, health = {**FACTS, **case["facts"]}, case["input"], case["mode"], case.get("health") or {}
    form_4952, elected, elected_gain = _investment_interest(case, facts)
    home = facts["home"] or {"depreciation": 0, "recognized": 0}
    depreciation = min(home["depreciation"] or 0, home["recognized"]) + (facts["installment"] or 0) + (facts["exchange"] or 0) + facts["fund1250"]
    gain = net_capital_gain(IntVal(facts["long"]), IntVal(facts["combined"]))

    def gains(itemizes: bool) -> dict:
        net, line_10 = reported_gain(IntVal(facts["qualified"]), gain, IntVal(elected), IntVal(elected_gain), BoolVal(itemizes))
        left = unrecaptured_1250(IntVal(depreciation), gain, IntVal(max(0, -facts["short"])), IntVal(line(entry.get("priorLongTermLossCarryforwardCents", 0), mode)), IntVal(facts["rate28Total"]))
        return concrete_values({"preferentialCapGainCents": gain, "netCapitalGainCents": net, "scheduleDLine10Cents": line_10, "unrecapturedSection1250GainCents": left})

    k1 = _k1_model(case, facts)
    used = health.get("ltcDeductionCents", 0)
    choice = itemize_or_standard_sync_expected({
        **{key: case[key] for key in ("taxYear", "status", "mode", "agi", "input")}, "extras": case.get("extras", {}), "partnershipCharity": case.get("k1Charity", 0),
        "ltc": {"seHealthLtcUsedSpouseCents" if health.get("owner") == "spouse" else "seHealthLtcUsedPrimaryCents": used} if used else {},
        "investmentInterest": form_4952["deductibleCents"] if form_4952 else 0, "mcc": facts["mcc"] or 0, "selfEmployedHealth": health.get("nonLtcDeductionCents", 0),
        "scheduleC": facts["scheduleC"], "scheduleF": facts["scheduleF"], "halfSeTax": facts["halfSe"], "w2Wages": facts["wages"],
    }, _business_income(case, facts, k1, gains(True)["netCapitalGainCents"]))
    shown = gains(choice["useItemized"])
    income = max(0, case["agi"] - choice["deductionCents"] - choice["obbbDeductionsCents"])
    qbi = _business_income(case, facts, k1, shown["netCapitalGainCents"])(income)
    form_4952_active = bool(form_4952 and (form_4952["totalInvestmentInterestCents"] > 0 or form_4952["electedQualifiedDividendsAndLtcgCents"] > 0))
    both_costs = form_4952_active and facts["royaltyCosts"] > 0 and line(entry.get("scheduleA", {}).get("investmentInterest", {}).get("investmentExpensesCents", 0), mode) > 0
    return {
        **shown, "rate28GainCents": facts["rate28Gain"] or 0, "form4952": form_4952, **{key: choice[key] for key in SELECTED},
        "charitableDeductionCents": choice["stateScheduleA"]["charitableDeductibleCents"] if choice["scheduleA"] else None, **{key: qbi[key] for key in QBI_LINES},
        "qbiTrades": qbi.get("tradeResults"), "qbiAboveThreshold": income > QBI_THRESHOLDS[(case["taxYear"], case["status"])][0],
        "warnings": [item["code"] for item in choice["warnings"]] + ["FORM_4952_ROYALTY_EXPENSES_COMBINED"] * both_costs + qbi.get("warningCodes", []) + k1["warnings"],
    }


def _row(agi: int, facts: dict | None = None, entry: dict | None = None, **rest) -> dict:
    return {"taxYear": 2025, "status": "single", "mode": "cents", "agi": agi, "input": entry or {}, "facts": facts or {}, **rest}


def _gain_rows() -> list[dict]:
    pairs = ((0, 0), (0, 500), (1, 500), (500, 1), (500, 0), (900_050, 400_020), (400_020, 900_050), (-300, 700), (700, -300), (-200, -100))
    rows = [_row(9_000_000, {"long": long, "combined": combined, "qualified": 30_010, "ordinary": 50_020}) for long, combined in pairs]
    sold = {"long": 900_050, "combined": 900_050}
    parts = (
        {"fund1250": 1}, {"fund1250": 40_030}, {"installment": 0}, {"installment": 70_010}, {"exchange": 0}, {"exchange": 60_030}, {"home": {"depreciation": 50_010, "recognized": 90_020}},
        {"home": {"depreciation": 90_020, "recognized": 50_010}}, {"home": {"depreciation": 0, "recognized": 9_000}, "installment": 5, "exchange": 7, "fund1250": 11},
        {"home": {"depreciation": None, "recognized": 50_010}}, {"fund1250": 950_000}, {"fund1250": 50_000, "short": -20_000}, {"fund1250": 50_000, "short": 20_000}, {"fund1250": 50_000, "short": -50_000}, {"fund1250": 50_000, "short": -80_000},
        {"fund1250": 50_000, "short": -20_000, "rate28Total": 5_000, "rate28Gain": 5_000}, {"fund1250": 50_000, "short": -20_000, "rate28Total": 25_000}, {"fund1250": 50_000, "rate28Total": -7_000},
    )
    rows += [_row(9_000_000, {**sold, **part}) for part in parts]
    rows += [_row(9_000_000, {**sold, **part}, {"priorLongTermLossCarryforwardCents": 10_050}, mode=mode) for part in parts[-5:] for mode in ROUNDING_MODES]
    return rows


def _interest_rows() -> list[dict]:
    fund = {"qualified": 300_000, "ordinary": 400_000, "interest": 50_000, "long": 700_000, "combined": 600_000, "scheduleC": 5_000_000}
    elections = (1, 200_000, 600_000, 800_000, 5_000_000)
    rows = [
        _row(agi, fund, {"electQualifiedDividendsAndLtcgCents": elect, "investmentInterestExpenseCents": 900_000, **more}, status=status)
        for elect in elections for more in ({}, {"scheduleA": {"mortgageInterestCents": 4_000_000, "charitableCashCents": 200_050}}) for agi, status in ((3_000_000, "single"), (6_000_000, "mfj"))
    ]
    rows += [_row(agi, fund, {"electQualifiedDividendsAndLtcgCents": 1}) for agi in range(2_500_000, 2_500_005)]
    nested = {"expensesCents": 200_050, "carryforwardCents": 60_050, "electionCents": 90_050, "investmentExpensesCents": 30_050}
    rows += [
        _row(8_000_000, {**fund, "royalties": 80_000, "royaltyCosts": costs, "home": {"depreciation": 10_000, "recognized": 100_000}}, {"scheduleA": {"investmentInterest": item}}, mode=mode)
        for item in (nested, {**nested, "investmentExpensesCents": 0}) for costs in (0, 20_000) for mode in ROUNDING_MODES
    ]
    rows += [_row(agi, fund, {"electQualifiedDividendsAndLtcgCents": 400_000, "obbbDeductions": {"qualifiedOvertimeCents": 300_050}}) for agi in (2_500_000, 8_000_000)]
    return rows + [_row(8_000_000, fund, {key: 70_050}) for key in ELECTION_INPUTS]


def _business_rows() -> list[dict]:
    work = {"scheduleC": 6_000_050, "scheduleF": 1_000_020, "halfSe": 500_010, "k1HalfSe": 100_010}
    health = {"deductionCents": 300_010, "nonLtcDeductionCents": 200_010, "ltcDeductionCents": 100_000}
    benefits = ({}, {"retirement": {"deductionCents": 700_010}}, {"health": health}, {"retirement": {"deductionCents": 700_010}, "health": {**health, "owner": "spouse"}})
    paid = {"qbiW2WagesCents": 500_050, "qbiUbiaCents": 9_000_050}
    rows = [_row(agi, work, entry, status=status, **more) for more in benefits for agi, status, entry in ((9_000_000, "single", {}), (45_000_000, "mfj", paid), (24_000_000, "single", {**paid, "qbiIsSstb": True}))]
    exact = 19_730_000 + 1_575_000
    rows += [_row(exact + extra, work) for extra in (-1, 0, 1)] + [_row(agi, {**work, "reit": 100_010}) for agi in (-500_000, 0, 1_575_001, 1_600_000)]
    rows += [_row(9_000_000, {"scheduleC": cents}) for cents in range(1_000_000, 1_000_005)] + [_row(9_000_000, {"reit": cents}) for cents in (-900, 0, 1, 90_010)]
    rows += [_row(9_000_000, work, excludeQbi=True), _row(30_000_000, work, paid, excludeQbi=True, mode="wholeDollar"), _row(9_000_000, work, {"obbbDeductions": {"qualifiedOvertimeCents": 400_050}}), _row(21_400_000, work, {"obbbDeductions": {"qualifiedOvertimeCents": 1_250_000}})]
    rows += [_row(9_000_000, {"scheduleC": cents}, {"qbiMaterialParticipation": active}, taxYear=year) for cents in (99_999, 100_000) for year in (2024, 2025, 2026) for active in (True, False)]
    rows += [_row(30_000_000, work, {"priorQbiLossCarryforwardCents": 900_050, "priorQbiSstbLossCarryforwardCents": 200_050, "qbiIsSstb": sstb}, taxYear=2026) for sstb in (False, True)]
    shop = [{"id": "shop", "owner": "primary", "wagesCents": 400_000, "ubiaCents": 3_000_000}]
    rows += [_row(40_000_000, work, {"scheduleCBusinesses": shop}), _row(120_000_000, work, {"itemizedDeductionsCents": 9_000_000}, taxYear=2026)]
    return rows


def _partner_rows() -> list[dict]:
    def k1(name: str, cents: int, ptp: int = 0, trade: bool = True, sstb: bool = False, wages: int = 0) -> dict:
        return {"id": name, "entityName": name, "qbiW2WagesCents": wages, "qbiUbiaCents": wages * 3, "qbi": {"trade": trade, "qbiCents": cents, "ptpCents": ptp, "isSstb": sstb, "materialParticipation": False}}

    first, second = k1("one", 2_000_000, wages=300_000), k1("two", 1_000_000, wages=50_000)
    limited = [{"index": 0, "disallowed": 90_000, "prior": 20_000}, {"index": 1, "kind": "rental", "disallowed": 5_000, "prior": 0}]
    joined = {"k1s": [first, second], "qbiAggregations": [{"id": "pair", "tradeIds": ["one", "two"]}]}
    rows = [_row(agi, {}, {"k1s": k1s}, **more) for agi in (9_000_000, 40_000_000) for k1s in ([first], [first, second], [k1("loss", -500_000), second]) for more in ({}, {"activities": []}, {"activities": limited})]
    rows += [_row(40_000_000, {}, joined), _row(40_000_000, {}, {**joined, "qbiAggregations": [{"id": "lost", "tradeIds": ["one", "none"]}]}), _row(9_000_000, {}, joined, excludeQbi=True)]
    rows += [_row(9_000_000, {"reit": 40_000, "scheduleC": 700_000}, {"k1s": [k1("fund", 0, ptp, False)]}, excessLoss=loss) for ptp in (-90_000, -40_000, 30_000) for loss in (0, 1)]
    rows += [_row(40_000_000, {"scheduleC": 900_000}, {"k1s": [first], "scheduleCBusinesses": [{"id": "shop", "owner": "primary", "wagesCents": 200_000, "ubiaCents": 0}]})]
    return rows + [_row(9_000_000, {}, {"k1s": [{"entityName": "plain"}]}, excessLoss=900)]


def _schedule_a_rows() -> list[dict]:
    care = [{"owner": owner, "premiumsPaidCents": cents, "qualifiedContract": True} for owner, cents in (("primary", 300_050), ("spouse", 900_050))]
    giving = {"mortgageInterestCents": 3_900_050, "medicalExpensesCents": 2_000_050, "charitableCashCents": 500_050, "charitableNonCashCents": 30_050, "longTermCarePremiums": care,
              "conservationEasement": {"fairMarketValueCents": 9_050}}
    entry = {"scheduleA": giving, "primaryAge": 62, "spouseAge": 52}
    plans = (None, *[{"deductionCents": 200_000 + ltc, "nonLtcDeductionCents": 200_000, "ltcDeductionCents": ltc, **who} for ltc in (0, 1, 150_000) for who in ({}, {"owner": "primary"}, {"owner": "spouse"})])
    rows = [_row(8_000_050, {"scheduleC": 4_000_000}, entry, status="mfj", health=plan, mode=mode) for plan in plans for mode in ROUNDING_MODES]
    paid = {"form8396": {"mortgageInterestPaidCents": 900_000, "certificateCreditRate": 0.2}}
    rows += [_row(8_000_000, {"mcc": mcc}, {**source, **paid}) for mcc in (None, 0, 1, 180_000) for source in ({"scheduleA": giving}, {"itemizedDeductionsCents": 3_000_000}, {})]
    rows += [_row(8_000_000, {"wages": 300_000, "scheduleC": 100_000, "scheduleF": 50_000, "halfSe": 20_000}, {"primaryClaimable": True}), _row(8_000_000, {}, k1Charity=300_050)]
    return rows + [_row(8_000_000, {}, {"scheduleA": giving}, extras={"irc1341DeductionCents": 70_050}, k1Charity=80_050, taxYear=2026), _row(8_000_000, {}, {"qualifiedDisasterLossCents": 90_050})]


def cases() -> list[dict]:
    return [*_gain_rows(), *_interest_rows(), *_business_rows(), *_partner_rows(), *_schedule_a_rows()]
