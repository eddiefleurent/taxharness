"""Synthetic investment income, K-1, rental, wage and tip facts around the IRC 1411 and 3101(b)(2) thresholds."""

from __future__ import annotations

from common import ROUNDING_MODES

STATUSES = (("single", False), ("hoh", False), ("mfj", False), ("mfj", True), ("mfs", False))
LIMITS = {"single": 20_000_000, "hoh": 20_000_000, "mfj": 25_000_000, "mfs": 12_500_000}
INPUT = {"form4797Section1231GainCents": 0, "priorNonrecapturedSection1231LossCents": 0, "niitAdditionalModificationsCents": 0}
VALUES = {"agiCents": 90_000_000, "taxableInterestCents": 0, "ordinaryDividendsCents": 0, "allowableCapitalGainLossCents": 0, "scheduleEOrdinaryIncomeCents": 0}
RETURN = {
    **VALUES, "agiCents": 0, "taxableIncomeBeforeFloorCents": 0, "incomeTaxCents": 0, "foreignTaxCreditCents": 0, "seNetEarningsCents": 0,
}


def row(kind, given=None, values=None, *, year=2025, status="single", mode="cents", surviving=False):
    base = {"investment": VALUES, "scheduleTwo": RETURN}[kind]
    return {
        "kind": kind, "year": year, "status": status, "mode": mode, "survivingSpouse": surviving,
        "input": {**INPUT, **(given or {})}, "values": {**base, **(values or {})},
    }


def partner(income=0, loss=0, expensed=0, gain=0, trading=False):
    given = {"nonpassiveIncomeCents": income, "nonpassiveLossCents": loss, "section179Cents": expensed, "tradingFinancialInstrumentsOrCommodities": trading}
    return given if gain is None else {**given, "nonpassiveSection1231GainCents": gain}


def threshold_rows():
    income = {"taxableInterestCents": 500_050, "ordinaryDividendsCents": 300_049}
    rows = [
        row("investment", {}, {**income, "agiCents": LIMITS[status] + over}, status=status, surviving=surviving, mode=mode, year=year)
        for mode in ROUNDING_MODES for status, surviving in STATUSES for over in (-1, 0, 100_050, 900_000) for year in (2025, 2026)
    ]
    abroad = {"foreignEarnedIncomeExclusionCents": 9_000_050, "foreignHousingExclusionCents": 1_000_049, "disallowedDeductionsCents": 500_050}
    rows += [row("investment", {"form2555": abroad}, {**income, "agiCents": 10_000_000 + agi}, mode=mode) for mode in ROUNDING_MODES for agi in (0, 400_000, 600_000)]
    return [*rows, row("investment"), row("investment", {"niitAdditionalModificationsCents": 100_050}, income), row("investment", {"niitAdditionalModificationsCents": 900_050}, income)]


def business_rows():
    held = {"taxableInterestCents": 2_000_000, "scheduleEOrdinaryIncomeCents": 700_000, "allowableCapitalGainLossCents": 400_000}
    partners = [
        [partner(500_050, 100_049, 30_051)], [partner(500_050, 100_049, 30_051, trading=True)], [partner(100_000, gain=None)],
        [partner(gain=200_050), partner(gain=100_050, trading=True)], [partner(gain=200_050), partner(300_000, gain=300_050)], [partner(gain=-100)], [partner(gain=1)],
    ]
    rows = [
        row("investment", {"k1s": k1s, "form4797Section1231GainCents": business, "priorNonrecapturedSection1231LossCents": prior}, {**held, "allowableCapitalGainLossCents": gain}, mode=mode)
        for mode in ROUNDING_MODES for k1s in partners
        for business, prior, gain in ((0, 0, 400_000), (350_050, 0, 400_000), (350_050, 100_050, 400_000), (350_050, 0, 100_000), (350_050, 0, -300_000), (-50, 0, 0), (350_050, 0, 0))
    ]
    kinds = ("schedule_e_property", "passive_activity", "k1", "oil_gas_working_interest")
    flags = ({}, {"section162RentalBusiness": True}, {"niitRealEstateSafeHarbor": True}, {"selfRentalRecharacterization": True})
    for kind in kinds:
        for flag in flags:
            for net, nonpassive in ((50_000, True), (-50_000, True), (50_000, False), (0, True), (1, True)):
                sources = {"scheduleEProperties": [{}, flag], "passiveActivities": [flag, {}] if flag and kind != "passive_activity" else [{}, flag]}
                activity = {"sourceKind": kind, "sourceIndex": 1, "treatedAsNonPassive": nonpassive, "netScheduleECents": net}
                rows.append(row("investment", sources, {**held, "form8582": {"activities": [activity]}}))
    safe = {"niitRealEstateSafeHarbor": True}
    listed = [{"sourceKind": kind, "treatedAsNonPassive": True, "netScheduleECents": 10 ** power} for power, kind in enumerate((*kinds[:2], *kinds), 2)]
    rows.append(row("investment", {"scheduleEProperties": [safe] * 6, "passiveActivities": [safe] * 6}, {**held, "form8582": {"activities": listed}}))
    return rows


