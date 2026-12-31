"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/form-2210.ts (IRC 6654)."""

from __future__ import annotations

from datetime import date, timedelta
from fractions import Fraction

from z3 import And, If, Int, Ints, IntVal, Not, Or

from capital_assets_sync_common import bounded, scalar
from common import _max0, _min2, concrete_values, expect_counterexample, prove
from estimated_tax_penalty_sync_cases import estimated_tax_penalty_sync_cases as estimated_tax_penalty_sync_cases
from form_2210 import FORM_2210_OUTPUT_KEYS, form_2210_installments_model, form_2210_model, form_2210_schedule_ai_model
from household_estimate_params_sync import FEDERAL_SHORT_TERM_RATES, UNDERPAYMENT_SPREAD_PERCENT
from individual_return_sync_common import STANDARD_DEDUCTION, line, rated, rounded, schedule_tax
from sync_dates import ordinal_day_z3

RATE_BPS_BY_YEAR = {year: tuple(100 * (rate + UNDERPAYMENT_SPREAD_PERCENT) for rate in rates) for year, rates in FEDERAL_SHORT_TERM_RATES.items()}
ANNUALIZATION = ((4, 1), (12, 5), (3, 2), (1, 1))
SATURDAY, SUNDAY, MONDAY = 6, 0, 1


def holidays_z3(year) -> tuple:
    """Emancipation Day as observed in Washington, DC, and the third Monday of January."""
    april_16 = ordinal_day_z3(year, IntVal(4), IntVal(16))
    observed = If(april_16 % 7 == SATURDAY, april_16 - 1, If(april_16 % 7 == SUNDAY, april_16 + 1, april_16))
    january_1 = ordinal_day_z3(year, IntVal(1), IntVal(1))
    return observed, january_1 + (MONDAY - january_1) % 7 + 14


def due_day_z3(year, month: int, mutant: str | None = None):
    """IRC 7503: the 15th, moved to the next day that is not a Saturday, Sunday, or legal holiday."""
    nominal = ordinal_day_z3(year, IntVal(month), IntVal(15))
    holidays = holidays_z3(year)

    def closed(day):
        weekend = Or(day % 7 == SATURDAY, day % 7 == SUNDAY)
        return weekend if mutant == "ignore_holidays" else Or(weekend, *[day == holiday for holiday in holidays])

    due = nominal + 4
    for shift in (3, 2, 1, 0):
        due = If(closed(nominal + shift), due, nominal + shift)
    return due


def prove_estimated_tax_penalty_sync() -> None:
    year = Int("ep_year")
    for month in (1, 4, 6, 9):
        def due_law(mutant: str | None, m_month: int = month):
            due, nominal = due_day_z3(year, m_month, mutant), ordinal_day_z3(year, IntVal(m_month), IntVal(15))
            return And(due % 7 >= 1, due % 7 <= 5, due >= nominal, due <= nominal + 3, *[due != holiday for holiday in holidays_z3(year)])

        prove(f"estimated-tax due date in month {month} lands on the next business day", [bounded(2020, 2060, year), Not(due_law(None))])
        if month in (1, 4):
            expect_counterexample(f"estimated-tax due date in month {month} ignoring holidays", [bounded(2020, 2060, year), Not(due_law("ignore_holidays"))])
    owed, first, late, rate = Ints("ep_owed ep_first ep_late ep_rate")
    dom = [bounded(0, 100_000_000, owed, first, late), bounded(0, 10_000, rate)]

    def interest(balance, mutant: str | None):
        return (balance if mutant == "refund_overpayment" else _max0(balance)) * rate

    def payment_law(mutant: str | None):
        before, after = interest(owed - first, mutant), interest(owed - first - late, mutant)
        return And(after >= 0, after <= before, _min2(before, 0) == 0)

    prove("a later estimated payment never raises the daily underpayment charge", [*dom, Not(payment_law(None))])
    expect_counterexample("daily underpayment charge on an overpaid balance", [*dom, Not(payment_law("refund_overpayment"))])


