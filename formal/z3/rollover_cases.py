"""Concrete Bun-sync replay cases for wash-sale rollover and prior filed-packet rollover."""

from __future__ import annotations


def _split(basis: int, whole: int, *sales: tuple[int, bool | str]) -> dict:
    return {"kind": "split", "basisCents": basis, "wholeMicro": whole, "sales": [{"units": u, "broker": b} for u, b in sales]}


def _acq(case: dict, *tags: str | None) -> dict:
    return {**case, "sales": [{**sale, "acq": tag} for sale, tag in zip(case["sales"], tags, strict=True)]}


def wash_sale_rollover_cases() -> list[dict]:
    return [
        _split(100_000, 1_000_000, (1_000_000, False)),
        _split(100, 3_000_000, (1_000_000, False), (1_000_000, False), (1_000_000, False)),
        _split(1_000, 7_000_000, (1_000_000, False), (2_000_000, False), (2_000_000, False)),
        _split(99_999, 3_000_000, (1_000_000, False), (1_500_000, False)),
        _split(50_000, 2_000_000, (1_000_000, True), (1_000_000, False)),
        _split(50_000, 2_000_000, (1_000_000, False), (1_000_000, True)),
        _split(12_345, 4_000_000, (1_500_000, False), (4_000_000, False)),
        _split(7, 3_000_000, (1_000_000, False), (1_000_000, False)),
        _split(0, 1_000_000, (500_000, False)),
        _split(80_001, 2_000_000, (2_500_000, False), (1_000_000, False)),
        _split(40_000, 4_000_000, (1_000_000, "wash"), (1_000_000, "code"), (2_000_000, False)),
        _split(40_000, 4_000_000, (1_000_000, "adjustment"), (1_000_000, "basis"), (2_000_000, False)),
        _split(40_000, 4_000_000, (1_000_000, "codeW"), (1_000_000, "wash1"), (2_000_000, False)),
        _acq(_split(60_000, 4_000_000, (2_000_000, False), (1_000_000, False), (1_000_000, False)), "same", "other", None),
        _split(33_333, 3_000_000, (250_000, False), (2_750_000, False), (1_000_000, False)),
        {"kind": "missing_date", "basisCents": 25_000, "wholeMicro": 1_000_000},
        {"kind": "missing_date", "basisCents": 1, "wholeMicro": 2_500_000},
        {"kind": "term", "tacked": "2024-03-01", "sold": "2025-03-01", "lotTerm": "short"},
        {"kind": "term", "tacked": "2024-03-01", "sold": "2025-03-02", "lotTerm": "short"},
        {"kind": "term", "tacked": "2024-12-31", "sold": "2025-06-30", "lotTerm": "long"},
        {"kind": "term", "tacked": "2023-01-15", "sold": "2025-01-14", "lotTerm": "short"},
        {"kind": "term", "tacked": "2024-02-29", "sold": "2025-03-01", "lotTerm": "short"},
        {"kind": "term", "tacked": "2024-02-29", "sold": "2025-02-28", "lotTerm": "short"},
    ]


def _harbor(tax: int, agi: int, status: str) -> dict:
    return {"kind": "harbor", "target": 2026, "taxCents": tax, "agiCents": agi, "status": status}


def _ledger(status: str, amounts: list[int], nol_pre: int, nol_post: int, spouse: int | None) -> dict:
    return {"kind": "ledger", "target": 2026, "status": status, "amounts": amounts, "nolPre": nol_pre, "nolPost": nol_post, "spouseIra": spouse}


def prior_packet_rollover_cases() -> list[dict]:
    vintages = [
        {"kind": "ftc", "basket": basket, "target": 2026, "originYear": origin}
        for basket in ("passive", "general", "foreign_branch")
        for origin in (2015, 2016, 2017, 2025, 2026)
    ]
    charity = [
        {"kind": "charity", "charityKind": kind, "target": 2026, "originYear": origin}
        for kind in ("cash", "nonCash", "conservation")
        for origin in (2010, 2011, 2012, 2020, 2021, 2022, 2025, 2026)
    ]
    harbors = [
        _harbor(1_000_000, 15_000_000, "single"),
        _harbor(1_000_000, 15_000_001, "single"),
        _harbor(1_000_005, 20_000_000, "mfj"),
        _harbor(4, 7_500_001, "mfs"),
        _harbor(9_999_999, 7_500_000, "mfs"),
        _harbor(123_457, -500_000, "hoh"),
        _harbor(0, 30_000_000, "mfj"),
        _harbor(1, 15_000_001, "single"),
        _harbor(15, 15_000_001, "single"),
    ]
    partial = [
        {"kind": "harbor_partial", "target": 2026, "agiCents": 9_000_000, "status": "single"},
        {"kind": "harbor_partial", "target": 2026, "taxCents": 900_000, "status": "single"},
        {"kind": "harbor_partial", "target": 2026, "taxCents": 900_000, "agiCents": 9_000_000},
        {"kind": "harbor_partial", "target": 2026, "taxCents": 900_000, "agiCents": 9_000_000, "status": "single"},
        {"kind": "harbor_partial", "target": 2026, "status": "single"},
        {"kind": "harbor_partial", "target": 2026, "taxCents": 0, "agiCents": -500_000, "status": "single"},
    ]
    ledgers = [
        _ledger("single", [300_000, 0, 125_000, 50_000, 0, 9_900, 0], 400_000, 0, 77_700),
        _ledger("mfj", [1, 2, 3, 4, 5, 6, 7], 0, 250_000, 77_700),
        _ledger("mfs", [0, 0, 0, 0, 0, 0, 0], 100_000, 200_000, 0),
        _ledger("hoh", [500_000, 600_000, 0, 0, 1_234_567, 10, 0], 0, 0, 5),
        _ledger("mfs", [0, 0, 0, 0, 0, 0, 0], 0, 0, 0),
        _ledger("single", [0, 0, 0, 0, 0, 0, 45_000], 0, 0, None),
        _ledger("mfj", [10, 0, 0, 0, 0, 0, 0], 0, 0, None),
    ]
    return [*vintages, *charity, *harbors, *partial, *ledgers]
