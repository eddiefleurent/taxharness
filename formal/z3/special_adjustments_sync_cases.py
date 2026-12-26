"""Synthetic Form 2106, Form 3903, legal-fee, educator and section 501(c)(18) rows at statutory boundaries."""

from __future__ import annotations

from common import ROUNDING_MODES

EXPENSES = {
    "vehicleExpensesCents": 0, "parkingAndTollsCents": 0, "travelExpensesCents": 0, "otherBusinessExpensesCents": 0,
    "mealsExpensesCents": 0, "employerReimbursementsCents": 0, "mealsReimbursementsCents": 0,
    "performingArtistMinEmployerWagesCents": 0, "performingArtistGrossIncomeCents": 0, "livedApartAllYear": False,
}
ACTUAL = {
    "gasOilRepairsInsuranceCents": 0, "vehicleRentalsCents": 0, "inclusionAmountCents": 0, "employerProvidedVehicleValueCents": 0, "depreciationCents": 0,
}
ARTIST = {
    "category": "performing_artist", "performingArtistEmployerCount": 2, "performingArtistMinEmployerWagesCents": 20_000,
    "performingArtistGrossIncomeCents": 1_000_000, "travelExpensesCents": 200_000,
}
ALL_EXPENSES = {
    "vehicleExpensesCents": 70_051, "parkingAndTollsCents": 10_149, "travelExpensesCents": 20_250, "otherBusinessExpensesCents": 30_350,
    "mealsExpensesCents": 40_333, "employerReimbursementsCents": 5_050, "mealsReimbursementsCents": 10_049,
}
STATUSES = (("single", False), ("hoh", False), ("mfj", False), ("mfj", True), ("mfs", False))


def row(kind, given=None, *, year=2025, status="single", mode="cents", surviving=False, agi=1_000_000, **extra):
    base = {"kind": kind, "year": year, "status": status, "mode": mode, "survivingSpouse": surviving, "agi": agi, **extra}
    return base if given is None else {**base, "input": given}


def expense_form(category="reservist", **fields):
    miles = {"reservistMilesFromHome": 150} if category == "reservist" else {}
    return {"category": category, "owner": "primary", **EXPENSES, **miles, **fields}


def vehicle(method, business, total, **fields):
    return {
        "datePlacedInService": "2022-03-15", "method": method, "totalMiles": total, "businessMiles": business, "commutingMiles": 0,
        "averageDailyCommutingMiles": 0, **(ACTUAL if method == "actual" else {}), **fields,
    }


def substantiated(*vehicles, **fields):
    flags = {"availableForPersonalUseOffDuty": True, "anotherVehicleAvailableForPersonalUse": False, "hasEvidenceToSupportDeduction": True}
    return {**flags, "vehicles": list(vehicles), **fields}


def vehicle_rows():
    mileage = [
        [vehicle("standard_mileage", 1_200, 1_000, commutingMiles=200, averageDailyCommutingMiles=5, businessMilesSecondHalf2022=400)],
        [vehicle("standard_mileage", 100, 100)],
        [vehicle("standard_mileage", 100, 100, businessMilesSecondHalf2022=second) for second in (0, 1)],
        [vehicle("standard_mileage", 100, 100, businessMilesSecondHalf2022=second) for second in (99, 100)],
        [vehicle("standard_mileage", 100, 300, commutingMiles=50, businessMilesSecondHalf2022=101)],
        [vehicle("standard_mileage", 1, 1), vehicle("standard_mileage", 0, 100, commutingMiles=10)],
        [vehicle("standard_mileage", 7, 9, commutingMiles=1), vehicle("standard_mileage", 1_333, 7_001, commutingMiles=2_000)],
    ]
    costs = {
        "gasOilRepairsInsuranceCents": 100_049, "vehicleRentalsCents": 20_250, "inclusionAmountCents": 3_333,
        "employerProvidedVehicleValueCents": 10_150, "depreciationCents": 50_051,
    }
    actual = [
        [vehicle("actual", 500, 1_000, commutingMiles=100, averageDailyCommutingMiles=2, **costs)],
        [vehicle("actual", 500, 1_000, **{**costs, "inclusionAmountCents": 30_000})],
        [vehicle("actual", 500, 1_000, **{**costs, "inclusionAmountCents": 20_250})],
        [vehicle("actual", 0, 100, gasOilRepairsInsuranceCents=10_000), vehicle("actual", 1, 1, gasOilRepairsInsuranceCents=100, depreciationCents=1)],
        [vehicle("actual", 1, 3, gasOilRepairsInsuranceCents=100), vehicle("standard_mileage", 200, 300)],
        [vehicle("actual", 100, 100, vehicleRentalsCents=1)],
    ]
    rows = [
        row("form2106", expense_form(travelExpensesCents=10_000, vehicleExpenses=substantiated(*vehicles)), year=year, mode=mode)
        for mode in ROUNDING_MODES
        for vehicles in (*mileage, *actual)
        for year in ((2022, 2023, 2024, 2025, 2026) if vehicles in mileage else (2025,))
    ]
    return rows + [
        row("form2106", expense_form(vehicleExpensesCents=900, vehicleExpenses=substantiated(*mileage[1], evidenceIsWritten=written)))
        for written in (True, False)
    ]


