"""Form 8615 line-by-line model, proofs, and certified cases for src/tax/form-8615.ts (IRC 1(g))."""

from __future__ import annotations

from z3 import And, Ints, IntVal, Not

from capital_assets_sync_common import bounded, scalar
from common import _max0, _min2, expect_counterexample, prove
from form_8615_worksheet import clamp_z3, form_8615_worksheet_expected, prorate_z3
from individual_return_sync_common import CAPITAL_GAIN_EDGES, ORDINARY_EDGES, STANDARD_DEDUCTION, line, rated
from kiddie_tax_sync_cases import kiddie_tax_sync_cases as kiddie_tax_sync_cases
from qdcg import qdcg_expected
from schedule_d_worksheet import schedule_d_worksheet_expected

BASE_AMOUNT = {2022: 115_000, 2023: 125_000, 2024: 130_000, 2025: 135_000, 2026: 135_000}
MUTANTS = ("no_income_cap", "skip_child_rate_floor")


def part_one_z3(unearned, floor, taxable, mutant: str | None = None) -> tuple:
    """Lines 3, 5, and 14: net unearned income is capped by taxable income and the rest stays at the child's rates."""
    line_3 = _max0(unearned - floor)
    line_5 = line_3 if mutant == "no_income_cap" else _min2(line_3, taxable)
    return line_3, line_5, _max0(taxable - line_5)


def loss_add_back_z3(losses, restored, *, ignore_restored: bool = False):
    """Line 1 worksheet: only the business loss that still reduces total income after Form 461 is added back."""
    return losses if ignore_restored else _max0(losses - restored)


def prove_kiddie_tax_sync() -> None:
    investment, losses, threshold = Ints("kt_investment kt_losses kt_threshold")
    held = [bounded(0, 1_000_000_000, investment, losses, threshold)]
    restored = _max0(losses - threshold)
    total_income = investment - losses + restored
    prove("Form 8615 line 1 equals investment income whether or not Form 461 limits the loss", [*held, total_income + loss_add_back_z3(losses, restored) != investment])
    expect_counterexample("Form 8615 line 1 counting the Form 461 add-back twice", [*held, total_income + loss_add_back_z3(losses, restored, ignore_restored=True) > investment])
    unearned, floor, taxable, parental, own, regular = Ints("kt_unearned kt_floor kt_taxable kt_parental kt_own kt_regular")
    dom = [bounded(0, 1_000_000_000, unearned, floor, taxable, parental, own, regular)]

    def law(mutant: str | None):
        _, line_5, line_14 = part_one_z3(unearned, floor, taxable, mutant)
        final = parental + own if mutant == "skip_child_rate_floor" else -_min2(-(parental + own), -regular)
        return And(line_5 + line_14 == taxable, line_5 >= 0, final >= regular)

    prove("Form 8615 splits taxable income between parent and child rates and never lowers the child's tax", [*dom, Not(law(None))])
    for mutant in MUTANTS:
        expect_counterexample(f"Form 8615 {mutant}", [*dom, Not(law(mutant))])


def _subject(entry: dict) -> bool:
    if "childSubjectToKiddieTax" in entry:
        return entry["childSubjectToKiddieTax"]
    age, dependent = entry.get("childAgeAtYearEnd", 99), entry.get("earnedIncomeNotMoreThanHalfSupport", False)
    return entry.get("atLeastOneParentAliveAtYearEnd", True) and (age < 18 or (age == 18 and dependent) or (18 < age < 24 and dependent and entry.get("childFullTimeStudent", False)))


def _tax(taxable: int, preferential: int, rate_28: int, section_1250: int, year: int, status: str, mode: str) -> int:
    edges = list(ORDINARY_EDGES[(year, status)]), list(CAPITAL_GAIN_EDGES[(year, status)])
    preferential = max(0, min(preferential, taxable))
    if rate_28 or section_1250:
        return schedule_d_worksheet_expected(taxable, preferential, section_1250, rate_28, *edges, mode)["incomeTaxCents"]
    return qdcg_expected(taxable, preferential, *edges, mode)["incomeTaxCents"]


def _in_net(total: int, part: int, whole: int, mode: str) -> int:
    return scalar(clamp_z3(prorate_z3(IntVal(total), IntVal(part), IntVal(whole), mode), IntVal(0), IntVal(total)))