def other_income_rows():
    miscs = [{"box8SubstitutePaymentsCents": 10_050}, {"box8SubstitutePaymentsCents": 700, "subjectToSeTax": True}, {"box8SubstitutePaymentsCents": 90_050, "owner": "spouse"}]
    rows = [row("investment", {"form1099Miscs": miscs}, status=status, surviving=surviving, mode=mode) for mode in ROUNDING_MODES for status, surviving in STATUSES]
    trades = ({"traderMtm": {"netOrdinaryGainLossCents": 5_050}}, {"traderMtmNetOrdinaryGainLossCents": -5_050}, {"traderMtmNetOrdinaryGainLossCents": 0, "traderMtm": {"netOrdinaryGainLossCents": 5_050}})
    rows += [row("investment", {"form1099Miscs": miscs}, {**trade, "taxableInterestCents": 100_000}, mode=mode) for mode in ROUNDING_MODES for trade in trades]
    entered = {"taxableInterestCents": 5_000_000, "investmentInterestCents": 100_050, "niitAllocableStateTaxCents": 200_049}
    itemized = (None, 0, -50_000, 1, 150_000, 300_098, 300_099, 900_000)
    rows += [
        row("investment", {}, {**entered, **({} if left is None else {"itemizedAfterSection68Cents": left})}, year=year, mode=mode)
        for mode in ROUNDING_MODES for year in (2025, 2026) for left in itemized
    ]
    single = ({"investmentInterestCents": 1}, {"niitAllocableStateTaxCents": 1}, {"investmentInterestCents": -100, "niitAllocableStateTaxCents": 700}, {"investmentInterestCents": 700, "niitAllocableStateTaxCents": -100}, {})
    return rows + [row("investment", {}, {"taxableInterestCents": 10_000, "itemizedAfterSection68Cents": left, **given}, year=2026) for given in single for left in (0, 1, 500)]


def job(wages, owner="primary", *, railroad=0, withheld=0, codes=(), name="w"):
    return {
        "id": f"{name}-{owner}", "owner": owner, "employer": "Synthetic", "box1WagesCents": wages, "box2FedWithheldCents": 0, "box3SsWagesCents": min(wages, 17_610_000),
        "box5MedicareWagesCents": wages, "box6MedicareWithheldCents": withheld, "rrtaCompensationCents": railroad,
        "box12": [{"code": code, "amountCents": cents} for code, cents in codes],
    }


def tips(cents):
    return {"form4137": {"owner": "primary", "cashTipsReceivedCents": cents}}


def misclassified(cents):
    return {"form8919": {"owner": "primary", "reasonCode": "G", "totalWagesCents": cents}}