def reservist_rows():
    rows = [row("form2106"), row("form2106", expense_form()), row("form2106", expense_form(reservistMilesFromHome=50, employerReimbursementsCents=500))]
    for mode in ROUNDING_MODES:
        for category in ("reservist", "performing_artist", "impairment_related"):
            rows.append(row("form2106", expense_form(category, **ALL_EXPENSES), mode=mode))
            rows.append(row("form2106", expense_form(category, **{**ALL_EXPENSES, "employerReimbursementsCents": 900_000}), mode=mode))
            rows.append(row("form2106", expense_form(category, **{**ALL_EXPENSES, "mealsReimbursementsCents": 900_000}, occupation="  Crew  "), mode=mode))
    for category in ("reservist", "performing_artist", "impairment_related"):
        for travel, reimbursed in ((1, 0), (100, 100), (100, 99)):
            miles = {"reservistMilesFromHome": 50} if category == "reservist" else {}
            rows.append(row("form2106", expense_form(category, travelExpensesCents=travel, employerReimbursementsCents=reimbursed, occupation="   ", **miles)))
        rows.append(row("form2106", expense_form(category, mealsExpensesCents=1)))
    rows += [row("form2106", expense_form(travelExpensesCents=50_000, reservistMilesFromHome=miles)) for miles in (0, 1, 99, 100, 101)]
    unreported = expense_form(travelExpensesCents=50_000)
    unreported.pop("reservistMilesFromHome")
    return [*rows, row("form2106", unreported), row("form2106", {**expense_form(travelExpensesCents=50_000), "owner": "spouse"}, status="mfj")]


def artist_rows():
    artist = expense_form(**ARTIST)
    rows = [
        row("form2106", {**artist, "livedApartAllYear": apart}, status=status, surviving=surviving)
        for status, surviving in STATUSES
        for apart in (True, False)
    ]
    rows += [row("form2106", artist, agi=agi) for agi in (1_599_999, 1_600_000, 1_600_001)]
    rows += [row("form2106", {**artist, "performingArtistEmployerCount": count}) for count in (0, 1, 2, 3)]
    rows += [row("form2106", {**artist, "performingArtistMinEmployerWagesCents": wages}) for wages in (0, 19_999, 20_000, 20_001)]
    rows += [
        row("form2106", {**artist, "travelExpensesCents": travel, "performingArtistGrossIncomeCents": gross}, mode=mode)
        for mode, travel, gross in (
            ("cents", 100_000, 1_000_000), ("cents", 100_001, 1_000_000), ("cents", 99_999, 1_000_000), ("cents", 2, 15), ("cents", 1, 15),
            ("cents", 1, 10), ("cents", 1, 9), ("cents", 1, 1), ("cents", 1, 0), ("cents", 100_000, 0), ("cents", 100_000, 900_001), ("cents", 100_000, 1_090_000),
            ("wholeDollar", 150_100, 1_500_500), ("wholeDollar", 150_000, 1_500_500), ("wholeDollar", 150_100, 1_501_000), ("wholeDollar", 100_049, 1_000_000),
        )
    ]
    unreported = {key: value for key, value in artist.items() if key != "performingArtistEmployerCount"}
    return [*rows, row("form2106", unreported)]


