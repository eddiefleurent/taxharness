"""Boundary replay rows for thresholds, omitted optional inputs, and netting lines that no earlier row reached.

Rows are inputs only: every expected value comes from the Z3 evaluator of the section that the row joins.
"""

from __future__ import annotations

from common import ROUNDING_MODES
from passthrough_cases import _loan, _s


def _eic(year: int, children: int, income: int, status: str = "single") -> dict:
    return {
        "year": year, "status": status, "mode": "wholeDollar", "qualifyingChildrenCount": children,
        "earnedIncomeCents": income, "agiCents": income, "investmentIncomeCents": 0, "combatPayCents": 0,
        "electNontaxableCombatPay": False, "allRequiredSsnsValidForEmployment": True,
        "meetsAgeAndResidencyRules": True, "mfsSeparatedSpouseException": False,
    }


def _eic_rows() -> list[dict]:
    band_edges = [(2022, 1, 2_260_000), (2023, 0, 995_000), (2023, 0, 990_000), (2024, 0, 995_000)]
    midpoints = [_eic(2023, 1, 3_464_050, "mfj")]
    return [_eic(year, children, income) for year, children, income in band_edges] + midpoints


def _minimum_tax_rows() -> list[dict]:
    return [{
        "year": 2022, "status": "hoh", "mode": "wholeDollar", "iso": 6_000_000, "pab": 0, "priorMtc": 0,
        "tiBeforeFloor": 14_000_000, "ti": 14_000_000, "ncg": 100, "deductionUsed": "standard", "deduction": 1_575_000,
        "saltCapped": 0, "ftc": 0, "taxAfterFtc": 2_000_000, "ctcOdc": 0,
        "amtForm1116Passive": {"foreignTaxPaidCents": 600_000, "foreignPassiveIncomeCents": 3_000_000, "worldwideGrossIncomeCents": 15_575_000,
                               "qdcg": {"foreignQdcgCents": 3_000_000, "worldwideNetCapitalGainCents": 3_000_000}},
    }]


def _hsa_rows() -> list[dict]:
    base = {"year": 2025, "status": "single", "coverage": "self", "direct": 0}
    death = [{"box1GrossDistributionCents": 10_000, "distributionCode": "4", "box4FmvOnDateOfDeathCents": 50_000}]
    returned = [{"box1GrossDistributionCents": 100_000, "distributionCode": "2", "timelyExcessContributionWithdrawalCents": 100_000}] * 2
    return [
        row for mode in ROUNDING_MODES for row in (
            {**base, "mode": mode, "distributions": death},
            {**base, "mode": mode, "employer": 600_000, "priorExcess": 50_000, "distributions": returned},
        )
    ]


def _passive_rental_rows() -> list[dict]:
    base = {"year": 2025, "status": "single", "mode": "cents", "additionalRental": 0, "royalties": 0, "adjustments": 0,
            "active": True, "livedApart": True, "priorNonActive": 0, "priorActive": True, "disposedAll": False}
    return [
        {**base, "rentalRaw": -2_500_000, "incomeBefore": 10_000_001, "priorSuspended": 0},
        {**base, "rentalRaw": -100_000, "incomeBefore": 5_000_000, "priorSuspended": 500_000, "halfSe": 0},
        {**base, "rentalRaw": -100_000, "incomeBefore": 5_000_000, "priorSuspended": 5_000_000, "halfSe": 0},
    ]


def _activity_rows() -> list[dict]:
    activity = {"currentIncomeOrLossCents": -3_000_000, "priorSuspendedLossCents": 0, "activeRentalParticipation": True, "disposedInFull": False}
    base = {"year": 2025, "status": "single", "adjustments": 0, "rePro": False, "livedApart": True, "additionalRental": 0,
            "portfolioRoyalties": 0, "halfSe": 0, "disposedAll": False, "activities": [activity]}
    rentals = {**base, "incomeBefore": 5_000_000, "omitActivities": True, "activities": []}
    rented = {"rentsReceivedCents": 100_000, "expensesCents": 0}
    return [
        *[{**base, "mode": mode, "incomeBefore": income} for mode in ROUNDING_MODES for income in (-2_000_000, 0)],
        *[{**rentals, "mode": mode, "properties": [{**rented, **use}]} for mode in ROUNDING_MODES
          for use in ({}, {"section162RentalBusiness": False}, {"section162RentalBusiness": True})],
    ]


def _stock_basis_rows() -> list[dict]:
    return [
        _s(1_000_000, 0, 0, 3_000_000, [(500_000, 0)], [_loan(2_500_001, 2_500_000, kind="open_account", held=False)], elect=True),
        _s(1_000_000, 0, 0, 3_000_000, [(500_000, 0)], [_loan(2_500_000, 2_500_000, kind="open_account", held=False)], elect=True),
        _s(1_000_000, 0, 0, 5_000_000, [(500_000, 0)], [_loan(3_000_000, 1_000_000), _loan(3_000_000, 2_000_000)], elect=True),
        _s(1_000_000, 0, 0, 200_000, [(500_000, 0)], [_loan(3_000_000, 1_000_000)], elect=True),
    ]


