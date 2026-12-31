"""Certified replay rows for Form 2210 safe harbors, installments, due dates, and penalties."""

from __future__ import annotations

from common import ROUNDING_MODES

VALUES = {"totalTaxCents": 2_000_000, "additionalChildTaxCreditCents": 0, "excessSocialSecurityCreditCents": 0, "totalWithheldCents": 0, "estimatedPaymentsCents": 0}
PRIOR = {"priorYearTaxCents": 1_800_050, "priorYearAgiCents": 9_000_000}
FULL_RATE = [{"startDate": f"{day}", "annualRateBasisPoints": 10_000} for day in ("2025-01-01", "2025-04-01", "2025-07-01", "2025-10-01", "2026-01-01")]


def _row(entry: dict | None = None, values: dict | None = None, mode: str = "cents", status: str = "single", year: int = 2025, **extra) -> dict:
    return {"kind": "evaluate", "input": {**PRIOR, **(entry or {})}, "values": {**VALUES, **(values or {})}, "mode": mode, "status": status, "taxYear": year, **extra}


def _timing(payments: list[tuple[str, int]], as_of: str = "2026-04-15", **extra) -> dict:
    return {"penaltyTiming": {"estimatedPayments": [{"date": day, "amountCents": cents} for day, cents in payments], "asOfDate": as_of, **extra}}


def _safe_harbor_rows(mode: str) -> list[dict]:
    rows = [{**_row(mode=mode), "input": None}, {**_row(mode=mode), "input": {"letIrsCalculatePenalty": True}}]
    rows += [{**_row(mode=mode), "input": {"priorYearTaxCents": PRIOR["priorYearTaxCents"]}}]
    rows += [_row({"priorYearAgiCents": agi}, mode=mode, status=status) for agi in (7_500_000, 7_500_100, 15_000_000, 15_000_100, -100) for status in ("single", "mfs", "mfj")]
    rows += [
        _row({"priorYearFilingStatus": prior, **extra}, mode=mode, status=status)
        for prior in ("single", "mfj", "mfs") for status in ("single", "mfj")
        for extra in ({}, {"priorYearJointTaxAllocationRatio": 0.37}, {"priorYearSpouseSeparateTaxCents": 300_050}, {"priorYearTaxCents": 900_000})
    ]
    rows += [_row({"priorYearFilingStatus": "mfj"}, mode=mode, status="mfj", survivingSpouse=True), _row({"priorYearFilingStatus": "mfj", "priorYearTaxCents": 0, "priorYearSpouseSeparateTaxCents": 7_700}, mode=mode)]
    rows += [_row({"priorYearTaxCents": 2_000_000}, {"totalWithheldCents": paid, **extra}, mode) for paid in (1_799_900, 1_800_000, 1_899_900, 1_900_000, 1_900_100, 2_500_000) for extra in ({}, {"estimatedPaymentsCents": 100})]
    rows += [_row({"priorYearTaxCents": 1_000_000}, {"estimatedPaymentsCents": paid}, mode) for paid in (999_900, 1_000_000, 1_000_100, 1_800_000)]
    rows += [_row({"priorYearFilingStatus": "mfj", "priorYearTaxCents": cents}, {}, mode) for cents in (1_799_900, 1_800_000, 1_800_100)]
    credits = {"additionalChildTaxCreditCents": 150_000, "excessSocialSecurityCreditCents": 70_300, "totalWithheldCents": 400_000, "estimatedPaymentsCents": 210_000}
    rows += [_row({}, credits, mode), _row({}, {**credits, "otherRefundableCreditsCents": 90_000}, mode), _row({}, {**credits, "otherRefundableCreditsCents": 1_950_000}, mode)]
    rows += [_row({"letIrsCalculatePenalty": flag}, {}, mode) for flag in (True, False)]
    rows += [_row({}, {"totalTaxCents": total}, mode) for total in (99_900, 100_000, 0)]
    return rows