def moving_and_legal_rows():
    moving = ("householdGoodsCents", "travelAndLodgingCents", "employerReimbursementsCents")
    legal = ("discriminationLegalFeesCents", "discriminationTaxableAwardCents", "whistleblowerLegalFeesCents", "whistleblowerTaxableAwardCents")
    rows = [row("form3903"), row("legalFees")]
    for mode in ROUNDING_MODES:
        rows += [
            row("form3903", {"activeDutyMilitaryOrder": active, **dict(zip(moving, amounts, strict=True))}, mode=mode)
            for active in (True, False)
            for amounts in ((0, 0, 0), (0, 0, 10_000), (1, 0, 0), (0, 1, 0), (100_050, 50_049, 20_051), (100_000, 50_000, 200_000), (100_000, 50_000, 150_000))
        ]
        rows += [
            row("legalFees", dict(zip(legal, amounts, strict=True)), mode=mode)
            for amounts in (
                (0, 100, 0, 100), (0, 0, 0, 0), (100, 100, 0, 0), (0, 0, 100, 100), (1, 0, 0, 0), (0, 0, 1, 0), (100_050, 60_049, 80_051, 50_050),
                (50_000, 50_000, 40_000, 40_000), (50_001, 50_000, 40_000, 40_000), (50_000, 50_000, 40_001, 40_000), (30_000, 90_000, 20_000, 70_000),
            )
        ]
    return rows


def educator_rows():
    keys = ("primaryEligibleEducator", "primaryExpensesCents", "spouseEligibleEducator", "spouseExpensesCents")
    amounts = ((True, 50_050, True, 60_049), (False, 50_000, True, 60_000), (True, 50_000, False, 60_000), (True, 35_000, True, 35_000), (True, 35_001, True, 0), (True, 0, True, 35_001))
    rows = [
        row("educator", dict(zip(keys, values, strict=True)), year=2026, status=status, surviving=surviving, mode=mode)
        for mode in ROUNDING_MODES
        for status, surviving in STATUSES
        for values in amounts
    ]
    rows += [row("educator", dict(zip(keys, amounts[0], strict=True)), year=year, status="mfj") for year in (2022, 2024, 2025)]
    return [*rows, row("educator", year=2026), row("educator")]


def w2(wages, contributed, owner="primary", employer="Local 1", code="H"):
    return {"owner": owner, "employer": employer, "box1WagesCents": wages, "box12": [{"code": code, "amountCents": contributed}] if contributed else []}


def combined_rows():
    everything = {
        "form2106": expense_form(travelExpensesCents=10_000),
        "form3903": {"activeDutyMilitaryOrder": True, "householdGoodsCents": 200_000, "travelAndLodgingCents": 0, "employerReimbursementsCents": 0},
        "legalFeeAdjustments": {
            "discriminationLegalFeesCents": 3_000_000, "discriminationTaxableAwardCents": 9_000_000,
            "whistleblowerLegalFeesCents": 50_000_000, "whistleblowerTaxableAwardCents": 40_000_000,
        },
        "educatorExpenses": {"primaryEligibleEducator": True, "primaryExpensesCents": 50_000, "spouseEligibleEducator": True, "spouseExpensesCents": 40_000},
        "w2s": [w2(5_000_000, 800_000)],
    }
    refused = {
        **everything, "form2106": expense_form(travelExpensesCents=10_000, reservistMilesFromHome=10),
        "form3903": {**everything["form3903"], "activeDutyMilitaryOrder": False},
    }
    impaired = {"form2106": expense_form("impairment_related", otherBusinessExpensesCents=25_000)}
    earners = [
        [], [w2(5_000_000, 0)], [w2(5_000_000, 100_000)], [w2(5_000_000, 700_000)], [w2(5_000_000, 700_001)], [w2(100_002, 90_000)], [w2(400_000, 100_000)],
        [w2(5_000_000, 100_050)], [w2(5_000_000, 100_000, code="D")], [w2(5_000_000, 500_000), w2(5_000_000, 500_000, "spouse")],
        [w2(100_000, 40_000), w2(300_000, 40_000, employer=" local 1 ")], [w2(100_000, 40_000), w2(300_000, 40_000, employer="Local 2")],
    ]
    rows = [row("combined", given, year=year, status="mfj", mode=mode) for given in (everything, refused, impaired) for year in (2025, 2026) for mode in ROUNDING_MODES]
    rows += [row("combined", {"w2s": w2s}, status=status, mode=mode) for w2s in earners for status in ("single", "mfj") for mode in ROUNDING_MODES]
    excess = {"primary": {"section501c18dExcessCents": 60_000}, "spouse": {}}
    rows += [row("combined", {"w2s": [w2(5_000_000, contributed)]}, deferrals=excess) for contributed in (50_000, 60_000, 100_000, 900_000)]
    return [*rows, row("combined", {})]


def special_adjustments_sync_cases():
    return [*vehicle_rows(), *reservist_rows(), *artist_rows(), *moving_and_legal_rows(), *educator_rows(), *combined_rows()]
