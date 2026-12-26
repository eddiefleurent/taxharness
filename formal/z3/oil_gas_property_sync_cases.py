"""Certified Bun-sync cases for src/tax/oil-gas-breaks.ts."""

from __future__ import annotations

from common import ROUNDING_MODES

IDC, DEPLETION = "OIL_GAS_IDC_WORKING_INTEREST", "OIL_GAS_PERCENTAGE_DEPLETION"


def well(gross: int = 0, expenses: int = 0, idc: int = 0, cost: int = 0, basis: int = 0, carry: int = 0, percent: int = 15, independent: bool = True, amortize: bool = False, working: bool = True, limited: bool = False, name: str = " Well ", **extra) -> dict:
    return {
        "propertyName": name, "isWorkingInterest": working, "limitedLiability": limited, "grossIncomeCents": gross, "operatingExpensesCents": expenses,
        "intangibleDrillingCostsCents": idc, "electIdcAmortization60Months": amortize, "costDepletionCents": cost, "adjustedBasisBeforeDepletionCents": basis,
        "isIndependentProducer": independent, "percentageDepletionRatePercent": percent, "priorDepletionCarryforwardCents": carry, **extra,
    }


def breaks(properties=(), extras=(), base: int = 50_000_000, mode: str = "cents", override: int | None = None) -> dict:
    entry = {"properties": list(properties), **({"taxableIncomeBeforeDepletionOverrideCents": override} if override is not None else {})}
    return {"kind": "breaks", "input": entry, "extras": list(extras), "taxableBase": base, "mode": mode}


def _breaks_cases() -> list[dict]:
    rows = [{**breaks(), "input": None}, breaks(), breaks([well()]), {**breaks([], [well(100_000)]), "input": None}]
    rows += [
        breaks([well(1_000, idc=1)]), breaks([well(1_000, idc=1, amortize=True)]), breaks([well(100, percent=1)]), breaks([well(cost=1)]), breaks([well(carry=1)], base=0), breaks([well(carry=5)], base=0),
        breaks([well(100_000)], base=0), breaks([well(100_000)], base=-90), breaks([well(100_000)], base=1), breaks([well(100_000)], base=2), breaks([well(100_000)], override=0), breaks([well(100_000, cost=1)], base=0),
        breaks([well(100_000, cost=15_000)]), breaks([well(100_000, cost=15_001)]), breaks([well(100_000, cost=14_999)]), breaks([well(100_000, cost=6_500)], base=10_000), breaks([well(100_000, cost=6_499)], base=10_000),
        breaks([well(0, idc=2)]), breaks([well(independent=False, cost=1)]), breaks([well(independent=False, idc=10, gross=2)]), breaks([well(independent=False, idc=2)]), breaks([well(independent=False, idc=1)]),
        breaks([well(100_000, cost=15_000), well(100_000, cost=8_000, name="B")], base=24_000), breaks([well(1_000), well(1_000, cost=1)], base=2),
        breaks([well(100), well(100), well(100)], base=2), breaks([well(100), well(100), well(100)], base=5), breaks([well(700), well(300), well(100), well(900)], base=77),
        breaks([well(100, percent=1), well(100, percent=1), well(100, percent=2)], base=3), breaks([well(100, percent=1), well(100, percent=1)], base=2),
    ]
    for mode in ROUNDING_MODES:
        mixed = [
            well(4_000_050, 500_049, 1_200_051, 100_000, 30_000, 0, id="a"), well(3_000_000, 700_000, 2_500_000, 450_051, 99_000, 0, independent=False, limited=True, id="b"),
            well(6_000_000, 5_600_000, 0, 0, 0, 222_222, 25, name="Royalty", working=False), well(2_000_000, 100_000, 900_000, 0, 0, 0, amortize=True),
        ]
        attached = [{"property": well(2_500_077, 300_000, 800_000, 20_000), "owner": "spouse", "businessIndex": 1}, {"property": well(1_500_000), "owner": "primary", "businessIndex": 0}, well(900_000, idc=100_000, cost=5)]
        rows += [breaks(mixed, extras, base, mode, override) for extras in ([], attached) for base, override in ((90_000_000, None), (2_000_051, None), (400_000, None), (0, None), (90_000_000, 1_000_050), (5, 90_000_000))]
        rows += [breaks([mixed[0]], [], 9_000_000, mode), breaks([mixed[1]], [], 9_000_000, mode), breaks([mixed[2]], attached[:2], 9_000_000, mode)]
        rows += [breaks([well(500_000, 100_000, 3_000_000, 200_000, basis, independent=False, limited=limited)], mode=mode) for basis in (0, 200_000, 150_050, 900_000) for limited in (True, False)]
        rows += [breaks([well(500_000, 100_000, 3_000_033, independent=False), well(100_000, 0, 2_000_017, limited=True), well(0, 0, 1_000_091, independent=False)], mode=mode)]
        rows += [breaks([well(2_000_000, cost=cost), well(1_000_000, cost=90_000), well(3_000_000, cost=440_000)], base=base, mode=mode) for cost in (0, 150_000, 299_900) for base in (300_000, 700_000, 1_000_000, 1_200_000)]
    return rows


def oil_gas_property_sync_cases() -> list[dict]:
    rows = _breaks_cases()
    rows += [{"kind": "exception", "mode": mode, "amti": amti, "excess": excess} for mode in ROUNDING_MODES for excess in (None, 0, 1, 2, 100_049, 5_000_000) for amti in (-9_000_000, -100_049, -1, 0, 1, 300_000, 90_000_000)]
    pair = breaks([well(4_000_000, 0, 2_000_000), well(1_000_000, 0, 3_000_000, 200_000, limited=True, independent=False)])
    alone = [breaks([well(4_000_000, 0, 2_000_000, working=working, limited=limited)]) for working in (True, False) for limited in (True, False)]
    orders = ([], [IDC], [DEPLETION], [IDC, DEPLETION], [DEPLETION, "OTHER", IDC], ["OTHER", DEPLETION])
    overrides = ({}, {"totalIdcAmtPreferenceCents": 1, "passiveAmtAdjustmentCents": 1}, {"totalIdcAmtPreferenceCents": 0, "passiveAmtAdjustmentCents": 0}, {"passiveAmtAdjustmentCents": -50, "depletionCarryforwardOutCents": 1, "totalExcessDepletionAmtPreferenceCents": 1})
    rows += [{"kind": "warnings", "breaks": scenario, "codes": list(codes), "overrides": override} for scenario in (pair, *alone) for codes in orders for override in overrides]
    rows += [
        {"kind": "capped", "breaks": scenario, "codes": [IDC, DEPLETION], "overrides": override, "capped": capped}
        for scenario in (breaks(), pair) for override in ({}, {"passiveAmtAdjustmentCents": 77_000, "totalAmtPreferenceCents": 5}) for capped in (-1, 0, 1, 250_000)
    ]
    return rows
