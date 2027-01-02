"""Boundary replay rows that pin TS-side operator mutants in Forms 8889, 6251, 8582 and the credit waterfall.

Rows are inputs only: every expected value comes from the existing Z3 evaluators (`hsa_case_model`,
`form_6251_expected`, `form_8582_activities_expected`, `worksheet_expected("form8582")`,
`credit_waterfall_expected`) and is compared with the live engine in `bun_sync.py`.
"""

from __future__ import annotations

from common import HSA_LIMITS, ROUNDING_MODES
from form_6251 import AMT_PARAMS

_BASE_KEYS = ("year", "status", "mode")
_SINGLE_AND_JOINT = ("single", "mfj")


def _dist(gross: int = 0, **extra) -> dict:
    return {"box1GrossDistributionCents": gross, **extra}


def _hsa_specs(joint: bool) -> list[dict]:
    limit = HSA_LIMITS[2025][0]
    over = limit + 80_000
    specs = [
        {"coverage": "self", "direct": 50_000, "distributions": [_dist(0)]},
        {"coverage": "self", "direct": 50_000, "distributions": [_dist(0, distributionCode="4")]},
        {"coverage": "self", "direct": 50_000, "distributions": [_dist(100_000, distributionCode="5")]},
        {"coverage": "self", "direct": over, "distributions": [_dist(100_000, rolloverCents=20_000, box2EarningsOnExcessCents=30_000, timelyExcessContributionWithdrawalCents=200_000)]},
        {"coverage": "self", "direct": over, "distributions": [_dist(100_000, rolloverCents=20_000, box2EarningsOnExcessCents=85_000)]},
        {"coverage": "self", "direct": over, "distributions": [_dist(80_000, timelyExcessContributionWithdrawalCents=80_000), _dist(50_000, timelyExcessContributionWithdrawalCents=50_000)]},
        {"coverage": "self", "direct": 50_000, "distributions": [_dist(100_000, distributionCode="3"), _dist(100_000, distributionCode="4", box4FmvOnDateOfDeathCents=60_000)]},
        {"coverage": "self", "direct": 50_000, "distributions": [_dist(10_000, distributionCode="3")] * 8},
        {"coverage": "self", "direct": 50_000, "distributions": [_dist(100_000, distributionCode="6")]},
        {"coverage": "self", "direct": 50_000, "distributions": [_dist(100_000, accountType="archerMsa"), _dist(70_000, accountType="maMsa"), _dist(30_000)]},
        {"coverage": "self", "employer": limit - 1_000, "direct": 0, "distributions": [_dist(0)]},
        {"coverage": "self", "employer": limit + 90_000, "direct": 60_000,
         "distributions": [_dist(150_000, timelyExcessContributionWithdrawalCents=150_000)]},
        {"coverage": "self", "employer": limit + 90_000, "direct": 60_000,
         "distributions": [_dist(100_000, timelyExcessContributionWithdrawalCents=100_000), _dist(60_000, timelyExcessContributionWithdrawalCents=60_000)]},
        {"noHsa": True, "distributions": []},
        {"noHsa": True, "employer": 1, "distributions": []},
        {"noHsa": True, "employer": 70_000, "distributions": []},
        {"noHsa": True, "spouseEmployer": 1, "distributions": []},
        {"noHsa": True, "spouseEmployer": 70_000, "distributions": []},
        {"noHsa": True, "employer": 70_000, "distributions": [_dist(100_000, qualifiedMedicalExpensesCents=40_000)]},
        {"noHsa": True, "spouseEmployer": 70_000, "distributions": [_dist(100_000)], "spouseDistributions": [_dist(90_000)]},
        {"noHsa": True, "spouseEmployer": 70_000, "distributions": [], "spouseDistributions": [_dist(90_000)]},
        {"noHsa": True, "spouseEmployer": 70_000, "distributions": [], "spouseDistributions": [_dist(90_000, distributionCode="6")]},
        {"noHsa": True, "distributions": [_dist(0)], "spouseDistributions": [_dist(0), _dist(0)]},
        {"coverage": "self", "months": 0, "lastMonth": True, "direct": 50_000},
        {"coverage": "self", "primaryAge": 64, "distributions": [_dist(100_000)]},
        {"coverage": "self", "primaryAge": 65, "distributions": [_dist(100_000)]},
        {"coverage": "self", "primaryAge": 65, "distributions": [_dist(100_000, distributionCode="5")]},
        {"noHsa": True, "primaryAge65OrOlder": True, "distributions": [_dist(100_000)]},
        {"priorExcess": 50_000, "value": 40_000, "lastMonthFailure": 20_000, "qhfdFailure": 10_000, "primaryCatchup": True, "lastMonth": True},
        {"direct": 50_000, "months": 12, "primaryCatchup": True},
    ]
    if joint:
        specs += [
            {"coverage": "family", "spouseCoverage": "family", "months": 0, "spouseMonths": 6, "direct": 50_000, "spouseDirect": 50_000},
            {"coverage": "family", "spouseCoverage": "family", "months": 6, "spouseMonths": 0, "direct": 50_000, "spouseDirect": 50_000},
            {"coverage": "family", "spouseCoverage": "family", "months": 6, "spouseMonths": 1, "direct": 300_000, "spouseDirect": 300_000},
            {"coverage": "family", "spouseCoverage": "family", "months": 1, "spouseMonths": 6, "agreed": 100_000, "direct": 300_000, "spouseDirect": 300_000},
            {"coverage": "family", "spouseCoverage": "family", "months": 12, "spouseMonths": 6, "agreed": 0, "direct": 300_000, "spouseDirect": 300_000},
            {"coverage": "family", "spouseCoverage": "family", "months": 6, "spouseMonths": 12, "agreed": 0, "direct": 300_000, "spouseDirect": 300_000},
            {"coverage": "self", "direct": 50_000, "spouseDistributions": [_dist(100_000)]},
            {"coverage": "self", "direct": 50_000, "spouseDistributions": [_dist(100_000), _dist(20_000)]},
            {"coverage": "self", "direct": 50_000, "spouseLastMonthFailure": 1},
            {"coverage": "self", "direct": 50_000, "spouseQhfdFailure": 1},
            {"coverage": "self", "direct": 50_000, "spouseLastMonthFailure": 5_000},
            {"coverage": "self", "direct": 50_000, "spouseQhfdFailure": 5_000},
            {"coverage": "self", "direct": 50_000, "spouseEmployer": 1},
            {"coverage": "self", "direct": 50_000, "spouseDirect": 1},
            {"coverage": "self", "direct": 50_000, "spousePriorExcess": 1},
            {"coverage": "self", "direct": 50_000, "spouseEmployer": 80_000},
            {"coverage": "self", "direct": 50_000, "spouseDirect": 80_000},
            {"coverage": "self", "direct": 50_000, "spousePriorExcess": 80_000},
            {"coverage": "self", "direct": 50_000, "spouseCatchup": True},
            {"coverage": "family", "direct": 600_000},
            {"coverage": "family", "direct": 600_000, "spousePriorExcess": 1},
            {"coverage": "family", "spouseCoverage": "family", "months": 12, "spouseMonths": 12, "direct": 300_000, "spouseDirect": 300_000},
            {"coverage": "family", "spouseCoverage": "family", "months": 7, "spouseMonths": 12, "direct": 300_000, "spouseDirect": 300_000},
            {"coverage": "family", "spouseCoverage": "family", "months": 12, "spouseMonths": 7, "direct": 300_000, "spouseDirect": 300_000},
            {"coverage": "self", "primaryAge": 65, "spouseAge": 64, "distributions": [_dist(100_000)], "spouseDistributions": [_dist(80_000)]},
            {"coverage": "self", "primaryAge": 64, "spouseAge": 65, "distributions": [_dist(100_000)], "spouseDistributions": [_dist(80_000)]},
            {"noHsa": True, "primaryAge65OrOlder": False, "spouseAge65OrOlder": True, "distributions": [_dist(100_000)], "spouseDistributions": [_dist(80_000)]},
            {"spouseCoverage": "family", "spouseDirect": 500_000, "spouseMonths": 12, "primaryCatchup": True, "priorExcess": 30_000},
            {"spouseCoverage": "self", "spouseDirect": 300_000, "spouseCatchup": True, "months": 12, "lastMonth": True},
            {"direct": 0, "spouseDirect": 0},
            {"spouseDirect": 1},
            {"spouseDirect": 50_000},
            {"coverage": "family", "spouseCoverage": "none", "direct": 600_000, "spouseDirect": 50_000, "spousePriorExcess": 30_000},
            {"coverage": "family", "spouseCoverage": "none", "direct": 600_000, "spousePriorExcess": 50_000},
        ]
    return specs


