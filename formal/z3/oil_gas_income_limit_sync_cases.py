"""Certified Bun-sync cases for src/tax/oil-gas-fixed-point.ts."""

from __future__ import annotations

from common import ROUNDING_MODES
from oil_gas_property_sync_cases import well

UNLIMITED = 900_000_000


def _return(properties=(), mode: str = "cents", year: int = 2025, **extra) -> dict:
    return {
        "kind": "resolve", "mode": mode, "taxYear": year, "properties": list(properties), "businesses": [], "royalties": [], "passiveIncome": [], "override": None,
        "wages": 6_000_000, "contractorWages": 0, "benefits": 0, "reitDividends": 0, "charity": 0, **extra,
    }


def royalty(gross: int, **extra) -> dict:
    return well(gross, name=extra.pop("name", "Royalty"), working=False, **extra)


def passive(gross: int, *args, **extra) -> dict:
    return well(gross, *args, name=extra.pop("name", "Passive"), limited=True, **extra)


def _benefit_feedback_cases() -> list[dict]:
    witnesses = (
        (346_632, 9_618_998, 5_148_871), (2_685_846, 2_036_037, 4_521_410), (7_978_175, 9_631_390, 12_033_504), (5_011_136, 5_830_169, 11_222_215),
        (754_483, 7_081_392, 4_336_629), (2_224_041, 5_427_429, 3_830_773),
    )
    return [_return([royalty(gross, carry=UNLIMITED)], wages=wages, benefits=benefits) for wages, benefits, gross in witnesses]


def _limit_cases(mode: str) -> list[dict]:
    duplicate = [{"name": "Royalty", "cents": 3_000_050}]
    lease = {"grossReceiptsCents": 1_000_050, "oilGas": well(2_000_000, 0, 1_200_000, carry=800_051)}
    plain = {"grossReceiptsCents": 0}
    return [
        _return(mode=mode), _return([royalty(8_000_050, carry=UNLIMITED)], mode), _return([royalty(8_000_050)], mode, contractorWages=1_234_551), _return([royalty(8_000_050, cost=2_000_000)], mode),
        _return([royalty(500_000, carry=UNLIMITED)], mode, wages=600_000), _return([royalty(3_000_050, carry=UNLIMITED)], mode, override=2_000_051), _return([royalty(3_000_050, carry=UNLIMITED)], mode, override=0),
        _return([royalty(3_000_050, carry=700_000), well(500_000, 600_000, 0, carry=UNLIMITED, name="Active")], mode, royalties=duplicate),
        _return([royalty(3_000_050, carry=700_000), royalty(3_100_000, carry=UNLIMITED, name="Other")], mode, royalties=duplicate, reitDividends=400_051),
        _return([], mode, businesses=[plain, lease]), _return([passive(900_000, 100_000, carry=UNLIMITED)], mode, businesses=[lease], passiveIncome=[250_051]),
        _return([royalty(4_000_000, carry=UNLIMITED)], mode, year=2026, charity=60_051), _return([royalty(4_000_000, carry=UNLIMITED)], mode, year=2026, charity=160_051, reitDividends=900_000),
        *[_return([passive(3_000_000, 500_000, 700_000, carry=carry)], mode, passiveIncome=income) for carry in (0, 1_500_000, 4_000_000, UNLIMITED) for income in ([], [900_051], [900_051, -300_000], [9_000_000])],
        _return([passive(3_000_000, 2_900_000, 0, carry=2_000_000, name="A"), passive(1_000_000, 0, 800_000, 900_000, name="B"), passive(5_000_000, 500_000, name="C")], mode),
    ]


def _preference_cases(mode: str) -> list[dict]:
    held = passive(1_000_050, 200_050, 2_000_050, 300_050, 100_050, independent=False)
    held_independent = passive(1_000_050, 200_050, 2_000_050, 300_050, 100_050)
    active = well(3_000_050, 500_050, 3_500_050, 200_050, 50_050, independent=False, name="Active")
    active_independent = well(3_000_050, 500_050, 3_500_050, 200_050, 50_050, name="Active")
    amortized = well(2_000_000, 1_900_000, 1_000_000, 150_000, amortize=True, name="Ratable", independent=False)
    mixes = (
        [held], [held_independent], [held, active], [held_independent, active], [held, active_independent], [held_independent, active_independent], [active, held, active_independent, amortized, held_independent],
        [passive(500_000, 100_000, 0, 700_000, 100_000, independent=False), active], [passive(500_000, 0, 900_000, independent=False), active], [active, active_independent], [passive(9_000_000, 0, 1_000_000)],
        [passive(1_000, 2_000), active, active_independent], [passive(1_000, 2_000), active_independent], [passive(500_000, 100_000, 0, 400_001, 400_000, independent=False), active], [passive(0, 0, 1), active],
        [passive(100_000, 0, 200_000, independent=False), well(100_000, 0, 150_000, name="Active", independent=False), amortized],
        [passive(100_000, 0, 200_000), well(100_000, 0, 150_000, name="Active"), well(100_000, name="Dry")],
    )
    return [_return(mix, mode, wages=50_000_000, override=50_000_000, passiveIncome=income) for mix in mixes for income in ([], [1], [500_050], [1_700_000], [9_000_000])]


def _one_cent_preference_cases() -> list[dict]:
    mixes = (
        (("Small", 5, 4, False), ("Passive", 71, 127, False), ("Large", 120, 55, True)),
        (("Small", 5, 1, True), ("Passive", 13, 25, True), ("Large", 12, 18, False)),
        (("Large", 9, 5, True), ("Small", 6, 3, False), ("Passive", 12, 13, True)),
    )
    return [
        _return([well(gross, idc=idc, percent=0, independent=independent, limited=name == "Passive", name=name) for name, gross, idc, independent in mix], wages=50_000_000, override=50_000_000)
        for mix in mixes
    ]


def oil_gas_income_limit_sync_cases() -> list[dict]:
    rows = [{"kind": "deferral", "breaks": breaks} for breaks in (
        None, {}, {"nonIndependentIdcAmtPreferenceCents": 500_000}, {"nonIndependentIdcAmtPreferenceCents": 500_000, "passiveAmtAdjustmentCents": 90_000},
        {"nonIndependentIdcAmtPreferenceCents": 500_000, "passiveAmtAdjustmentCents": 90_000, "passiveDepletionAmtAdjustmentCents": 40_000},
    )]
    rows += _benefit_feedback_cases() + _one_cent_preference_cases() + [_return([royalty(4_000_000)], year=2026)]
    rows += [_return([royalty(gross), *others], wages=wages) for wages in (1_600_003, 1_600_004) for gross in (4, 7, 10, 14) for others in ([], [royalty(3, cost=1, name="Other")], [passive(9, 40, carry=5)])]
    for mode in ROUNDING_MODES:
        rows += _limit_cases(mode) + _preference_cases(mode)
    return rows