def _installment_rows(mode: str) -> list[dict]:
    even, late, rough = [450_000] * 4, [0, 0, 0, 1_800_000], [100_030, 100_040, 100_020, 99_960]
    withheld = {"totalWithheldCents": 400_100 if mode == "wholeDollar" else 400_050}
    rows = [_row({"quarterlyEstimatedPaymentsCents": paid}, {"estimatedPaymentsCents": sum(paid), **extra}, mode) for paid in (even, late, [450_000, 450_000, 449_900, 450_100]) for extra in ({}, withheld, {"excessSocialSecurityCreditCents": 100_100})]
    rows += [_row({"quarterlyWithholdingCents": rough}, {**withheld, **extra}, mode) for extra in ({}, {"excessSocialSecurityCreditCents": 70_300}, {"estimatedPaymentsCents": 100}, {"totalWithheldCents": 500_000})]
    rows += [_row({"quarterlyWithholdingCents": rough}, {**withheld, "estimatedPaymentsCents": 1}, mode)]
    rows += [_row({"quarterlyWithholdingCents": detail}, {"totalWithheldCents": 1_800_000, "estimatedPaymentsCents": 100}, mode) for detail in ([0, 0, 0, 1_800_000], [1_800_000, 0, 0, 0])]
    rows += [_row({"quarterlyWithholdingCents": [900_000, 0, 0, 900_100]}, {"totalWithheldCents": 1_800_100}, mode), _row({"quarterlyWithholdingCents": [0, 0, 0, 0]}, {}, mode)]
    rows += [_row({"annualizedTaxCents": taxes}, extra, mode) for taxes in ([0, 0, 0, 2_000_000], [400_030, 900_070, 5_000_000, 5_000_000], [2_000_000, 100, 100, 9_000_000]) for extra in ({}, withheld, {"estimatedPaymentsCents": 100})]
    rows += [_row({"quarterlyEstimatedPaymentsCents": even, "annualizedTaxCents": [500_000, 800_000, 1_500_000, 2_000_000], "quarterlyWithholdingCents": rough}, {**withheld, "estimatedPaymentsCents": 1_800_000}, mode)]
    incomes = [2_000_050, 5_000_050, 9_000_050, 14_000_050]
    rows += [_row({"quarterlyAnnualizedIncomeCents": incomes}, {}, mode, status, year) for status in ("single", "mfj", "hoh", "mfs") for year in (2025, 2026)]
    rows += [_row({"quarterlyAnnualizedIncomeCents": short}, {}, mode) for short in ([], [2_000_050, 5_000_050, 9_000_050], [100, 100, 100, 100], [393_700, 0, 0, 0], [400_000, 700_000, 1_100_000, 1_600_000])]
    return rows


def _rounding_tie_rows() -> list[dict]:
    """Penalties exactly on, and one unit below, the half-cent rounding boundary in 365- and 366-day years."""
    rows = []
    for year, prior in ((2023, 1_461_460), (2024, 1_465_464), (2025, 1_461_460)):
        dues = [f"{year}-04-15", f"{year}-06-16", f"{year}-09-15", f"{year + 1}-01-15"]
        timing = _timing([], f"{year}-04-16", installmentDueDates=dues, ratePeriods=[{"startDate": f"{year}-01-01", "annualRateBasisPoints": 5_000}])
        rows.append(_row({**timing, "priorYearTaxCents": prior}, year=year))
    periods = [{"startDate": "2023-01-01", "annualRateBasisPoints": 296}, {"startDate": "2024-01-01", "annualRateBasisPoints": 847}]
    rows.append(_row({**_timing([], "2024-01-02", installmentDueDates=["2023-12-31"] * 4, ratePeriods=periods), "priorYearTaxCents": 206_389}, year=2023))
    return rows