def _hsa_rows() -> list[dict]:
    return [
        {"year": 2025, "status": status, "mode": mode, **spec}
        for status in _SINGLE_AND_JOINT
        for mode in ROUNDING_MODES
        for spec in _hsa_specs(status == "mfj")
        if mode == "cents" or 1 not in spec.values()
    ]


def _activity(cur: int, prior: int = 0, active: bool = True, **extra) -> dict:
    return {"currentIncomeOrLossCents": cur, "priorSuspendedLossCents": prior, "activeRentalParticipation": active,
            "disposedInFull": False, **extra}


def _property(**fields) -> dict:
    return {"rentsReceivedCents": 0, "expensesCents": 0, **fields}


def _k1(name: str = "K-1 entity", **fields) -> dict:
    return {"entityName": name, **fields}


_HUGE = 9_007_199_254_740_000


def _activity_specs() -> list[dict]:
    mid = 12_000_000
    base = {"incomeBefore": mid, "adjustments": 0, "rePro": False, "livedApart": True, "additionalRental": 0,
            "portfolioRoyalties": 0, "halfSe": 0, "disposedAll": False}
    structured = {**base, "omitActivities": True, "activities": []}
    mixed = [_activity(-3_000_000), _activity(1_000_000), _activity(200_000, active=False)]
    return [
        {**base, "rePro": True, "activities": [_activity(500_000, 300_000, materialParticipation=True), _activity(-3_000_000)]},
        {**base, "rePro": True, "activities": [_activity(100_000, 300_000, materialParticipation=True, disposedInFull=True), _activity(-3_000_000)]},
        {**base, "activities": [_activity(100_000, 100_000, selfRentalRecharacterization=True), _activity(-3_000_000)]},
        {**base, "activities": [_activity(100_001, 100_000, selfRentalRecharacterization=True), _activity(-3_000_000)]},
        {**base, "activities": [_activity(100_000, 100_000, disposedInFull=True), _activity(-3_000_000)]},
        {**base, "activities": [_activity(100_001, 100_000, disposedInFull=True), _activity(-3_000_000)]},
        {**base, "rePro": True, "activities": [_activity(-1_000_000, 300_000, materialParticipation=True), _activity(-5_000_000)]},
        {**base, "activities": [_activity(500_000, 500_000)]},
        {**base, "incomeBefore": _HUGE, "portfolioRoyalties": 991, "activities": [_activity(500_000, 500_000)]},
        {**base, "activities": mixed},
        {**base, "activities": [_activity(-2_000_000, id="act-1", name="Duplex"), _activity(-500_000, name="Cabin", active=False)]},
        {**structured, "properties": [_property(id="p1", address="1 Main St", rentsReceivedCents=1_000_000, expensesCents=4_000_000)]},
        {**structured, "properties": [_property(name="Lake house", rentsReceivedCents=1_000_000, expensesCents=4_000_000, priorSuspendedLossCents=100_000)]},
        {**structured, "properties": [_property(rentsReceivedCents=500_000), _property(isRoyalty=True, royaltiesReceivedCents=400_000, expensesCents=100_000)]},
        {**structured, "properties": [_property(isRoyalty=True, royaltiesReceivedCents=400_000, expensesCents=100_000)]},
        {**structured, "properties": [_property(rentsReceivedCents=2_000_000, expensesCents=500_000, materialParticipation=True,
                                                section162RentalBusiness=True, niitRealEstateSafeHarbor=True)], "rePro": True},
        {**structured, "properties": [_property(rentsReceivedCents=900_000, priorSuspendedLossCents=100_000, selfRentalRecharacterization=True,
                                                activeRentalParticipation=False, disposedInFull=True)]},
        {**structured, "properties": [_property(rentsReceivedCents=1_000_000, expensesCents=3_000_000, averageGuestStayDays=3)]},
        {**structured, "properties": [_property(rentsReceivedCents=1_000_000, expensesCents=3_000_000, averageGuestStayDays=3,
                                                materialParticipation=True)]},
        {**structured, "k1s": [_k1(passiveIncomeCents=500_000)]},
        {**structured, "k1s": [_k1(id="k-1", ein="12-3456789", entityType="S", passiveLossCents=600_000, disposedInFull=True)]},
        {**structured, "k1s": [_k1(priorSuspendedLossCents=100_000)]},
        {**structured, "k1s": [_k1(priorSuspendedLossCents=1)]},
        {**structured, "k1s": [_k1()]},
        {**structured, "k1s": [_k1(nonpassiveIncomeCents=700_000, nonpassiveLossCents=100_000, section179Cents=50_000)]},
        {**structured, "k1s": [_k1(passiveLossCents=800_000, nonpassiveIncomeCents=300_000)], "scalarScheduleE": 700_000},
        {**structured, "scalarScheduleE": 700_000, "properties": [_property(rentsReceivedCents=100_000, expensesCents=900_000)]},
        {**base, "scalarScheduleE": 700_000, "activities": [_activity(-1_000_000)], "k1s": [_k1(passiveLossCents=100_000)]},
        {**base, "activities": [_activity(-1_500_000, id="a-1", name="Condo")], "properties": [_property(rentsReceivedCents=100_000, expensesCents=500_000)],
         "k1s": [_k1(passiveIncomeCents=200_000, nonpassiveLossCents=50_000)], "additionalRental": 100_000, "portfolioRoyalties": 50_000},
        {**base, "omitActivities": True,
         "passiveOilGasWorkingInterests": [{"id": "og-1", "propertyName": "LLC Well", "netOilGasIncomeCents": -8_000_000}]},
        {**base, "omitActivities": True,
         "passiveOilGasWorkingInterests": [{"propertyName": "", "netOilGasIncomeCents": 10_000_000}]},
    ]


