"""Form 8995-A boundary replay rows that pin TS-side operator mutants (formal/mutation/).

Every row is evaluated by the single proven Z3 AST (`qbi_expected` /
`qbi_multi_trade_expected`) and compared with the live engine in `bun_sync.py`.
The rows sit on the edges a flipped comparison, constant, or branch would move:
threshold equality, one cent past the threshold, binding wage/UBIA and income
limits, the 2026 minimum-QBI threshold, one-cent shares, and remainder ties.
"""

from __future__ import annotations

from common import ROUNDING_MODES

_YEARS = (2025, 2026)


def _single_tables(tables: list[dict]) -> list[dict]:
    return [t for t in tables if t["status"] == "single" and t["year"] in _YEARS]


def qbi_boundary_cases(tables: list[dict]) -> list[dict]:
    rows: list[dict] = []
    for table in _single_tables(tables):
        thr, ph = table["threshold"], table["phase"]
        for mode in ROUNDING_MODES:
            base = {"mode": mode, "year": table["year"], "status": "single", "threshold": thr, "phase": ph, "gain": 0,
                    "halfSe": 0, "prior": 0, "wages": 0, "ubia": 0, "reit": 0, "sstb": False, "matPart": True}
            for spec in (
                {"taxable": 1_000_000, "scheduleC": 100_003},
                {"taxable": 1_000_000, "scheduleC": -50_000},
                {"taxable": thr + ph + 100, "scheduleC": 5_000_000, "wages": 40_000, "ubia": 4_000_000},
                {"taxable": thr + ph // 2, "scheduleC": 500_003, "wages": 9_000_000},
                {"taxable": thr, "scheduleC": 5_000_000},
                {"taxable": thr + 1, "scheduleC": 15_000_000},
                {"taxable": thr + 1, "scheduleC": 15_000_000, "sstb": True},
                {"taxable": 100_000, "gain": 50_000, "scheduleC": 1_000_000},
                {"taxable": 100_000, "scheduleC": 100_000},
                {"taxable": 100_000, "scheduleC": 99_999},
                {"taxable": 1_000_000, "scheduleC": 100_000, "trades": []},
                {"taxable": 1_000_000, "scheduleC": 100_000, "prior": 100, "priorSstb": 0},
                {"taxable": 1_000_000, "scheduleC": 100_000, "prior": 0, "priorSstb": 100},
                {"taxable": 1_000_000_000_000, "scheduleC": 1_000_000_000_000},
                {"taxable": thr + ph + 100, "scheduleC": 20_000_000, "extractedWages": 1_000_000},
                {"taxable": thr + ph + 100, "scheduleC": 20_000_000, "extractedUbia": 4_000_000},
                {"taxable": thr + ph + 100, "scheduleC": 20_000_000, "wages": 100, "extractedWages": 1_000_000},
                {"taxable": thr + ph + 100, "scheduleC": 20_000_000, "wages": 1, "extractedWages": 1_000_000},
                {"taxable": thr + ph + 100, "scheduleC": 20_000_000, "ubia": 1, "extractedUbia": 4_000_000},
                {"taxable": 5_000_000, "scheduleC": 2_000_000, "seRetirement": 200_000},
                {"taxable": 5_000_000, "scheduleC": 2_000_000, "halfSe": 50_000, "seHealth": 100_000},
                {"taxable": 5_000_000, "scheduleC": 100_000, "seRetirement": 80_050, "seHealth": 70_050},
            ):
                rows.append({**base, **spec})
    return rows


def _trade(qbi: int, **fields) -> dict:
    return {"qbiCents": qbi, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": True, **fields}


def _group(*ids: str) -> list[dict]:
    return [_trade(1_000 * (index + 1), id=trade_id) for index, trade_id in enumerate(ids)]


def qbi_multi_boundary_cases(tables: list[dict]) -> list[dict]:
    rows: list[dict] = []
    for table in _single_tables(tables):
        thr, ph = table["threshold"], table["phase"]
        for mode in ROUNDING_MODES:
            base = {"mode": mode, "year": table["year"], "status": "single", "threshold": thr, "phase": ph,
                    "gain": 0, "reit": 0, "prior": 0}
            for spec in (
                {"taxable": 1_000_000, "trades": [_trade(500_003)]},
                {"taxable": thr, "trades": [_trade(5_000_000), _trade(1_000_000)]},
                {"taxable": thr + 1, "trades": [_trade(15_000_000), _trade(1_000_000)]},
                {"taxable": 1_000_000, "trades": [_trade(5), _trade(1), _trade(10_000)]},
                {"taxable": 100_000, "gain": 50_000, "trades": [_trade(1_000_000), _trade(500_000)]},
                {"taxable": 100_000, "trades": [_trade(99_999), _trade(10, materialParticipation=False)]},
                {"taxable": 100_000, "trades": [_trade(100_000), _trade(10, materialParticipation=False)]},
                {"taxable": 100_000, "trades": [_trade(-500), _trade(-700)]},
                {"taxable": 100_000, "prior": 1, "trades": [_trade(0)]},
                {"taxable": thr + ph + 100, "trades": [_trade(5_000_000, w2WagesCents=40_000, ubiaCents=4_000_000),
                                                       _trade(1_000_000, w2WagesCents=9_000_000)]},
                {"taxable": 1_000_000, "prior": 500, "priorSstb": 500, "trades": [_trade(1, isSstb=True), _trade(100_000)]},
                {"taxable": 1_000_000, "prior": 1, "trades": [_trade(1_000, id="b"), _trade(1_000, id="a")]},
                {"taxable": 1_000_000, "prior": 1, "trades": [_trade(1_000), _trade(1_000)]},
                {"taxable": 100_000, "prior": 1, "trades": [_trade(1_000, isSstb=True), _trade(1_000)]},
                {"taxable": 100_000, "prior": 1, "trades": [_trade(1_000), _trade(1_000, materialParticipation=False)]},
                {"taxable": 1_000_000, "prior": 1, "trades": [_trade(1_000) for _ in range(3)]},
                {"taxable": 1_000_000, "prior": 2, "trades": [_trade(1_000) for _ in range(3)]},
                {"taxable": thr + 1, "trades": [_trade(15_000_000, isSstb=True), _trade(1_000_000)]},
                {"taxable": 1_000_000_000_000, "trades": [_trade(1_000_000_000_000)]},
                {"taxable": 1_000_000, "trades": [_trade(100_000), _trade(-400_000)]},
                {"taxable": 1_000_000, "trades": _group("a", "b", "c", "d"), "aggregations": [{"tradeIds": ["a", "b"]}, {"tradeIds": ["c", "d"]}]},
                {"taxable": 1_000_000, "trades": _group("a", "b"), "aggregations": [{"name": "Shops", "tradeIds": ["a", "b"]}]},
                {"taxable": 1_000_000, "trades": _group("a", "b"), "aggregations": [{"id": "g", "name": "Shops", "tradeIds": ["a", "b"]}]},
                {"taxable": 1_000_000, "trades": _group("a", "b"), "aggregations": [{"id": "g", "tradeIds": ["a", "b", "gone"]}]},
                {"taxable": 1_000_000, "trades": _group("a", "b"), "aggregations": [{"id": "g", "tradeIds": ["a", "a"]}]},
            ):
                rows.append({**base, **spec})
    return rows