def _due_dates(year: int) -> list[str]:
    quarters = ((year, 4), (year, 6), (year, 9), (year + 1, 1))
    return [date.fromordinal(scalar(due_day_z3(IntVal(due_year), month))).isoformat() for due_year, month in quarters]


def _rate_periods(case: dict) -> list[tuple[date, int]]:
    timing, year = case["input"]["penaltyTiming"], case["taxYear"]
    if "ratePeriods" in timing:
        return [(date.fromisoformat(period["startDate"]), period["annualRateBasisPoints"]) for period in timing["ratePeriods"]]
    table = {**RATE_BPS_BY_YEAR, **{int(key): rates for key, rates in case.get("rateTable", {}).items()}}
    starts = [date(year, month, 1) for month in (1, 4, 7, 10)] + [date(year + 1, 1, 1)]
    return list(zip(starts, (*table[year], table[year + 1][0] if year + 1 in table else table[year][3]), strict=True))


def _penalty(case: dict, dues: list[str], required: list[int], withheld: list[int]) -> int:
    """Charge each day's unpaid balance at that day's rate over the number of days in its calendar year."""
    timing, year, mode = case["input"]["penaltyTiming"], case["taxYear"], case["mode"]
    changes = [(date.fromisoformat(due), owed - paid) for due, owed, paid in zip(dues, required, withheld, strict=True)]
    changes += [(date.fromisoformat(paid["date"]), -line(paid["amountCents"], mode)) for paid in timing["estimatedPayments"]]
    periods = _rate_periods(case)
    day, end = min(when for when, _ in changes), min(date.fromisoformat(timing["asOfDate"]), date(year + 1, 4, 15))
    total = Fraction(0)
    while day < end:
        balance = max(0, sum(cents for when, cents in changes if when <= day))
        bps = next((rate for start, rate in reversed(periods) if start <= day), 0)
        total += Fraction(balance * bps, 10_000 * (date(day.year + 1, 1, 1) - date(day.year, 1, 1)).days)
        day += timedelta(days=1)
    return rounded(total, mode)


def _annualized(case: dict) -> dict:
    status, year, mode = case["status"], case["taxYear"], case["mode"]
    entered = case["input"]["quarterlyAnnualizedIncomeCents"]
    incomes = [rated(line(cents, mode), *factor, mode) for cents, factor in zip(entered, ANNUALIZATION, strict=False)]
    taxes = [schedule_tax(max(0, income - STANDARD_DEDUCTION[(year, status)]), year, status, mode) for income in incomes]
    return {"annualizedIncomeCents": incomes, "annualizedTaxCents": taxes}


def _installments(case: dict, annual: int, dues: list[str] | None, annualized: list[int] | None) -> dict | None:
    entry, values, mode = case["input"], case["values"], case["mode"]
    estimated = entry.get("quarterlyEstimatedPaymentsCents")
    if dues is not None:
        periods = list(zip(["", *dues[:3]], dues, strict=True))
        estimated = [sum(line(p["amountCents"], mode) for p in entry["penaltyTiming"]["estimatedPayments"] if after < p["date"] <= due) for after, due in periods]
    detail = entry.get("quarterlyWithholdingCents")
    if estimated is None and (values["estimatedPaymentsCents"] > 0 or (detail is None and annualized is None)):
        return None
    matches = detail is not None and line(sum(detail), mode) == values["totalWithheldCents"]
    model = form_2210_installments_model(
        IntVal(annual), [IntVal(v) for v in annualized or [0] * 4], [IntVal(v) for v in estimated or [0] * 4], [IntVal(v) for v in (detail if matches else [0] * 4)],
        IntVal(values["totalWithheldCents"]), IntVal(values["excessSocialSecurityCreditCents"]), mode, use_ai=annualized is not None, use_detailed_wh=matches,
    )
    rows = [concrete_values({key: row[key] for key in ("requiredCents", "paidCents", "underpaymentCents")}) for row in model["installments"]]
    return {"rows": rows, "withheld": [scalar(share) for share in model["withheldShares"]], "mismatch": detail is not None and not matches}


