"""Certified replay rows for choosing itemized deductions, the standard deduction, and their downstream limits."""

from __future__ import annotations

from common import ROUNDING_MODES

RICH_A = {
    "stateAndLocalTaxesCents": 900_050, "niitAllocableStateTaxCents": 300_050, "realEstateTaxesCents": 400_050, "personalPropertyTaxesCents": 20_050, "medicalExpensesCents": 1_500_050,
    "charitableCashCents": 800_050, "charitableNonCashCents": 200_050, "mortgageInterestCents": 1_100_050, "mortgageInsurancePremiumsCents": 0, "gamblingLossesCents": 300_050,
    "otherTaxesCents": 70_050, "otherItemizedCents": 90_050, "charitableVolunteerMiles": 1_003,
}
MEDICAL_A = {
    "longTermCarePremiums": [
        {"owner": "primary", "premiumsPaidCents": 300_050, "qualifiedContract": True}, {"owner": "spouse", "premiumsPaidCents": 150_050, "qualifiedContract": True},
        {"owner": "primary", "premiumsPaidCents": 70_050, "qualifiedContract": False},
    ],
    "medicalHomeImprovements": [{"costCents": 900_050, "homeValueIncreaseCents": 250_050}],
}
HOME = {"interestCents": 250_050, "averageBalanceCents": 9_000_050, "hasSleepingSpace": True, "hasCookingFacilities": True, "hasToiletFacilities": True}
GIFTS = {"museumArtGift": {"fairMarketValueCents": 210_050}, "lifeInsuranceGift": {"fairMarketValueCents": 90_050, "costBasisCents": 60_050}, "conservationEasement": {"fairMarketValueCents": 330_050}}
LOSS = {"sectionAEvents": [], "sectionBEvents": [], "netQualifiedDisasterLossCents": 0, "line16RemainingPersonalLossCents": 0, "sectionBScheduleALine16LossCents": 0}
EVENT = [{"eventId": "synthetic"}]
TIPS = {"qualifiedTipsCents": 400_050, "qualifiedOvertimeCents": 200_050, "qualifiedAutoLoanInterestCents": 100_050, "nonItemizerCharitableCashCents": 80_050}


def _row(entry: dict | None = None, agi: int = 15_000_050, status: str = "single", year: int = 2025, **facts) -> dict:
    return {"input": entry or {}, "agi": agi, "status": status, "taxYear": year, **facts}