def _legacy_8582_rows() -> list[dict]:
    return [
        {"year": 2025, "status": status, "mode": mode, "rentalRaw": raw, "additionalRental": 0, "royalties": 200_000,
         "incomeBefore": 12_000_000, "adjustments": 0, "active": True, "livedApart": True, "priorSuspended": 0,
         "priorNonActive": 0, "priorActive": True, "halfSe": 0, "disposedAll": False, "emptyActivities": True}
        for status in _SINGLE_AND_JOINT for mode in ROUNDING_MODES for raw in (-3_000_000, 0, 1, 500_000)
    ]


def _activity_rows() -> list[dict]:
    return [
        {"year": 2025, "status": status, "mode": mode, **spec}
        for status in _SINGLE_AND_JOINT
        for mode in ROUNDING_MODES
        for spec in _activity_specs()
    ]


def _6251_base(table: dict, mode: str, **spec) -> dict:
    row = {"year": table["year"], "status": table["status"], "mode": mode, "iso": 0, "pab": 0, "priorMtc": 0,
           "tiBeforeFloor": 0, "ti": 0, "ncg": 0, "deductionUsed": "standard", "deduction": 0, "saltCapped": 0,
           "ftc": 0, "taxAfterFtc": 0, "ctcOdc": 0}
    return {**row, **spec}