def medicare_rows():
    limit = LIMITS["single"]
    pay = [
        ({}, limit + 55), ({"w2s": [job(limit)]}, 56), (tips(1), limit), (tips(1), limit + 55), (tips(100_050), 0), ({**tips(100_050), "w2s": [job(limit)]}, 0),
        ({**tips(100_050), "w2s": [job(limit)]}, 56), ({**tips(100_050), "w2s": [job(limit - 100_050)]}, 56), ({**tips(100_050), "w2s": [job(limit - 50_000)]}, 90_050),
        ({**tips(100_050), "w2s": [job(limit - 900_000)]}, 90_050), ({**tips(100_050), "w2s": [job(limit - 900_000)]}, 1_000_050),
        (misclassified(1), limit + 56), (misclassified(300_050), limit), ({**misclassified(300_050), **tips(200_050), "w2s": [job(limit - 400_000)]}, 40_050),
        ({**misclassified(300_050), **tips(200_050), "w2s": [job(17_500_000)]}, 0), ({"w2s": [job(limit + 1_000, railroad=limit + 2_000, withheld=300_050)]}, 0),
        ({**tips(50), "w2s": [job(limit + 1_000, railroad=limit + 2_050, withheld=200_050)]}, 56), ({**tips(0)}, limit + 56), ({**misclassified(0)}, limit + 56),
    ]
    return [row("scheduleTwo", given, {"seNetEarningsCents": earned}, mode=mode) for mode in ROUNDING_MODES for given, earned in pay]


def other_tax_rows():
    codes = (("A", 50_050), ("B", 3_049), ("M", 700), ("N", 70), ("D", 900_000))
    both = {"w2s": [job(1_000, codes=codes), job(1_000, "spouse", codes=(("A", 500),))]}
    rows = [row("scheduleTwo", both, status=status, mode=mode) for mode in ROUNDING_MODES for status in ("single", "mfj", "mfs")]
    household = {"scheduleH": {"federalIncomeTaxWithheldCents": 40_050}}
    education = {"form1099Qs": [{"box1GrossDistributionCents": 100_000, "box2EarningsCents": 30_050, "box3BasisCents": 69_950}]}
    everything = {**both, **household, **education, **tips(10_050), **misclassified(20_050)}
    rows += [row("scheduleTwo", given, status="mfj", mode=mode) for mode in ROUNDING_MODES for given in ({}, household, education, everything)]
    credits = [
        {"incomeTaxCents": 100_000, "foreignTaxCreditCents": 10_050}, {"incomeTaxCents": 5_000, "foreignTaxCreditCents": 10_050}, {"foreignTaxCreditCents": 10_050},
        {"incomeTaxCents": 100_000, "foreignTaxCreditCents": 10_050, "preScheduleJIncomeTaxCents": 140_000}, {"incomeTaxCents": 100_000, "preScheduleJIncomeTaxCents": 0},
    ]
    rows += [row("scheduleTwo", {}, values) for values in credits]
    general = {"foreignGeneralIncomeCents": 0}
    rows += [
        row("scheduleTwo", general, {"taxableIncomeBeforeFloorCents": income, **({} if senior is None else {"seniorDeductionCents": senior})})
        for income in (0, 500_000, -100) for senior in (None, 0, 600_000)
    ]
    abroad = {"foreignEarnedIncomeExclusionCents": 4_000_050, "foreignHousingExclusionCents": 100_050, "disallowedDeductionsCents": 50_000}
    rows += [row("scheduleTwo", {"foreignGeneralIncomeCents": 6_000_050, "form2555": abroad}, {"agiCents": 5_000_000}, mode=mode) for mode in ROUNDING_MODES]
    rows += [
        row(
            "scheduleTwo",
            {"foreignGeneralIncomeCents": 5_000_000},
            {
                "form1116Gross": {"grossIncomeCents": 20_000_000, "businessDeductionsCents": 0, "netOnlySources": []},
                "form1116Itemized": {
                    "mortgageInterestCents": 3_200_000,
                    "investmentInterestCents": 0,
                    "regularMortgageInterestCents": 3_000_000,
                    "regularInvestmentInterestCents": 0,
                },
            },
            mode=mode,
        )
        for mode in ROUNDING_MODES
    ]
    trading = {"agiCents": 90_000_000, "taxableInterestCents": 100_000}
    return [*rows, row("scheduleTwo", {}, {**trading, "traderMtm": {"netOrdinaryGainLossCents": 5_000}}), row("scheduleTwo", {}, trading)]


