"""Certified Bun-sync cases for the opportunity-zone model."""

from __future__ import annotations

from common import ROUNDING_MODES

EIN_A, EIN_B = "12-3456789", "98-7654321"


def _lot(**fields) -> dict:
    return {
        "proceedsCents": 9_000_050, "costBasisCents": 1_000_000, "term": "long", "dateSold": "2025-03-01",
        "qofDeferredGainCents": 5_000_050, "qofEin": EIN_A, "qofInvestmentDate": "2025-05-01", **fields,
    }


def _plain(**fields) -> dict:
    return {"proceedsCents": 500_050, "costBasisCents": 100_000, "term": "long", **fields}


def _hold(short: int = 0, long: int = 0, **fields) -> dict:
    return {"qofEin": EIN_A, "shortTermDeferredGainCents": short, "longTermDeferredGainCents": long, **fields}


def _lot_cases() -> list[dict]:
    coded = {"qofDeferredGainCents": 0}
    rows = [
        _lot(), _lot(term="short", owner="spouse"), _lot(qofDeferredGainCents=9_500_000), _lot(qofDeferredGainCents=1), _lot(qofDeferredGainCents=49),
        *[_lot(qofInvestmentDate=day) for day in ("2025-02-28", "2025-03-01", "2025-08-27", "2025-08-28", "2025-08-29", " 2025-05-01 ", "", " ", "soon", None)],
        _lot(dateSold=None), _lot(dateSold="VARIOUS"), _lot(dateSold=None, qofInvestmentDate="soon"), _lot(qofInvestmentDate=None, qofEin=None),
        *[_lot(qofEin=ein) for ein in (None, "", " ", "00-0000000", "123456789", f" {EIN_B} ", "x12-3456789")],
        _lot(costBasisCents=9_000_050), _lot(costBasisCents=9_000_049), _lot(costBasisCents=9_500_000), _lot(costBasisCents=9_000_000),
        _lot(adjustmentCents=-300_000, adjustmentCode="Z"), _lot(**coded, adjustmentCents=-300_000, adjustmentCode="Z"),
        _lot(**coded, adjustmentCents=-1, adjustmentCode="Z"), _lot(**coded, adjustmentCents=0, adjustmentCode="Z"), _lot(**coded, adjustmentCode="Z"),
        _lot(**coded, adjustmentCents=300_000, adjustmentCode="Z"), _lot(**coded, adjustmentCents=-300_000, adjustmentCode="BZ"),
        _lot(adjustmentCents=-5_300_050, adjustmentCode="BZ"), _lot(adjustmentCode="BZ"), _lot(adjustmentCents=-300_000, adjustmentCode="B"),
        _lot(**coded, adjustmentCents=-300_000, adjustmentCode="B"), _lot(**coded), _plain(), _plain(adjustmentCode="BZ"),
        _lot(adjustmentCents=-300_000, adjustmentCode="Z", qofInvestmentDate="2025-12-30"),
        _lot(proceedsCents=1_000_101, costBasisCents=1_000_000, qofDeferredGainCents=500_000),
        _lot(proceedsCents=1_000_049, costBasisCents=1_000_000, qofDeferredGainCents=500_000),
    ]
    return [{"lots": [row], "oz": None} for row in rows]


def _holding_cases() -> list[dict]:
    lots = [_lot(), _plain(), _lot(term="short", qofDeferredGainCents=700_050)]
    begin, include, defer, end = "beginningHoldings", "inclusionEvents", "currentYearDeferrals", "endingHoldings"
    old = [_hold(400_000, 600_050, dateAcquired="2019-12-31"), _hold(100_000, 200_000, qofEin=EIN_B, dateAcquired="2021-12-31")]
    ozs = [
        {}, {begin: old}, {defer: [_hold(100_050, 200_050)]}, {include: [_hold(100_050, 0)]}, {include: [_hold(0, 1)]}, {include: [_hold(1, 0)]},
        {include: [_hold()]}, {end: [_hold(5, 7)]}, {end: [_hold()]}, {begin: [_hold()]}, {begin: [_hold(1, 0)]}, {begin: [_hold(0, 1)]}, {begin: [_hold(1, 1)], include: [_hold()]},
        {begin: old, end: [_hold(1, 2)], include: [_hold(1, 2)]}, {begin: old, include: [_hold(50_000, 40_000)]},
        {begin: old, include: [_hold(50_000, 40_000, qofEin=EIN_B)]}, {begin: old, include: [_hold(150_000, 240_000, qofEin=EIN_B)]},
        {begin: old, include: [_hold(50_000, 40_000, qofEin=" ")]}, {begin: old, include: [_hold(50_000, 40_000, qofEin="77-7777777")]},
        {begin: old, include: [_hold(400_000, 600_050)]}, {begin: old, include: [_hold(399_999, 600_049)]}, {begin: old, include: [_hold(400_000, 0)]},
        {begin: old, include: [_hold(0, 600_050)]}, {begin: old, include: [_hold(900_000, 900_000)]}, {begin: old, include: [_hold(900_000, 0)]},
        {begin: old, include: [_hold(0, 900_000)]}, {begin: old, include: [_hold(450_000, 1)]}, {begin: old, include: [_hold(1, 700_000), _hold(100_000, 1, qofEin=EIN_B)]},
        {begin: old, include: [_hold(400_001, 600_051)]}, {begin: [_hold(2, 2), _hold(1, 1, qofEin=" ")], include: [_hold(1, 1, qofEin=" ")]},
        {begin: [_hold(0, 5), _hold(5, 0), _hold(5, 5)], include: [_hold(6, 6)]}, {begin: [_hold(1, 1), _hold(1, 1)], include: [_hold(1, 1)]},
        {begin: [_hold(5, 5, qofEin=EIN_B), _hold(5, 5, qofEin=f" {EIN_A} ")], include: [_hold(3, 3, qofEin=f" {EIN_A}")]},
        {begin: [_hold(5, 5, code=code) for code in ("A", "h", " c ", "I", "AB", "", " ")]}, {begin: [_hold(5, 5, description=text) for text in ("Fund", " ", " Fund ")]},
        {begin: [_hold(5, 5, dateAcquired="")]}, {begin: [_hold(2, 1)], include: [_hold(1, 1)]}, {begin: [_hold(1, 2)], include: [_hold(1, 1)]},
    ]
    return [{"lots": extra, "oz": oz} for oz in ozs for extra in ([], lots)]