def _6251_rows(tables: list[dict]) -> list[dict]:
    rows = []
    for table in tables:
        base_ex = AMT_PARAMS[(table["year"], table["status"])][0]
        for mode in ROUNDING_MODES:
            rows.append(_6251_base(table, mode, tiBeforeFloor=base_ex, ti=base_ex))
            rows.append(_6251_base(table, mode, tiBeforeFloor=base_ex - 500_000, ti=base_ex - 500_000, deduction=500_000))
    for table in tables:
        if (table["year"], table["status"]) not in ((2025, "single"), (2025, "mfj"), (2025, "mfs")):
            continue
        base_ex = AMT_PARAMS[(table["year"], table["status"])][0]
        l1 = table["ltcg"][0]
        for mode in ROUNDING_MODES:
            rows += [_6251_base(table, mode, pab=pab, tiBeforeFloor=base_ex + 3_000_000, ti=base_ex + 3_000_000)
                     for pab in (5_000, 4_950, 1)]
            rows += [_6251_base(table, mode, pabInts=ints, pabDivs=divs, iso=10_000, tiBeforeFloor=base_ex, ti=base_ex)
                     for ints, divs in (([None], []), ([None, 5_000], [3_000]), ([2_000], [1]))]
            rows += [_6251_base(table, mode, qsbs=qsbs, tiBeforeFloor=base_ex, ti=base_ex) for qsbs in (1, 5_000, 600_000)]
            rows += [_6251_base(table, mode, iso=2_000_000 + off, tiBeforeFloor=20_000_000, ti=20_000_000, ncg=1, taxAfterFtc=5_000_000)
                     for off in range(24)]
            rows += [_6251_base(table, mode, iso=l1 + 20_000_000, ncg=l1 + delta, tiBeforeFloor=0, ti=0)
                     for delta in range(1, 26)]
            rows += _6251_passive_ftc_rows(table, mode)
    return rows