def annuity_and_4797_rows():
    annuities = [
        {"box1GrossDistributionCents": 5_000_050, "box2aTaxableAmountCents": 4_000_050, "box7DistributionCode": "D", "iraSepSimple": False},
        {"box1GrossDistributionCents": 1_000_000, "box7DistributionCode": "7D", "iraSepSimple": False, "owner": "spouse"},
        {"box1GrossDistributionCents": 2_000_000, "box7DistributionCode": "1D", "iraSepSimple": True},
        {"box1GrossDistributionCents": 3_000_000, "box7DistributionCode": "7", "iraSepSimple": False},
        {"box1GrossDistributionCents": 400_000, "iraSepSimple": False},
    ]
    rows = [
        row("investment", {"form1099Rs": annuities}, {"taxableInterestCents": 100_000}, status=status, surviving=surviving, mode=mode)
        for mode in ROUNDING_MODES for status, surviving in STATUSES
    ]
    rows += [
        row("investment", {}, {"taxableInterestCents": 10_000_000, "form4797OrdinaryLossCents": -5_000_000}, mode=mode)
        for mode in ROUNDING_MODES
    ]
    rows += [
        row(
            "investment",
            {},
            {"taxableInterestCents": 10_000_000, "form4797OrdinaryLossCents": 5_000_000, "traderMtmNetOrdinaryGainLossCents": 10_000_000},
            mode=mode,
        )
        for mode in ROUNDING_MODES
    ]
    active_loss_k1 = [{**partner(), "nonpassiveSection1231LossCents": 5_000_000}]
    active_gain_k1 = [partner(gain=3_500_000)]
    active_partial_k1 = [partner(gain=3_000_000)]
    rows += [
        row(
            "investment",
            {"k1s": active_loss_k1, "form4797Section1231GainCents": -5_000_000},
            {"taxableInterestCents": 10_000_000, "form4797OrdinaryLossCents": -5_000_000},
            mode=mode,
        )
        for mode in ROUNDING_MODES
    ]
    rows += [
        row(
            "investment",
            {"form4797Section1231GainCents": -5_000_000},
            {"taxableInterestCents": 10_000_000, "form4797OrdinaryLossCents": -5_000_000},
            mode=mode,
        )
        for mode in ROUNDING_MODES
    ]
    rows += [
        row(
            "investment",
            {"k1s": active_loss_k1, "form4797Section1231GainCents": 1_000_000},
            {"taxableInterestCents": 10_000_000, "form4797OrdinaryLossCents": 0},
            mode=mode,
        )
        for mode in ROUNDING_MODES
    ]
    rows += [
        row(
            "investment",
            {"k1s": active_gain_k1, "form4797Section1231GainCents": 3_500_000, "priorNonrecapturedSection1231LossCents": 1_000_000},
            {"taxableInterestCents": 10_000_000, "allowableCapitalGainLossCents": 2_500_000, "form4797OrdinaryLossCents": 1_000_000},
            mode=mode,
        )
        for mode in ROUNDING_MODES
    ]
    rows += [
        row(
            "investment",
            {"k1s": active_partial_k1, "form4797Section1231GainCents": 4_000_000, "priorNonrecapturedSection1231LossCents": 1_500_000},
            {"taxableInterestCents": 10_000_000, "allowableCapitalGainLossCents": 2_500_000, "form4797OrdinaryLossCents": 1_500_000},
            mode=mode,
        )
        for mode in ROUNDING_MODES
    ]
    limit = LIMITS["single"]
    rows += [
        row("scheduleTwo", {}, {"agiCents": limit + over, "taxableInterestCents": 100_000, "form4797OrdinaryLossCents": direct})
        for over, direct in ((0, 1), (1, 1), (1, -1), (1, 0), (100_000, 0))
    ]
    return rows


def surtax_lines_sync_cases():
    return [*threshold_rows(), *business_rows(), *other_income_rows(), *annuity_and_4797_rows(), *medicare_rows(), *other_tax_rows()]