def _form_8615(case: dict) -> dict:
    a, entry, mode, year = case["args"], case["args"]["input"], case["mode"], case["taxYear"]
    base, second, itemized = BASE_AMOUNT[year], 2 * BASE_AMOUNT[year], a["useItemized"]
    earned = entry.get("earnedIncomeCents", max(0, a["earnedIncomeCents"]))
    line_1 = line(entry.get("unearnedIncomeCents", max(0, a["totalIncomeCents"] - earned - max(0, a.get("earlyWithdrawalPenaltyCents", 0)))), mode)
    line_4 = line(max(0, a["taxableIncomeCents"]), mode)
    direct = line(entry.get("itemizedDeductionsDirectlyConnectedCents", 0), mode) if itemized else 0
    line_2 = max(second, base + direct)
    line_3, line_5, line_14 = (scalar(term) for term in part_one_z3(IntVal(line_1), IntVal(line_2), IntVal(line_4)))
    combined = a["childQualifiedDividendsAndLtcgCents"]
    dividends = max(0, a.get("childQualifiedDividendsCents", combined))
    split = "childQualifiedDividendsCents" in a or "childNetCapitalGainCents" in a
    gain = max(0, a.get("childNetCapitalGainCents", combined - dividends)) if split else 0
    in_net = form_8615_worksheet_expected({
        "qualifiedDividendsCents": dividends, "netCapitalGainCents": gain, "line1Cents": line_1, "line2Cents": line_2, "line3Cents": line_3, "line5Cents": line_5, "baseCents": base,
        "secondThresholdCents": second, "directlyConnectedCents": direct, "agiCents": a.get("childAgiCents", max(0, a["totalIncomeCents"])),
        "worksheet3DeductionCents": a.get("childWorksheet3DeductionCents", 0 if itemized else case.get("standardDeduction") or STANDARD_DEDUCTION.get((year, case["status"]), 0)), "mode": mode,
    })
    in_net_total = sum(in_net.values())
    parent, siblings = line(entry.get("parentQualifiedDividendsAndLtcgCents", 0), mode), line(entry.get("otherChildrenNetUnearnedIncomeCents", 0), mode)
    others = {key: line(cents, mode) for key, cents in entry.get("otherChildrenPreferentialIncome", {}).items()}
    p28, p1250 = (line(max(0, entry.get(key, 0)), mode) for key in ("parentRate28GainCents", "parentUnrecapturedSection1250GainCents"))
    missing = "parentTaxableIncomeCents" not in entry or "parentFilingStatus" not in entry
    applies = _subject(entry) and (case["status"] != "mfj" or a.get("qualifyingSurvivingSpouse", False)) and line_1 > second and line_4 > 0
    full = applies and not missing
    line_6 = line(entry["parentTaxableIncomeCents"], mode) if full else 0
    line_8 = line_5 + line_6 + siblings if full else 0
    on_line_8 = min(line_8, parent + in_net_total + others.get("qualifiedDividendsCents", 0) + others.get("netCapitalGainCents", 0))
    c28, c1250 = (min(gain, max(0, a.get(key, 0))) for key in ("rate28GainCents", "unrecapturedSection1250GainCents"))
    n28, n1250 = (_in_net(total, in_net["netCapitalGainCents"], gain, mode) for total in (c28, c1250))
    line_9 = line_10 = line_15 = 0
    if full:
        rates = (year, entry["parentFilingStatus"], mode)
        on_9, on_10 = (min(limit, p28) for limit in (parent, min(line_6, parent)))
        line_9 = _tax(line_8, on_line_8, on_9 + n28 + others.get("rate28GainCents", 0), min(parent - on_9, p1250) + n1250 + others.get("unrecapturedSection1250GainCents", 0), *rates)
        line_10 = _tax(line_6, min(line_6, parent), on_10, min(min(line_6, parent) - on_10, p1250), *rates)
        line_15 = _tax(line_14, min(line_4, dividends + gain) - in_net_total, c28 - n28, c1250 - n1250, year, case["status"], mode)
    line_11, line_12a, regular = max(0, line_9 - line_10), line_5 + siblings, a["childRegularTaxCents"]
    line_13 = rated(line_11 * line_5, 1, line_12a, mode) if full and line_12a else 0
    reviewed = applies and (p28 > 0 or p1250 > 0)
    warnings = [
        ("FORM_8615_PARENT_INFO_MISSING", applies and missing), ("FORM_8615_SIBLING_PREFERENTIAL_REVIEW", applies and siblings > 0 and "otherChildrenPreferentialIncome" not in entry),
        ("FORM_8615_RATE_GAIN_REVIEW", reviewed),
    ]
    result = {
        "applies": applies, "subjectToKiddieTax": _subject(entry), "parentInfoMissing": applies and missing, "baseAmountCents": base, "secondThresholdCents": second,
        "line1UnearnedIncomeCents": line_1, "line2StandardOrItemizedBaseCents": line_2, "line3ExcessUnearnedIncomeCents": line_3, "line4ChildTaxableIncomeCents": line_4,
        "line5NetUnearnedIncomeCents": line_5, "line6ParentTaxableIncomeCents": line_6, "line7OtherChildrenNetUnearnedIncomeCents": siblings,
        "line8ParentPlusChildrenTaxableIncomeCents": line_8, "line9TaxOnLine8Cents": line_9, "line10ParentTaxOnLine6Cents": line_10, "line11TentativeParentTaxCents": line_11,
        "line12aNetUnearnedPlusOtherChildrenCents": line_12a, "line12bChildShareNumeratorCents": line_5, "line12bChildShareDenominatorCents": line_12a or 1,
        "line13AllocableParentalTaxCents": line_13, "line14ChildTaxAtChildRateBaseCents": line_14, "line15TaxOnLine14Cents": line_15, "line16Line13PlusLine15Cents": line_13 + line_15,
        "line17RegularTaxOnLine4Cents": regular, "line18FinalTaxCents": max(line_13 + line_15, regular) if full else regular,
        "parentQualifiedDividendsAndLtcgCents": parent, "childQualifiedDividendsAndLtcgCents": min(line_4, dividends + gain), "childPreferentialInNetUnearnedCents": in_net_total,
        "childQualifiedDividendsInNetUnearnedCents": in_net["qualifiedDividendsCents"], "childNetCapitalGainInNetUnearnedCents": in_net["netCapitalGainCents"],
        "parentPlusChildPreferentialOnLine8Cents": on_line_8, "rateGainReviewRequired": reviewed,
    }
    return {"result": result, "warnings": [code for code, shown in warnings if shown]}