def _evaluate(case: dict) -> dict | None:
    entry, values, mode = case["input"], case["values"], case["mode"]
    if entry is None or entry.get("priorYearTaxCents") is None:
        return None
    joint = case["status"] == "mfj" and not case.get("survivingSpouse", False)
    prior_joint = entry["priorYearFilingStatus"] == "mfj" if entry.get("priorYearFilingStatus") else joint
    ratio = Fraction(repr(entry.get("priorYearJointTaxAllocationRatio", 1)))
    prior_agi = entry.get("priorYearAgiCents")
    base = form_2210_model(
        *(IntVal(v) for v in (values["totalTaxCents"], values["additionalChildTaxCreditCents"], values["excessSocialSecurityCreditCents"], entry["priorYearTaxCents"])),
        None if prior_agi is None else IntVal(prior_agi),
        IntVal(7_500_000 if case["status"] == "mfs" else 15_000_000), IntVal(values["totalWithheldCents"]), IntVal(values["estimatedPaymentsCents"]), mode,
        other_refundable=IntVal(values.get("otherRefundableCreditsCents", 0)), prior_is_joint=prior_joint, current_is_joint=joint,
        alloc_ratio_num=IntVal(ratio.numerator), alloc_ratio_den=IntVal(ratio.denominator), spouse_prior_tax=IntVal(entry.get("priorYearSpouseSeparateTaxCents", 0)),
    )
    result = concrete_values({key: base[key] for key in FORM_2210_OUTPUT_KEYS})
    timing = entry.get("penaltyTiming")
    dues = None if timing is None else timing.get("installmentDueDates") or _due_dates(case["taxYear"])
    schedule = _annualized(case) if "quarterlyAnnualizedIncomeCents" in entry else None
    annualized = (schedule["annualizedTaxCents"] + [0] * 4)[:4] if schedule else entry.get("annualizedTaxCents")
    quarters = _installments(case, result["requiredAnnualPaymentCents"], dues, annualized)
    penalty = None
    if quarters:
        result |= {"installments": quarters["rows"], "safeHarborMet": result["deMinimisExempt"] or all(row["underpaymentCents"] == 0 for row in quarters["rows"])}
        if dues is not None:
            penalty = 0 if result["deMinimisExempt"] else _penalty(case, dues, [row["requiredCents"] for row in quarters["rows"]], quarters["withheld"])
            result["estimatedPenaltyCents"] = penalty
    result |= {"letIrsCalculatePenalty": True} if entry.get("letIrsCalculatePenalty") else {}
    result |= {"scheduleAI": schedule} if schedule else {}
    missed = not result["safeHarborMet"]
    withholding = values["totalWithheldCents"] + values["excessSocialSecurityCreditCents"]
    covered = False
    if quarters is None and withholding >= result["requiredAnnualPaymentCents"]:
        alone = _installments({**case, "values": {**values, "estimatedPaymentsCents": 0}}, result["requiredAnnualPaymentCents"], dues, annualized)
        covered = alone is None or all(row["underpaymentCents"] == 0 for row in alone["rows"])
    warnings = [
        ("FORM_2210_BOX_E_ALLOCATION_ESTIMATE", [], prior_joint and not joint and "priorYearJointTaxAllocationRatio" not in entry),
        ("FORM_2210_WITHHOLDING_MISMATCH", [], quarters is not None and quarters["mismatch"]), ("FORM_2210_ANNUAL_TOTALS_ONLY", [], quarters is None and not result["deMinimisExempt"] and not covered),
        ("FORM_2210_SAFE_HARBOR_MISSED", [] if quarters else [result["shortfallCents"]], missed),
        ("FORM_2210_PAYMENT_DATES_REQUIRED", [], quarters is not None and missed and penalty is None),
    ]
    return {"result": result, "warnings": [{"code": code, "cents": cents} for code, cents, shown in warnings if shown]}


