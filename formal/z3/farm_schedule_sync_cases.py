"""Certified Bun-sync cases for src/tax/farm-schedule.ts."""

from __future__ import annotations

from common import ROUNDING_MODES

CASH_FIELDS = (
    "livestockResaleSalesCents", "livestockResaleCostCents", "raisedProductsSalesCents", "cooperativeDistributionsCents", "agProgramPaymentsCents", "otherFarmIncomeCents",
)
EXPENSE_FIELDS = ("conservationExpensesCents", "priorConservationCarryforwardCents", "otherFarmExpensesCents")
ACCRUAL_FIELDS = (
    "salesCents", "cooperativeDistributionsTaxableCents", "agProgramPaymentsTaxableCents", "cccLoansElectionCents", "cccLoansForfeitedTaxableCents",
    "cropInsuranceProceedsCents", "customHireIncomeCents", "otherIncomeCents", "beginningInventoryCents", "costOfPurchasesCents", "endingInventoryCents",
)
BASE_FIELDS = ("TaxableIncome", "Tax", "NetCapitalGain", "UnrecapturedSection1250Gain", "Rate28Gain")


def _farm(mode: str = "cents", joint: bool = False, accrual: dict | None = None, method: str = "cash", **extra) -> dict:
    entry = {"owner": "primary", "accountingMethod": method, "materialParticipation": True, "allInvestmentAtRisk": False, **dict.fromkeys((*CASH_FIELDS, *EXPENSE_FIELDS), 0), **extra}
    if accrual is not None:
        entry["accrualPartIII"] = {**dict.fromkeys(ACCRUAL_FIELDS, 0), **accrual}
    return {"kind": "scheduleF", "input": entry, "joint": joint, "mode": mode}


def _schedule_f_cases() -> list[dict]:
    cash = {key: 1_000_037 + 311_051 * index for index, key in enumerate(CASH_FIELDS)}
    accrual = {key: 1_200_049 + 173_051 * index for index, key in enumerate(ACCRUAL_FIELDS)}
    totals = {"cooperativeDistributionsTotalCents": 7_000_051, "agProgramPaymentsTotalCents": 8_000_049, "cccLoansForfeitedCents": 9_000_050}
    rows = [{**_farm(), "input": None}, _farm(), _farm(accrual={}, method="accrual"), _farm(method="accrual"), _farm(accrual={}, method="accrual", **cash)]
    rows += [_farm(**{key: 1}) for key in (*CASH_FIELDS, *EXPENSE_FIELDS)]
    rows += [_farm(accrual={key: 1}, method="accrual") for key in ACCRUAL_FIELDS]
    rows += [_farm(owner=owner, joint=joint, raisedProductsSalesCents=5_000) for owner in ("primary", "spouse") for joint in (True, False)]
    for mode in ROUNDING_MODES:
        rows += [
            _farm(mode, **cash, conservationExpensesCents=entered, priorConservationCarryforwardCents=prior, otherFarmExpensesCents=400_051)
            for entered, prior in ((0, 0), (500_051, 0), (0, 700_049), (1_500_000, 1_500_051), (90_000_000, 5))
        ]
        rows += [
            _farm(mode, accrual=accrual, method="accrual", **cash, conservationExpensesCents=300_000), _farm(mode, accrual={**accrual, **totals}, method="accrual", conservationExpensesCents=80_000_000),
            _farm(mode, accrual=accrual, method="cash", **cash), _farm(mode, accrual={"costOfPurchasesCents": 600_000}, method="accrual", conservationExpensesCents=5_000),
            _farm(mode, principalCropOrActivity=" Corn ", activityCode=" 111100 ", raisedProductsSalesCents=100), _farm(mode, principalCropOrActivity="  ", activityCode="", raisedProductsSalesCents=100),
            _farm(mode, livestockResaleSalesCents=100_000, livestockResaleCostCents=300_000, conservationExpensesCents=900),
        ]
    return rows + [_farm(raisedProductsSalesCents=400, conservationExpensesCents=101), _farm(raisedProductsSalesCents=400, conservationExpensesCents=100)]