def _choice_rows() -> list[dict]:
    rows = [_row({}, status=status, year=year) for status in ("single", "mfj", "hoh", "mfs") for year in (2024, 2025, 2026)]
    rows += [_row({"itemizedDeductionsCents": cents, **extra}) for cents in (1_574_900, 1_575_000, 1_575_100, 3_000_050) for extra in ({}, {"electItemized": True}, {"electItemized": False}, {"spouseItemizes": True})]
    rows += [_row({"itemizedDeductionsCents": cents, "obbbDeductions": TIPS}, year=2026) for cents in (1_610_000, 1_690_000, 1_690_100, 2_000_000)]
    for forced in ({"spouseItemizes": True}, {"spouseItemizes": False}, {"spouseItemizes": True, "electItemized": True}, {"spouseItemizes": True, "electItemized": False}):
        base = {**forced, "obbbDeductions": TIPS}
        rows += [_row({**base, **extra}, 4_000_050, "mfs", 2026) for extra in (
            {}, {"itemizedDeductionsCents": 100}, {"scheduleA": {}}, {"scheduleA": {"otherItemizedCents": 100}}, {"scheduleA": {"medicalExpensesCents": 100}}, {"qualifiedDisasterLossCents": 100},
        )]
        rows += [_row(base, 4_000_050, "mfs", 2026, **facts) for facts in ({"investmentInterest": 100}, {"partnershipCharity": 90_000}, {"extras": {"irc1341DeductionCents": 100}})]
        rows += [_row(base, 4_000_050, "mfj", 2026), _row({**base, "itemizedDeductionsCents": 5_000}, 4_000_050, "mfs", 2026, investmentInterest=100)]
    rows += [_row({"spouseItemizes": True, "obbbDeductions": TIPS}, 100_000, "mfs", 2026, partnershipCharity=cents) for cents in (100, 400, 501, 600, 700)]
    forced = {"spouseItemizes": True, "obbbDeductions": TIPS}
    rows += [_row({**forced, "itemizedDeductionsCents": 1}, 4_000_050, "mfs", 2026), _row({**forced, "itemizedDeductionsCents": 49}, 4_000_050, "mfs", 2026, investmentInterest=1), _row(forced, 4_000_050, "mfs", 2026, extras={"irc1341DeductionCents": 1})]
    claimed = {"primaryClaimable": True}
    earned = ({}, {"w2Wages": 500_050}, {"w2Wages": 300_050, "scheduleC": 200_050}, {"w2Wages": 300_050, "scheduleF": 170_050}, {"w2Wages": 300_050, "halfSeTax": 40_050}, {"scheduleC": 400_050, "scheduleF": 100_050, "halfSeTax": 60_050})
    rows += [_row(claimed, **facts) for facts in earned]
    wages = {"w2s": [{"id": "w1", "employer": "Synthetic", "owner": "primary", "box1WagesCents": 700_050, "box2FedWithheldCents": 0}]}
    rows += [_row({**claimed, **wages}, **facts) for facts in ({}, {"w2Wages": 210_050}, {"w2Wages": 0})] + [
        _row({"spouseClaimable": True}, status="mfj", w2Wages=500_050),
        _row({"spouseClaimable": True, "spouseScheduleCNetProfitCents": 500_050}, status="mfj", scheduleC=500_000),
        _row({"primaryClaimable": True, "scheduleCOwner": "spouse"}, status="single", scheduleC=500_000),
    ]
    rows += [_row({"primaryAge": 70, "spouseAge": 66, "primaryBlind": True, **extra}, 9_000_050, status, year) for status in ("single", "mfj", "mfs") for year in (2024, 2025, 2026) for extra in ({}, {"itemizedDeductionsCents": 5_000_000})]
    rows += [_row({"obbbDeductions": TIPS, **extra}, year=year, partnershipCharity=k1) for year in (2024, 2025, 2026) for extra in ({}, {"itemizedDeductionsCents": 5_000_000}) for k1 in (0, 60_050)]
    return rows


