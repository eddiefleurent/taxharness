"""Synthetic Schedule A inputs at the residence, gift, insurance and surtax deduction limits."""

from __future__ import annotations

from common import ROUNDING_MODES

ENTERED = dict.fromkeys((
    "stateAndLocalTaxesCents", "medicalExpensesCents", "charitableCashCents", "charitableNonCashCents", "mortgageInterestCents", "otherItemizedCents",
), 0)
HOME = {
    "interestCents": 500_050, "averageBalanceCents": 10_000_000, "hasSleepingSpace": True, "hasCookingFacilities": True, "hasToiletFacilities": True,
    "rentedDuringYear": False, "rentalDays": 0, "personalUseDays": 0,
}


def row(given, *, agi=10_000_000, year=2025, status="single", mode="cents"):
    return {"kind": "return", "year": year, "status": status, "mode": mode, "agi": agi, "input": {**ENTERED, **given}}


def boat(**facts):
    return {"mortgageInterestCents": 100_000, "secondHomeBoatOrRv": {**HOME, **facts}}


def residence_rows():
    rows = [row(boat(), mode=mode) for mode in ROUNDING_MODES] + [row({"mortgageInterestCents": 100_000})]
    rows += [row(boat(**{missing: False})) for missing in ("hasSleepingSpace", "hasCookingFacilities", "hasToiletFacilities")]
    rows += [
        row(boat(rentalDays=rental, personalUseDays=personal, rentedDuringYear=rented))
        for rented in (True, False)
        for rental, personal in ((0, 0), (0, 14), (0, 15), (1, 0), (1, 14), (1, 15), (10, 14), (149, 15), (150, 15), (151, 15), (160, 16), (159, 16), (200, 21), (200, 20))
    ]
    return rows


def gift_rows():
    def policy(value, basis):
        return {"charityIsOwnerAndBeneficiary": True, "fairMarketValueCents": value, "costBasisCents": basis}

    gifts = [(1_000_000, 1_000_000, 6_000_000), (0, 1_000_000, 6_000_000), (3_000_050, 2_000_050, 1_000_050), (6_000_000, 0, 1_000_000), (0, 4_000_000, 0), (0, 0, 40_050), (0, 0, 9_000_000), (2_000_000, 3_500_000, 500_000)]
    return [
        row({"charitableCashCents": cash, "charitableNonCashCents": noncash, "lifeInsuranceGift": policy(insurance, insurance + 700)}, year=year, mode=mode)
        for mode in ROUNDING_MODES for year in (2025, 2026) for cash, noncash, insurance in gifts
    ]


def insurance_rows():
    premiums = {"mortgageInterestCents": 1_000_000, "mortgageInsurancePremiumsCents": 100_050}
    rows = [row(premiums, agi=agi, year=2026, mode=mode) for mode in ROUNDING_MODES for agi in (10_000_000, 10_000_001, 10_100_000, 10_100_001, 10_500_000, 10_900_000, 10_900_001)]
    rows += [row(premiums, agi=agi, year=2026, status="mfs") for agi in (5_000_000, 5_250_000, 5_450_001)]
    return [*rows, row(premiums)]


def unspecified_income_rows():
    given = {"stateAndLocalTaxesCents": 500_000, "mortgageInterestCents": 1_000_000, "gamblingLossesCents": 100_000}
    high = {"mortgageInterestCents": 3_700_000}
    return [row(given, year=year, status=status) for year in (2025, 2026) for status in ("single", "mfj", "mfs")] + [row(high, agi=90_000_000, year=year) for year in (2025, 2026)]


def surtax_rows():
    amounts = [(100_000, 200_000), (1, 0), (0, 1), (0, -100), (-100, 0), (100_000, 0), (0, 100_000), (33_333, 66_668), (100_050, 200_049), (0, 0)]
    return [
        {"kind": "surtax", "year": year, "status": "single", "mode": mode, "interest": interest, "stateTax": state_tax, "itemized": itemized}
        for mode in ROUNDING_MODES for year in (2025, 2026) for interest, state_tax in amounts for itemized in (-50_000, 0, 1, 50_000, 150_000, 300_000, 900_000)
    ]


def itemized_limits_sync_cases():
    return [*residence_rows(), *gift_rows(), *insurance_rows(), *unspecified_income_rows(), *surtax_rows()]