def _averaging(
    elected: int, taxable: int, bases, year: int = 2025, status: str = "single", mode: str = "cents", gain: int = 0, s1250: int = 0,
    gains: tuple[int, int, int] | None = None, statuses: tuple = (None, None, None), **extra,
) -> dict:
    entry = {"electedFarmIncomeCents": elected, "electedCapitalGainCents": gain, "electedUnrecapturedSection1250GainCents": s1250}
    for index, (base, base_status) in enumerate(zip(bases, statuses, strict=True), start=1):
        entry |= {f"baseYear{index}{key}Cents": value for key, value in zip(BASE_FIELDS, (*base, 0, 0, 0, 0)[:5], strict=True)}
        entry |= {f"baseYear{index}FilingStatus": base_status} if base_status else {}
    current = dict(zip(("netCapitalGainCents", "unrecapturedSection1250GainCents", "rate28GainCents"), gains, strict=True)) if gains else None
    if current is not None and "preferential" in extra:
        current["preferentialCapGainCents"] = extra.pop("preferential")
    return {
        "kind": "scheduleJ", "input": entry, "taxable": taxable, "regular": 4_000_000, "taxYear": year, "paramsYear": max(2022, min(year, 2026)),
        "status": status, "mode": mode, "gains": current, **extra,
    }


def _schedule_j_cases() -> list[dict]:
    plain = ((3_000_050, 350_049), (4_500_000, 500_000), (-900_000, 0))
    gainful = ((9_000_050, 900_000, 2_000_051, 700_049, 600_000), (30_000_000, 6_000_000, 5_000_000, 4_000_000, 3_000_000), (2_000_000, 100_000, 300_000, 900_000, 5_000))
    empty = ((0, 0), (0, 0), (0, 0))
    rows = [
        {**_averaging(1, 1, empty), "input": None}, _averaging(0, 5_000_000, plain), _averaging(1, 5_000_000, plain), _averaging(5_000_000, 0, plain),
        _averaging(5_000_000, -10, plain), _averaging(5_000_000, 1, plain), _averaging(100, 5_000_000, plain, gain=50),
        _averaging(300, 5_000_000, ((-101, 0), (-100, 0), (-99, 0))), _averaging(3_000, 5_000_000, ((900_000_000, 0), (0, 0), (0, 900_000_000))),
    ]
    rows += [
        _averaging(311, 18_557_507, ((1_039_117, 0, 1), (744_874, 0, 1), (991_342, 0, 1)), gain=387, s1250=254, gains=(339, 254, 0)),
        _averaging(668, 9_755_528, ((2_040_560, 0), (1_406_786, 0), (1_805_079, 0)), gain=362, s1250=188, gains=(362, 362, 47)),
        _averaging(458, 12_320_319, ((808_292, 0), (2_458_628, 0, 1), (1_631_740, 0)), gains=(0, 0, 0)),
        _averaging(123, 12_916_436, ((2_632_821, 0, 1), (836_894, 0), (808_550, 0, 1)), gain=107, s1250=220, gains=(110, 59, 0)),
        _averaging(1, 13_202_107, ((2_517_715, 0), (355_046, 0), (1_738_263, 0, 1)), gain=256, s1250=226, gains=(0, 0, 0)),
    ]
    for mode in ROUNDING_MODES:
        rows += [_averaging(6_000_050, 21_000_075, plain, year, mode=mode) for year in range(2020, 2031)]
        rows += [_averaging(6_000_050, 21_000_075, gainful, 2023, status, mode, gain=2_000_000, gains=(7_000_000, 2_000_000, 1_000_000)) for status in ("single", "mfj", "mfs", "hoh")]
        rows += [_averaging(9_000_000, 40_000_000, gainful, 2024, "mfj", mode, statuses=("single", None, "hoh"), gain=gain, s1250=s1250, gains=gains) for gain, s1250, gains in (
            (3_000_051, 0, (8_000_000, 3_000_000, 2_000_000)), (3_000_051, 1_500_049, (8_000_000, 3_000_000, 2_000_000)), (7_000_000, 0, (8_000_000, 3_000_000, 2_000_000)),
            (20_000_000, 0, (12_000_000, 3_000_000, 2_000_000)), (3_000_000, 5_000_000, (4_000_000, 9_000_000, 2_000_000)), (3_000_000, 900_000, (-5, 40_000, 20_000)),
            (3_000_000, 900_000, (4_000_000, -5, -7)), (1_000_000, 0, (4_000_000, 0, 9_000_000)), (0, 0, (4_000_000, 1_000_000, 0)), (0, 50, (4_000_000, 1_000_000, 0)),
        )]
        rows += [_averaging(9_000_000, 40_000_000, gainful, 2024, mode=mode, gain=3_000_000, gains=(8_000_000, 0, 0), preferential=cap) for cap in (0, 1_000_000, 5_000_000)]
        rows += [_averaging(6_000_050, 21_000_075, plain, mode=mode, regularOverAveraged=extra) for extra in (-1, 0, 1, 500_000)]
    return rows


def farm_schedule_sync_cases() -> list[dict]:
    return [*_schedule_f_cases(), *_schedule_j_cases()]