def _from_return(case: dict) -> dict | None:
    """Rebuild the Form 8615 inputs from the child's return, then add the Schedule D ordinary-tax split."""
    entry, sources, adj, ded, mode = (case[key] for key in ("input", "sources", "adj", "ded", "mode"))
    if entry is None:
        return None
    combined, itemized = max(0, ded["netCapitalGainCents"]), ded["useItemized"]
    dividends = min(combined, max(0, sources.get("qualifiedDividendsCents", combined)))
    direct = entry.get("itemizedDeductionsDirectlyConnectedCents", 0) if itemized else 0
    entered = ded.get("scheduleA", {}).get("itemizedDeductionsCents", ded.get("deductionCents", direct))
    earned = case["wages"] + max(0, sources["scheduleCNetProfitCents"]) + max(0, sources.get("scheduleFNetProfitCents", 0))
    business_losses = [max(0, -sources["scheduleCNetProfitCents"]), max(0, -sources.get("scheduleFNetProfitCents", 0))]
    restored = adj.get("form461", {}).get("schedule1Line8pCents", 0)
    before_losses = adj["totalIncomeCents"] + scalar(loss_add_back_z3(IntVal(sum(business_losses)), IntVal(restored))) - adj.get("nolCarryforward", {}).get("schedule1Line8aCents", 0)
    args = {
        "input": entry, "totalIncomeCents": before_losses, "earnedIncomeCents": earned, "taxableIncomeCents": case["taxable"], "childQualifiedDividendsAndLtcgCents": combined,
        "childQualifiedDividendsCents": dividends, "childNetCapitalGainCents": combined - dividends, **({"childAgiCents": adj["agiCents"]} if "agiCents" in adj else {}),
        "childWorksheet3DeductionCents": max(0, entered - direct) if itemized else ded.get("deductionCents", STANDARD_DEDUCTION[(case["taxYear"], case["status"])]),
        "earlyWithdrawalPenaltyCents": adj.get("earlyWithdrawalPenaltyCents", 0), "childRegularTaxCents": case["incomeTax"], "useItemized": itemized,
        **{key: ded.get(key, 0) for key in ("rate28GainCents", "unrecapturedSection1250GainCents")}, "qualifyingSurvivingSpouse": case.get("survivingSpouse", False),
    }
    evaluated = _form_8615({**case, "args": args})
    key = (case["taxYear"], case["status"])
    regular = schedule_d_worksheet_expected(
        case["taxable"], ded["netCapitalGainCents"], ded.get("unrecapturedSection1250GainCents", 0), ded.get("rate28GainCents", 0),
        list(ORDINARY_EDGES[key]), list(CAPITAL_GAIN_EDGES[key]), mode, ded.get("scheduleDLine10Cents"),
    )
    ordinary = regular["ordinaryTaxCents"] + evaluated["result"]["line18FinalTaxCents"] - case["incomeTax"]
    return {**evaluated, "ordinaryTaxCents": ordinary, "earnedIncomeCents": entry.get("earnedIncomeCents", max(0, earned))}


def kiddie_tax_sync_expected(case: dict) -> dict | None:
    return _from_return(case) if case["kind"] == "return" else _form_8615(case)