def _child_worksheet_rows() -> list[dict]:
    base = {"kind": "ws", "line1Cents": 1_000_000, "line2Cents": 200_000, "line3Cents": 0, "line5Cents": 730_000, "baseCents": 135_000,
            "secondThresholdCents": 270_000, "directlyConnectedCents": 0, "agiCents": 1_000_000, "worksheet3DeductionCents": 0}
    preferential = [(600_000, 600_000), (600_000, 100_000), (100_000, 600_000), (730_000, 1)]
    shares = [(100, 1, 3), (100, 2, 3), (3, 2, 5), (7, 1, 2), (-100, 50, 100), (100, -50, 100)]
    return [
        *[{**base, "mode": mode, "qualifiedDividendsCents": qd, "netCapitalGainCents": gain} for mode in ROUNDING_MODES for qd, gain in preferential],
        *[{"kind": "prorate", "mode": "cents", "noMath": True, "amountCents": amount, "numeratorCents": num, "denominatorCents": den}
          for amount, num, den in shares],
    ]


def _premium_credit_rows() -> list[dict]:
    base = {"year": 2025, "status": "single", "region": "contiguous", "familySize": 1, "agi": 3_000_000, "taxExemptInt": 0, "depMagi": 0, "mfsException": False}
    return [{**base, "mode": mode} for mode in ROUNDING_MODES]


def _waterfall_rows(tables: list[dict]) -> list[dict]:
    rows = []
    for table in tables:
        if table["year"] != 2025 or table["status"] not in ("single", "mfj"):
            continue
        joint = table["status"] == "mfj"
        base = {"year": 2025, "status": table["status"], "spouseWages": 0, "isoBargainElementCents": 0, "priorYearAmtCreditCents": 0,
                "dependentCareExpensesCents": 0, "educationStudents": [], "dependentOthers": 0, "adoptionCarryforwards": []}
        savers = {"saversContributionsCents": 200_000, **({"spouseSaversContributionsCents": 100_000} if joint else {})}
        ages = [(17, None), (18, None), (None, 17), (None, 18), (17, 17), (19, 19), (40, 17), (17, 40)] if joint else [(17, None), (18, None), (19, None)]
        for mode in ROUNDING_MODES:
            for primary, spouse in ages:
                known = {"primaryAge": primary, "spouseAge": spouse}
                rows.append({**base, **savers, **{key: age for key, age in known.items() if age is not None},
                             "mode": mode, "primaryWages": 4_500_000 if joint else 2_300_000})
            for age in (64, 65):
                rows.append({**base, "mode": mode, "primaryWages": 1_600_000, "isoBargainElementCents": 40_000_000, "primaryAge": age, "scheduleR": {}})
            for wages in (2_000_000, 2_500_000, 3_600_000, 4_500_000):
                rows.append({**base, "mode": mode, "primaryWages": wages, "dependentOthers": 2,
                             "form5695": {"heatPumpCostCents": 100_000, "insulationAndAirSealingCostCents": 50_000}})
    return rows


def _disability_rows() -> list[dict]:
    pension = {"disability": True, "isIra": False, "taxableCents": 120_050}
    spouse = {**pension, "owner": "spouse", "taxableCents": 80_025}
    earned = [
        {"kind": "earned", "mode": mode, "includesSpouseWages": joint, "rows": [pension, spouse], **({"filterOwner": owner} if owner else {})}
        for mode in ROUNDING_MODES for joint in (True, False) for owner in (None, "primary", "spouse")
    ]
    base = {"kind": "review", "includesSpouseWages": True, "owner": "spouse", "iraSepSimple": False, "isRothConversion": False,
            "startsWithS": False, "flagUndefined": True, "startsWith3": True, "grossCents": 1}
    changes = ({}, {"yearUnknown": True}, {"statusUnknown": True}, {"yearUnknown": True, "includesSpouseWages": False}, {"includesSpouseWages": False},
               {"includesSpouseWages": False, "owner": "primary"}, {"includesSpouseWages": False, "survivingSpouse": True}, {"grossCents": 0},
               {"iraSepSimple": True}, {"isRothConversion": True}, {"startsWithS": True}, {"startsWith3": False})
    return [*earned, *({**base, **change} for change in changes)]


def add_residual_boundary_rows(tables: list[dict], worksheets: dict, extra_forms: dict) -> None:
    worksheets["hsa"].extend(_hsa_rows())
    worksheets["form8582"].extend(_passive_rental_rows())
    extra_forms["form8582Activities"].extend(_activity_rows())
    extra_forms["eic"].extend(_eic_rows())
    extra_forms["form6251"].extend(_minimum_tax_rows())
    extra_forms["form7203"].extend(_stock_basis_rows())
    extra_forms["form8615Worksheet"].extend(_child_worksheet_rows())
    extra_forms["form8962"].extend(_premium_credit_rows())
    extra_forms["disabilityRetirement"].extend(_disability_rows())
    extra_forms["creditWaterfall"].extend(_waterfall_rows(tables))