_AMT_DEDUCTION_FLIPS = (
    (1_817_506, -13_031_975), (5_811_138, -4_707_921), (2_013_460, -12_265_869), (3_458_007, -11_289_602),
)


def _6251_passive_ftc_rows(table: dict, mode: str) -> list[dict]:
    rows = []
    shape = {"iso": 15_000_000, "tiBeforeFloor": 18_000_000, "ti": 18_000_000, "taxAfterFtc": 3_500_000, "saltCapped": 1_000_000}
    for foreign, gross in _AMT_DEDUCTION_FLIPS:
        passive = {"foreignTaxPaidCents": 2_000_000, "foreignPassiveIncomeCents": foreign, "worldwideGrossIncomeCents": gross}
        rows.append(_6251_base(table, mode, **shape, deduction=1_000_000, amtForm1116Passive=passive))
        rows.append(_6251_base(table, mode, **shape, deduction=1_000_000, deductionUsed="itemized", amtForm1116Passive=passive))
        rows.append(_6251_base(table, mode, **shape, deduction=999_950, deductionUsed="itemized", amtForm1116Passive=passive))
    negative = {"foreignTaxPaidCents": 100_000, "foreignPassiveIncomeCents": 500_000, "worldwideGrossIncomeCents": -20_000_000}
    rows.append(_6251_base(table, mode, iso=15_000_000, pab=50, tiBeforeFloor=18_000_000, ti=18_000_000, deduction=1_575_000,
                           taxAfterFtc=1_000_000, amtForm1116Passive=negative))
    base_ex, _ph, rate28_thr, _pct = AMT_PARAMS[(table["year"], table["status"])]
    exact_ti = base_ex + rate28_thr
    exact_passive = {
        "foreignTaxPaidCents": 5_000_000, "foreignPassiveIncomeCents": 10_000_000, "worldwideGrossIncomeCents": exact_ti,
        "qdcg": {"foreignQdcgCents": 5_000_000, "worldwideNetCapitalGainCents": 5_000_000},
    }
    rows.append(_6251_base(table, mode, iso=exact_ti, tiBeforeFloor=0, ti=0, taxAfterFtc=1_000_000, amtForm1116Passive=exact_passive))
    return rows