def _penalty_rows(mode: str) -> list[dict]:
    paid = [("2025-04-10", 200_050), ("2025-04-15", 100_000), ("2025-04-16", 90_000), ("2025-06-16", 150_000), ("2025-06-17", 120_000), ("2025-12-31", 300_000), ("2026-01-15", 200_000), ("2026-02-20", 100_000)]
    rows = [_row(_timing(paid, as_of), {"totalWithheldCents": 200_000, "estimatedPaymentsCents": 1_260_100}, mode) for as_of in ("2025-04-15", "2025-04-16", "2025-07-01", "2025-12-31", "2026-01-01", "2026-03-01", "2026-04-15", "2026-06-01")]
    rows += [_row(_timing([], f"{year + 1}-04-15"), {"totalTaxCents": 40_000_000}, mode, "single", year) for year in range(2022, 2027)]
    table = {"2030": [100, 300, 700, 1_500], "2031": [3_100, 1, 1, 1]}
    rows += [_row(_timing([], "2031-04-15"), {"totalTaxCents": 40_000_000}, mode, "single", 2030, rateTable=rates) for rates in (table, {"2030": table["2030"]})]
    rows += [_row(_timing([], "2023-04-15", installmentDueDates=["2022-02-01", "2022-06-15", "2022-09-15", "2023-01-17"]), {"totalTaxCents": 40_000_000}, mode, year=2022)]
    custom = {"installmentDueDates": ["2025-04-20", "2025-06-20", "2025-09-20", "2026-01-20"], "ratePeriods": [{"startDate": "2025-05-01", "annualRateBasisPoints": 900}, {"startDate": "2025-11-11", "annualRateBasisPoints": 333}]}
    rows += [_row(_timing([], **custom), {}, mode), _row(_timing([("2025-01-02", 100)], ratePeriods=FULL_RATE), {}, mode), _row(_timing([("2025-01-02", 100), ("2025-05-05", 0)], ratePeriods=FULL_RATE), {"totalTaxCents": 140_000}, mode)]
    rows += [_row(_timing([("2025-04-15", 2_000_000)]), {"estimatedPaymentsCents": 2_000_000}, mode), _row(_timing([("2025-04-15", 9_000_000)], ratePeriods=FULL_RATE), {"totalTaxCents": 9_000_000, "estimatedPaymentsCents": 100}, mode)]
    rows += [_row(_timing([]), {"totalTaxCents": 99_900}, mode), _row({**_timing([]), "quarterlyWithholdingCents": [300_000, 0, 0, 100_000]}, {"totalWithheldCents": 400_000}, mode)]
    rows += [_row({**_timing(paid), "quarterlyEstimatedPaymentsCents": [1, 2, 3, 4], "annualizedTaxCents": [500_000, 800_000, 1_500_000, 2_000_000]}, {"estimatedPaymentsCents": 1_260_100}, mode)]
    return rows


def estimated_tax_penalty_sync_cases() -> list[dict]:
    rows = [{"kind": "dueDates", "taxYear": year} for year in range(2015, 2045)]
    payments = _timing([("2025-04-10", 200_050), ("2025-09-01", 7)])
    rows += [{"kind": "estimatedPayments", "input": entry} for entry in (None, PRIOR, payments, {"quarterlyEstimatedPaymentsCents": [5, 6, 7, 9]}, {**payments, "quarterlyEstimatedPaymentsCents": [5, 6, 7, 9]}, _timing([]))]
    rows += _rounding_tie_rows() + _schedule_ai_rows() + _context_rows()
    for mode in ROUNDING_MODES:
        rows += [*_safe_harbor_rows(mode), *_installment_rows(mode), *_penalty_rows(mode)]
    return rows