def estimated_tax_penalty_sync_expected(case: dict):
    if case["kind"] == "scheduleAI":
        return _schedule_ai_expected(case)
    if case["kind"] == "scheduleAIReadiness":
        return _readiness_expected(case)
    if case["kind"] == "scheduleAIContext":
        return _context_expected(case)
    if case["kind"] == "dueDates":
        return _due_dates(case["taxYear"])
    if case["kind"] == "estimatedPayments":
        entry = case["input"] or {}
        timing, quarterly = entry.get("penaltyTiming"), entry.get("quarterlyEstimatedPaymentsCents")
        return sum(paid["amountCents"] for paid in timing["estimatedPayments"]) if timing else sum(quarterly) if quarterly else None
    return _evaluate(case)


def _schedule_ai_expected(case):
    detail, mode, status = case["input"]["scheduleAI"], case["mode"], case["status"]
    zeros = [IntVal(0)] * 4
    args = (
        list(map(IntVal, detail["periodAgiCents"])), zeros, IntVal(STANDARD_DEDUCTION[(2025, status)]), zeros, zeros,
    )
    rest = (
        list(map(IntVal, detail.get("periodNetSeEarningsCents", [0] * 4))),
        list(map(IntVal, detail.get("periodW2SocialSecurityWagesCents", [0] * 4))),
        IntVal(17_610_000), zeros, list(map(IntVal, detail.get("annualizedCreditsCents", [0] * 4))), mode,
    )
    flags = {"is_mfs": status == "mfs", "spouse_itemizes": case.get("context", {}).get("spouseItemizes", False)}
    initial = form_2210_schedule_ai_model(*args, zeros, *rest, **flags)
    tax = [IntVal(schedule_tax(scalar(row["line13"]), 2025, status, mode)) for row in initial]
    periods = [concrete_values(row) for row in form_2210_schedule_ai_model(*args, tax, *rest, **flags)]
    names = {
        1: "PeriodAgi", 3: "AnnualizedIncome", 4: "ItemizedDeductions", 6: "AnnualizedItemized",
        7: "StandardDeduction", 8: "LargerDeduction", 9: "QbiAndSchedule1A", 10: "TotalDeductions",
        11: "IncomeLessDeductions", 12: "Exemption", 13: "TaxableIncome", 14: "IncomeTax",
        15: "SelfEmploymentTax", 16: "OtherTaxes", 17: "TotalTax", 18: "Credits",
        19: "AnnualizedTax", 28: "NetSeEarnings", 29: "ProratedSsLimit", 30: "ActualSsWages",
        31: "RemainingSsLimit", 33: "AnnualizedSsTax", 35: "AnnualizedMedicareTax", 36: "AnnualizedSeTax",
    }
    lines = {f"line{number}{name}Cents": [row[f"line{number}"] for row in periods] for number, name in names.items()}
    return {"annualizedIncomeCents": lines["line3AnnualizedIncomeCents"], "annualizedTaxCents": lines["line19AnnualizedTaxCents"], "lines": lines}


def _readiness_expected(case):
    if not case["checkInstallments"]:
        return case["missing"]
    regular = _evaluate({**case, "input": {k: v for k, v in case["input"].items() if k != "scheduleAI"}})
    warnings = [*regular["warnings"], {"code": "FORM_2210_SCHEDULE_AI_COMPONENTS_REQUIRED", "cents": []}]
    return {"incomplete": True, "warnings": warnings, "installments": regular["result"]["installments"], "safeHarborMet": regular["result"]["safeHarborMet"]}


def _context_expected(case):
    summary, status = case["summary"], case["status"]
    itemized = summary["useItemized"]
    expected = {
        "spouseItemizes": status == "mfs", "standardDeductionCents": STANDARD_DEDUCTION[(2025, status)] if itemized else 2_075_000,
        "hasSsWages": bool(case["returnInput"]["w2s"]), "useItemized": itemized, "itemizedDeductionsCents": 4_000_000 if itemized else 0,
        "qbiDeductionCents": 0, "schedule1ADeductionsCents": 0, "preferentialIncomeCents": summary["netCapitalGainCents"],
        "seTaxCents": 0, "amtCents": 0, "niitCents": 0, "additionalMedicareTaxCents": 0, "otherTaxesCents": 0, "creditsCents": case["credits"],
    }
    return {"engine": expected, "pdf": expected}