def _waterfall_base(table: dict, mode: str, **fields) -> dict:
    base = {
        "year": table["year"], "status": table["status"], "mode": mode, "primaryWages": 9_000_000, "spouseWages": 1_000_000,
        "isoBargainElementCents": 0, "priorYearAmtCreditCents": 200_000, "dependentCareExpensesCents": 100_000,
        "educationStudents": [{"id": "w3-s1", "creditType": "llc", "qualifiedExpensesCents": 1_200_000, "meetsAotcEligibility": True}],
        "saversContributionsCents": 200_000, "dependentOthers": 1, "mortgageInterestPaidCents": 400_000,
        "certificateCreditRatePercent": 20,
        "adoptionCarryforwards": [{"originYear": table["year"] - 1, "amountCents": 700_000, "fromPriorJointReturn": True}],
    }
    return {**base, **fields}


def _waterfall_rows(tables: list[dict]) -> list[dict]:
    rows = []
    for table in tables:
        if table["year"] != 2025 or table["status"] not in _SINGLE_AND_JOINT:
            continue
        joint = table["status"] == "mfj"
        clean = {"dependentCareExpensesCents": 0, "educationStudents": [], "priorYearAmtCreditCents": 0, "dependentOthers": 0,
                 "adoptionCarryforwards": [], "primaryWages": 6_000_000 if joint else 2_500_000, "spouseWages": 0}
        no_mortgage = {k: v for k, v in _waterfall_base(table, "cents").items()
                       if k not in ("mortgageInterestPaidCents", "certificateCreditRatePercent")}
        for mode in ROUNDING_MODES:
            def row(**fields) -> dict:
                return _waterfall_base(table, mode, **fields)
            rows += [
                row(),
                {k: v for k, v in row().items() if k != "saversContributionsCents"},
                {**no_mortgage, "mode": mode},
                row(**clean, primaryClaimable=True),
                row(**clean, primaryClaimable=False),
                row(**clean),
            ]
            if joint:
                rows += [
                    row(**clean, spouseClaimable=True),
                    row(**clean, spouseClaimable=True, spouseSaversContributionsCents=200_000),
                    row(**clean, spouseClaimable=False, spouseSaversContributionsCents=200_000),
                    row(**clean, spouseSaversContributionsCents=200_000),
                    row(**clean, primaryClaimable=True, spouseSaversContributionsCents=200_000),
                ]
            max_tax = 1_091_820
            for extra in (
                [("primary", "Acme Co", 1_500_000)],
                [("primary", "Synthetic", 1_500_000)],
                [("primary", "Acme Co", 500_000)],
                [("primary", "Acme Co", 1_500_000), ("primary", "Beta LLC", 100_000)],
                [("primary", "Acme Co", max_tax + 1)],
                [("primary", "Acme Co", max_tax)],
                [("primary", "Acme Co", 1_500_000), ("spouse", "Beta LLC", 1_300_000)],
            ):
                w2s = [{"owner": o, "employer": e, "ssWithheldCents": amount, "uncertain": True} for o, e, amount in extra]
                rows.append(row(extraW2s=w2s))
    return rows


def add_hsa_amt_passive_boundary_rows(tables: list[dict], worksheets: dict, extra_forms: dict) -> None:
    worksheets["hsa"].extend(_hsa_rows())
    worksheets["form8582"].extend(_legacy_8582_rows())
    extra_forms["form8582Activities"].extend(_activity_rows())
    extra_forms["form6251"].extend(_6251_rows(tables))
    extra_forms["creditWaterfall"].extend(_waterfall_rows(tables))