def _schedule_ai_rows() -> list[dict]:
    zero = [0] * 4
    earnings = [1_000_000, 2_000_000, 3_000_000, 4_000_000]
    wages = [4_000_000, 5_000_000, 12_000_000, 14_000_000]
    rows = []
    for status, spouse, se, ss in (
        ("single", False, earnings, wages),
        ("mfs", True, earnings, zero),
        ("mfs", False, [0, 0, 0, 39_999], zero),
        ("single", False, [10_000, 0, 0, 40_000], zero),
    ):
        detail = {"periodAgiCents": [0, 1_000_000, 4_000_000, 10_000_000], "periodNetSeEarningsCents": se, "periodW2SocialSecurityWagesCents": ss}
        rows.append(_row({"scheduleAI": detail}, status=status, kind="scheduleAI", context={"spouseItemizes": spouse}))
    rows.append(_row({"scheduleAI": {"periodAgiCents": zero, "annualizedCreditsCents": earnings}}, kind="scheduleAI"))

    def readiness(context, detail, missing, **entry):
        return _row({"quarterlyEstimatedPaymentsCents": zero, "scheduleAI": detail, **entry}, {"scheduleAIContext": context},
                    kind="scheduleAIReadiness", missing=missing, checkInstallments=missing)

    agi = {"periodAgiCents": zero}
    rows.extend([
        readiness({}, agi, False),
        readiness({"useItemized": True}, agi, False),
        readiness({"useItemized": True, "itemizedDeductionsCents": 1}, agi, True),
        readiness({"hasSsWages": True}, {**agi, "periodNetSeEarningsCents": earnings}, True),
        readiness({"hasSsWages": True}, {**agi, "periodNetSeEarningsCents": earnings, "periodW2SocialSecurityWagesCents": wages}, False),
        readiness({}, {"qbiDeductionCents": earnings}, True),
        readiness({}, {"qbiDeductionCents": earnings}, False, annualizedTaxCents=zero),
        readiness({"seTaxCents": 1}, agi, False, annualizedTaxCents=zero),
        readiness({"preferentialIncomeCents": 1}, {**agi, "qualifiedDividendsCents": earnings}, False),
    ])
    for key in ("qbiDeductionCents", "schedule1ADeductionsCents", "preferentialIncomeCents", "seTaxCents", "amtCents",
                "niitCents", "additionalMedicareTaxCents", "otherTaxesCents", "creditsCents"):
        rows.append(readiness({key: 1}, agi, True))
    for key in ("unrecapturedSection1250GainCents", "rate28GainCents"):
        rows.append(readiness({key: 1}, {**agi, "netCapitalGainCents": earnings}, True))
        rows.append(readiness({key: 1}, {**agi, key: earnings}, True))
        rows.append(readiness({key: 1}, {**agi, "netCapitalGainCents": earnings, key: earnings}, False))
    return rows


def _context_rows() -> list[dict]:
    rows = []
    for status, itemized, gain, credits, owner in (
        ("single", False, 0, 0, "primary"), ("mfj", True, 500_000, 100, None), ("mfs", True, -100, 0, None),
    ):
        deduction = 4_000_000 if itemized else 2_075_000
        pref = 500_000 if status == "mfj" else 0
        annual = {"wagesCents": 0, "scheduleCNetProfitCents": 0, "deductibleHalfSeTaxCents": 0, "deductionCents": deduction,
                  "qbiDeductionCents": 0, "obbbDeductionsCents": 0, "scheduleD": {"allowableCapitalGainLossCents": gain},
                  "seTaxCents": 0, "amtCents": 0, "niitCents": 0, "additionalMedicareTaxCents": 0}
        summary = {**annual, **VALUES, "useItemized": itemized, "netCapitalGainCents": pref, "otherTaxesCents": 0,
                   "finalIncomeTaxCents": 200, "excessAptcRepaymentCents": 0, "federalIncomeTaxAfterCreditsCents": 200 - credits,
                   "otherRefundableCreditsCents": 0}
        federal = {**annual, "deductionUsed": "itemized" if itemized else "standard", "qualifiedDividendsCents": 0,
                   "taxEvaluatedPreferentialWorksheet": itemized}
        w2s = [{"id": "w", "owner": owner, "employer": "Company", "box1WagesCents": 100, "box2FedWithheldCents": 0, "box3SsWagesCents": 100}] if owner else []
        data = {"taxYear": 2025, "filingStatus": status, "spouseItemizes": status == "mfs", "w2s": w2s}
        rows.append(_row(kind="scheduleAIContext", status=status, returnInput=data, summary=summary, federal=federal, credits=credits))
    return rows