def _schedule_a_rows() -> list[dict]:
    rows = [_row({"scheduleA": RICH_A, "gamblingWinningsCents": 250_050}, agi, status, year) for agi in (6_000_050, 15_000_050) for status in ("single", "mfj", "mfs") for year in (2024, 2025, 2026)]
    rows += [_row({"scheduleA": {**RICH_A, "stateAndLocalGeneralSalesTaxCents": 950_050}, "gamblingWinningsCents": 100_050, "formW2Gs": [{"id": "g1", "payer": "Synthetic", "box1GrossWinningsCents": cents}]}) for cents in (90_050, 900_050)]
    rows += [_row({"scheduleA": {**RICH_A, "gamblingLossesCents": 500_050}, "formW2Gs": [{"id": "g1", "payer": "Synthetic", "box1GrossWinningsCents": 480_050}]}, year=2026)]
    rows += [_row({"scheduleA": {**RICH_A, **MEDICAL_A}, "primaryAge": 72, "spouseAge": 55}, 6_000_050, "mfj", ltc=used) for used in (
        {}, {"seHealthLtcUsedPrimaryCents": 90_050}, {"seHealthLtcUsedSpouseCents": 60_050}, {"seHealthLtcUsedPrimaryCents": 90_050, "seHealthLtcUsedSpouseCents": 60_050},
        {"seHealthLtcUsedPrimaryCents": -90_050, "seHealthLtcUsedSpouseCents": -60_050}, {"seHealthLtcUsedPrimaryCents": 900_050}, {"seHealthLtcUsedPrimaryCents": 450_100}, {"seHealthLtcUsedPrimaryCents": 450_200},
    )]
    rows += [_row({"scheduleA": {**RICH_A, "secondHomeBoatOrRv": {**HOME, "hasToiletFacilities": toilet}}}) for toilet in (True, False)] + [_row({"scheduleA": {**RICH_A, "secondHomeBoatOrRv": {**HOME, "interestCents": 0, "averageBalanceCents": 0}}})]
    rows += [_row({"scheduleA": {**RICH_A, **GIFTS}}, year=year) for year in (2025, 2026)] + [_row({"scheduleA": {**RICH_A, "mortgageInsurancePremiumsCents": 120_050}}, 10_350_050, year=2026)]
    rows += [_row({"scheduleA": {"otherItemizedCents": 100}, "gamblingWinningsCents": 250_050}), _row({}, selfEmployedHealth=50_000), _row({"itemizedDeductionsCents": 100}, selfEmployedHealth=50_000)]
    rows += [_row({"scheduleA": RICH_A}, selfEmployedHealth=cents) for cents in (100, 700_050, 1_500_050, 9_000_000)] + [_row({"scheduleA": RICH_A}, 6_000_050, selfEmployedHealth=cents) for cents in (1, 100, 700_050)]
    extras = ("impairmentRelatedWorkExpensesCents", "irc1341DeductionCents", "excessEducatorExpensesCents")
    rows += [_row({"itemizedDeductionsCents": itemized}, extras={key: cents}) for key in extras for cents in (0, 1, 100, 2_000_050) for itemized in (0, 5_000)]
    rows += [_row({"itemizedDeductionsCents": itemized}, investmentInterest=cents) for cents in (1, 100, 2_000_050) for itemized in (0, 5_000, 3_000_000)] + [_row({"scheduleA": RICH_A}, investmentInterest=300_050, extras=dict.fromkeys(extras, 60_050))]
    rows += [_row({"scheduleA": {**RICH_A, "investmentInterest": {"expensesCents": 0}}}), *[_row({key: cents}) for key in ("investmentInterestExpenseCents", "priorYearInvestmentInterestCarryforwardCents") for cents in (0, 1)]]
    rows += [_row({"itemizedDeductionsCents": cents}, partnershipCharity=k1, year=year) for cents in (0, 2_000_000) for k1 in (1, 100, 700_050, 90_000_000) for year in (2025, 2026)] + [_row({"scheduleA": RICH_A}, partnershipCharity=100_050)]
    rows += [_row({"scheduleA": {"stateAndLocalTaxesCents": 300_050, "niitAllocableStateTaxCents": 300_050}, **elect}, status=status, year=2026, investmentInterest=700_050) for elect in ({}, {"electItemized": True}) for status in ("single", "mfs")]
    return rows


def _credit_certificate_rows() -> list[dict]:
    without, form = {key: cents for key, cents in RICH_A.items() if key != "mortgageInterestCents"}, {"mortgageInterestPaidCents": 900_050}
    rows = [_row({"scheduleA": a, "form8396": form, **state}, mcc=mcc) for a in (RICH_A, without, {}) for mcc in (-100, 0, 180_050, 900_050, 1_000_050) for state in ({}, {"state": "CA"})]
    rows += [_row({"scheduleA": {**without, "mortgageInterestCents": cents}, "form8396": {"mortgageInterestPaidCents": paid}}) for cents in (0, 1, 100) for paid in (0, 1, 100)] + [_row({"scheduleA": without})]
    rows += [_row({"scheduleA": without, "form8396": form, "partYearStates": [{"state": state, "residency": "part_year", "startDate": "2025-01-01", "endDate": "2025-06-30"}]}) for state in ("CA", "NY")]
    rows += [
        _row({"itemizedDeductionsCents": cents, **certificate}, mcc=mcc)
        for cents in (0, 1, 100, 150_050, 2_000_050) for mcc in (-100, 0, 1, 100, 180_050) for certificate in ({}, {"form8396": form}, {"form8396": {**form, "itemizedSubtotalIncludesMccReduction": True}})
    ]
    return rows