def _final_year_cases() -> list[dict]:
    dates = ("2018-06-01", "2019-12-30", "2019-12-31", "2020-01-01", "2021-12-31", "2022-01-01", "2024-05-05", "unknown", None)
    include = [
        [], [_hold(100_000, 200_000)], [_hold(600_000, 300_000)], [_hold(9_000_000, 9_000_000)], [_hold(1, 1)], [_hold(850_000, 0)],
    ]
    held = [_hold(1_000_050, 700_030, dateAcquired=day) for day in dates]
    return [
        *[{"lots": [], "oz": {"beginningHoldings": [row]}} for row in held], {"lots": [], "oz": {"beginningHoldings": [_hold(1, 1, dateAcquired="2019-01-01")]}},
        *[{"lots": [], "oz": {"beginningHoldings": held[2:5], "inclusionEvents": rows}} for rows in include],
        {"lots": [], "oz": {"beginningHoldings": held[:1], "endingHoldings": [_hold(1, 1)]}}, {"lots": [], "oz": {"beginningHoldings": [_hold()]}},
        {"lots": [], "oz": {"beginningHoldings": [_hold(1, 0)]}}, {"lots": [], "oz": {"beginningHoldings": [_hold(0, 1)]}},
        {"lots": [], "oz": {"currentYearDeferrals": [_hold(1, 0)]}}, {"lots": [], "oz": {"inclusionEvents": [_hold(1, 0)]}}, {"lots": [_lot()], "oz": None}, {"lots": [], "oz": None},
        {"lots": [_lot(proceedsCents=1_000_001, dateSold="2019-04-01", qofInvestmentDate="2019-05-01")], "oz": None},
    ]


def _matching_cases() -> list[dict]:
    include = {"inclusionEvents": [_hold(900_050, 800_050)]}
    sold = [
        _plain(qofEin=EIN_A), _plain(qofEin=f" {EIN_A} ", term="short"), _plain(qofEin=EIN_B), _plain(qofEin=""), _plain(), _plain(description=f"Sale {EIN_A}"),
        _plain(description="Acme QOF units"), _plain(description="Opportunity  Fund II", term="short"), _plain(description="qoffer"),
        _plain(qofEin=EIN_A, costBasisCents=500_050), _plain(qofEin=EIN_A, costBasisCents=500_049), _plain(qofEin=EIN_A, costBasisCents=900_000),
        _plain(qofEin=EIN_A, adjustmentCents=-100_000, adjustmentCode="B"), _plain(qofEin=EIN_A, proceedsCents=2_000_000),
        _plain(qofEin=EIN_A, proceedsCents=2_000_000, term="short"), _plain(qofEin=EIN_A, adjustmentCents=5, adjustmentCode="Z"),
        _plain(qofEin=EIN_A, adjustmentCents=-5, adjustmentCode="BZ"), _plain(qofEin=EIN_A, id="x#qof-deferral-not"), _lot(qofDeferredGainCents=100, qofInvestmentDate="2026-01-01"),
    ]
    both = [_plain(qofEin=EIN_A, proceedsCents=2_000_000), _plain(qofEin=EIN_A, proceedsCents=2_000_000, term="short")]
    exact = [_plain(qofEin=EIN_A, proceedsCents=900_050 + 100_000 - 1, term="short"), _plain(qofEin=EIN_A, proceedsCents=2_000_000)]
    short_ein = {"inclusionEvents": [_hold(900_050, 800_050, qofEin="7")]}
    return [
        {"lots": [_plain(qofEin="7")], "oz": short_ein}, {"lots": [_plain(description="Lot 7")], "oz": short_ein}, {"lots": [_lot(qofDeferredGainCents=1)], "oz": include},
        *[{"lots": [row], "oz": include} for row in sold], {"lots": both, "oz": include}, {"lots": [*both, *both], "oz": include}, {"lots": exact, "oz": include},
        {"lots": both, "oz": {"beginningHoldings": [_hold(5, 5)]}}, {"lots": [_plain(description="Opportunity Fund")], "oz": {"inclusionEvents": [_hold(1, 1, qofEin=" ")]}},
        {"lots": [_plain()], "oz": {"inclusionEvents": [_hold(1_000, 1_000, qofEin=" ")]}}, {"lots": [_plain(qofEin=EIN_B)], "oz": {**include, "currentYearDeferrals": [_hold(1, 1, qofEin=EIN_B)]}},
    ]


def opportunity_zones_sync_cases() -> list[dict]:
    rows = [
        *[{**case, "taxYear": 2025} for case in (*_lot_cases(), *_holding_cases(), *_matching_cases())],
        *[{**case, "taxYear": 2026} for case in (*_final_year_cases(), *_matching_cases()[:6])], *[{**case, "taxYear": 2027} for case in _final_year_cases()[:2]],
        *_final_year_cases()[:2],
    ]
    return [{"mode": mode, **case} for case in rows for mode in ROUNDING_MODES]