def _loss_rows() -> list[dict]:
    rows = [_row({"qualifiedDisasterLossCents": cents, **extra}) for cents in (0, 1, 100, 500_050) for extra in ({}, {"scheduleA": RICH_A}, {"itemizedDeductionsCents": 2_000_050})]
    amounts = {"netQualifiedDisasterLossCents": 600_050, "line16RemainingPersonalLossCents": 1_900_050, "sectionBScheduleALine16LossCents": 210_050}
    forms = [
        LOSS, {**LOSS, **amounts}, {**LOSS, **amounts, "sectionAEvents": EVENT}, {**LOSS, **amounts, "sectionBEvents": EVENT}, {**LOSS, "sectionAEvents": EVENT}, {**LOSS, "sectionAEvents": EVENT, "sectionBScheduleALine16LossCents": 100},
        {**LOSS, "sectionBScheduleALine16LossCents": 1}, {**LOSS, "line16RemainingPersonalLossCents": 1_500_006},
    ]
    entries = ({}, {"qualifiedDisasterLossCents": 40_050}, {"scheduleA": RICH_A}, {"itemizedDeductionsCents": 1_000_050}, {"itemizedDeductionsCents": 1}, {"spouseItemizes": True, "obbbDeductions": TIPS})
    rows += [_row(entry, status="mfs" if "spouseItemizes" in entry else "single", year=year, form4684=form, investmentInterest=interest) for form in forms for entry in entries for year in (2025, 2026) for interest in (0, 50_050)]
    return rows


def _section_68_rows() -> list[dict]:
    rows = [_row({"itemizedDeductionsCents": 5_000}, 64_060_019, year=2026), _row({"itemizedDeductionsCents": 5_000_000}, 70_622_243, year=2026)]
    rows += [_row({"itemizedDeductionsCents": 5_000_050}, agi, year=2026) for agi in (64_059_900, 64_060_000, 64_060_100, 64_062_000, 66_000_050, 70_000_050, 73_000_050, 90_000_050)]
    rows += [_row({"scheduleA": {**RICH_A, "otherItemizedCents": 4_000_050}, "gamblingWinningsCents": 250_050, **extra}, 95_000_050, status, 2026, investmentInterest=300_050) for status in ("single", "mfj", "mfs") for extra in ({}, {"obbbDeductions": TIPS}, {"primaryAge": 70})]
    rows += [_row({"scheduleA": {"mortgageInterestCents": 9_000_050, **a}}, 95_000_050, year=2026) for a in ({}, {"otherItemizedCents": 1}, {"otherItemizedCents": 100})]
    rows += [_row({"obbbDeductions": TIPS}, 95_000_050, year=2026), _row({}, 95_000_050, year=2026), _row({"itemizedDeductionsCents": 100}, 95_000_050, year=2026), _row({}, 95_000_050, year=2026, investmentInterest=5_000_050), _row({"itemizedDeductionsCents": 1}, 95_000_050, year=2026, investmentInterest=5_000_050)]
    rows += [_row({"itemizedDeductionsCents": cents}, 95_000_050, year=2026, mcc=cents, investmentInterest=5_000_050) for cents in (100, 5_000)]
    rows += [_row({"itemizedDeductionsCents": 1_650_050}, 95_000_050, year=2026), _row({"itemizedDeductionsCents": 1_710_000}, 95_000_050, year=2026)]
    return rows


def itemize_or_standard_sync_cases() -> list[dict]:
    rows = [*_choice_rows(), *_schedule_a_rows(), *_credit_certificate_rows(), *_loss_rows(), *_section_68_rows()]
    return [{**row, "mode": mode} for mode in ROUNDING_MODES for row in rows]
