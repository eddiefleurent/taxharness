"""Concrete Bun-sync replay cases for Form 7203 S-corporation basis and IRC 704(d) partnership basis."""

from __future__ import annotations


def _loan(balance: int, basis: int, add: int = 0, repay: int = 0, kind: str = "formal_note", held: bool = True) -> dict:
    return {"balance": balance, "basis": basis, "add": add, "repay": repay, "kind": kind, "heldOverOneYear": held}


def _s(
    begin: int, increase: int, dist: int, nonded: int, losses: list, loans: list, *,
    contrib: int = 0, other: int = 0, elect: bool = False, nonded_carry: int = 0,
) -> dict:
    return {
        "kind": "scorp", "begin": begin, "contrib": contrib, "increase": increase, "dist": dist,
        "nonded": nonded, "nondedCarry": nonded_carry, "otherDec": other, "losses": losses, "loans": loans, "elect": elect,
    }


def _p(begin: int, income: int, dist: int, nonded: int, losses: list, *, contrib: int = 0, up: int = 0, down: int = 0) -> dict:
    return {"kind": "partnership", "begin": begin, "contrib": contrib, "liabUp": up, "liabDown": down, "income": income, "dist": dist, "nonded": nonded, "losses": losses}


def form_7203_cases() -> list[dict]:
    return [
        _s(1_000_000, 500_000, 300_000, 100_000, [(1_500_000, 0), (500_000, 0)], [_loan(1_000_000, 1_000_000)]),
        _s(100_000, 0, 250_000, 0, [], []),
        _s(100_000, 0, 0, 300_000, [(400_000, 0)], [_loan(500_000, 500_000)]),
        _s(0, 1_200_000, 0, 0, [], [_loan(2_000_000, 500_000, repay=1_000_000)]),
        _s(0, 900_000, 0, 0, [], [_loan(1_000_000, 0), _loan(2_000_000, 1_000_000)]),
        _s(0, 900_000, 0, 0, [(0, 300_000)], [_loan(1_000_000, 0), _loan(2_000_000, 1_000_000)]),
        _s(0, 1_000_000, 100_000, 50_000, [(200_000, 400_000)], [_loan(1_000_000, 200_000, repay=500_000)], nonded_carry=300_000),
        _s(0, 0, 0, 0, [(700_001, 0), (299_999, 0), (1, 0)], [_loan(333_333, 333_333)]),
        _s(500_000, 0, 0, 0, [(250_000, 250_001)], []),
        _s(200_000, 0, 0, 150_000, [(300_000, 0)], [_loan(100_000, 100_000)], elect=True),
        _s(200_000, 0, 0, 150_000, [(300_000, 0)], [_loan(100_000, 100_000)]),
        _s(200_000, 0, 0, 400_000, [(100_000, 0)], [], elect=True),
        _s(0, 0, 0, 0, [], [_loan(3_000_000, 1_000_000, repay=2_000_000, kind="open_account")]),
        _s(0, 0, 0, 0, [], [_loan(4_000_000, 1_000_000, repay=1_000_000, kind="open_account")]),
        _s(0, 0, 0, 0, [], [_loan(1_000_000, 400_000, repay=500_000, held=False)]),
        _s(0, 0, 0, 0, [(500_000, 0)], [_loan(1_000_000, 1_000_000, kind="guarantee")]),
        _s(0, 0, 0, 0, [(500_000, 0)], [_loan(1_000_000, 1_000_000, add=250_000, repay=100_000)]),
        _s(300_000, 100_000, 50_000, 25_000, [(1, 2), (3, 4), (5, 6), (7, 8)], [_loan(10, 10)], contrib=20_000, other=1_000),
        _s(0, 0, 0, 0, [], []),
        _s(0, 0, 0, 0, [], [_loan(3_000_000, 1_000_000, repay=500_000, kind="open_account")]),
        _s(0, 0, 0, 0, [], [_loan(1, 1, repay=1)]),
        _s(0, 10_000, 0, 0, [], [_loan(100_000, 100_000)]),
        _s(0, 900_000, 0, 0, [], [_loan(1_000_000, 0, kind="guarantee"), _loan(1_000_000, 0)]),
        _s(0, 0, 0, 0, [], [_loan(0, 0, repay=5_000)]),
        _s(0, 0, 0, 0, [], [_loan(1_000_000, 1_000_000, repay=400_000)]),
        _s(0, 0, 0, 0, [(500_000, 0)], [_loan(1_000_000, 900_000, kind="guarantee"), _loan(1_000_000, 900_000, repay=1)]),
        _s(1_000, 0, 0, 0, [(0, 0), (2_000, 0)], [_loan(500, 500), _loan(1_500, 1_000)]),
        _s(0, 600_000, 0, 0, [], [_loan(1_000_000, 400_000, repay=1_000_000), _loan(1_000_000, 400_000)]),
        _s(0, 800_000, 0, 0, [], [_loan(1_000_000, 400_000, repay=400_000), _loan(1_000_000, 400_000)]),
        _s(0, 400_000, 0, 0, [], [_loan(1_000_000, 400_000, repay=400_000), _loan(1_000_000, 400_000)]),
        _s(0, 500_000, 0, 0, [], [_loan(1_000_000, 400_000, repay=500_000), _loan(1_000_000, 700_000, repay=200_000), _loan(1_000_000, 200_000)]),
        _s(0, 900_000, 0, 0, [], [_loan(1_000_000, 400_000, repay=300_000), _loan(1_000_000, 500_000), _loan(1_000_000, 500_000)]),
        _s(0, 700_000, 0, 0, [], [_loan(1_000_000, 400_000, add=200_000, repay=600_000), _loan(1_000_000, 400_000)]),
        _s(0, 10, 0, 0, [], [_loan(100, 95, repay=11), _loan(100, 95)]),
        _s(0, 50_000, 0, 0, [], [_loan(100_000, 50_000, repay=1), _loan(100_000, 50_000)]),
        _s(0, 50_000, 0, 0, [], [_loan(100_000, 49_999, repay=1), _loan(100_000, 50_000)]),
        _s(0, 50_000, 0, 0, [], [_loan(100_000, 0, add=100_000, repay=1), _loan(100_000, 0)]),
        _s(0, 50_000, 0, 0, [], [_loan(100_000, 0, add=99_999, repay=1), _loan(100_000, 0)]),
        _p(1_000_000, 200_000, 300_000, 50_000, [(1_200_000, 0), (300_000, 0)]),
        _p(100_000, 0, 400_000, 0, [(50_000, 0)]),
        _p(0, 0, 0, 0, [(10_000, 5_000)], up=12_000),
        _p(500_000, 0, 0, 0, [(100_000, 0)], down=450_000),
        _p(300_000, 0, 0, 400_000, [(100_000, 0)], contrib=50_000),
        _p(999_999, 1, 0, 0, [(333_333, 0), (333_333, 0), (333_334, 1)]),
    ]


def _a(ordinary: int, begin: int, *, disposition: int = 0, oi: int = 0, od: int = 0, pn: int = 0, inc: int = 0, dec: int = 0, pa: int = 0, pr: int = 0) -> dict:
    return {
        "ordinary": ordinary, "disposition": disposition, "otherIncome": oi, "otherDed": od, "priorNonded": pn,
        "begin": begin, "inc": inc, "dec": dec, "priorAllowed": pa, "priorRecapture": pr,
    }


def form_6198_cases() -> list[dict]:
    return [
        _a(-1_000_000, 600_000, inc=100_000, dec=200_000, pa=400_000),
        _a(400_000, 0, pn=300_000),
        _a(-100_000, 200_000, dec=500_000, pa=1_000_000, pr=800_000),
        _a(-100_000, 200_000, dec=500_000, pa=1_000_000, pr=0),
        _a(-100_000, 200_000, dec=500_000, pa=100_000, pr=200_000),
        _a(-600_000, 300_000, disposition=-200_000, oi=200_000),
        _a(-600_000, 300_000, disposition=200_000, od=100_000),
        _a(0, 0, disposition=-300_000, od=100_000, pn=50_000, inc=250_000),
        _a(-500_000, 500_000),
        _a(-500_001, 500_000),
        _a(-499_999, 500_000),
        _a(0, 100_000, dec=100_000, pa=50_000),
        _a(0, 100_000, dec=100_001, pa=50_000),
        _a(0, 100_000, dec=100_001, pa=50_000, pr=50_000),
        _a(0, 100_000, dec=100_002, pa=50_001, pr=50_000),
        _a(300_000, 0, disposition=-200_000, od=200_000),
        _a(-1, 0, disposition=1, oi=1, od=1),
        _a(-700_001, 299_999, disposition=-299_999, oi=1),
        _a(1, 0, disposition=-1, inc=1),
        _a(-2, 1, disposition=2, dec=0),
        {**_a(-2_000_000, 1_000_000, disposition=-1_000_000), "section1231Loss": 1_000_000, "taxPref": 500_000},
        {**_a(-500_000, 2_500_000, disposition=-1_000_000), "section1231Loss": 1_000_000, "taxPref": 500_000},
        {**_a(-500_000, 1_500_000, disposition=-1_000_000), "section1231Loss": 1_000_000, "taxPref": 500_000},
        {
            **_a(-200_000, 1_500_000, disposition=-300_000, od=100_000, pn=1_000_000),
            "section1231Loss": 400_000,
            "taxPref": 200_000,
            "priorCarryovers": {"capital": 250_000, "section1231": 350_000, "ordinary": 200_000, "taxPreference": 100_000},
        },
        {
            **_a(0, 3_000_000, pn=0),
            "priorCarryovers": {"capital": 100_000, "section1231": 200_000, "ordinary": 300_000, "taxPreference": 400_000},
        },
        {
            **_a(0, 250_000, pn=100_000),
            "taxPref": 200_000,
            "priorCarryovers": {"capital": 0, "section1231": 0, "ordinary": 0, "taxPreference": 100_000},
        },
    ]


def _m(amt: int, available: int, used: int, net_regular: int, tmt: int, excl: int, regular: int, **extra) -> dict:
    return {"amt": amt, "available": available, "used": used, "netRegular": net_regular, "tmt": tmt, "exclusionTmt": excl, "regularForAmt": regular, **extra}


def form_8801_cases() -> list[dict]:
    lot = {"id": "lot", "dateAcquired": "2022-03-01", "dateSold": "2025-06-01"}
    return [
        _m(748_830, 0, 0, 4_000_000, 4_748_830, 303_940, 4_000_000),
        _m(500_000, 0, 0, 4_000_000, 4_500_000, 4_200_000, 4_000_000),
        _m(500_000, 0, 0, 4_000_000, 4_500_000, 4_500_000, 4_000_000),
        _m(0, 748_830, 135_602, 5_000_000, 4_864_398, 0, 5_000_000),
        _m(0, 100_000, 100_000, 6_000_000, 4_000_000, 3_000_000, 6_000_000),
        _m(0, 0, 0, 1_000_000, 900_000, 800_000, 1_000_000),
        _m(1, 0, 0, 0, 1, 0, 0),
        _m(10, 0, 0, 100, 110, 101, 100),
        _m(10, 0, 0, 100, 110, 100, 100),
        _m(0, 1, 0, 100, 100, 0, 100),
        _m(0, 0, 0, 0, 0, 0, 0, prefs={"depreciation": 12_345, "passive": -2_000, "lossLimitations": 300, "idc": 450, "other": 99}, otherPrefs=60_000),
        _m(0, 0, 0, 0, 0, 0, 0, prefs={"depreciation": 12_345, "passive": -2_049, "idc": 151, "other": 50}, otherPrefs=60_000, mode="wholeDollar"),
        _m(0, 0, 0, 0, 0, 0, 0, otherPrefs=-7_000),
        _m(0, 0, 0, 0, 0, 0, 0, facts=[{"lotId": "lot", "plan": "iso"}], lots=[lot]),
        _m(0, 0, 0, 0, 0, 0, 0, facts=[{"lotId": "lot", "plan": "nso"}], lots=[lot]),
        _m(0, 0, 0, 0, 0, 0, 0, facts=[{"lotId": "lot", "plan": "iso", "acquiredDate": "2025-01-10"}], lots=[lot]),
        _m(0, 0, 0, 0, 0, 0, 0, facts=[{"lotId": "lot", "plan": "iso"}], lots=[{"id": "lot", "dateAcquired": "2025-01-10", "dateSold": "2025-06-01"}]),
        _m(0, 0, 0, 0, 0, 0, 0, facts=[{"lotId": "lot", "plan": "iso"}], lots=[{"id": "lot", "dateAcquired": "2024-12-31"}]),
        _m(0, 0, 0, 0, 0, 0, 0, facts=[{"lotId": "other", "plan": "iso", "acquiredDate": "2020-01-01"}], lots=[lot]),
        _m(0, 0, 0, 0, 0, 0, 0, facts=[{"lotId": "lot", "plan": "iso", "acquiredDate": "2024-01-01"}], lots=[lot]),
        _m(0, 0, 0, 0, 0, 0, 0, facts=[{"lotId": "lot", "plan": "iso", "acquiredDate": "1999-12-31"}], lots=[{"id": "lot", "dateSold": "2000-01-10"}]),
        _m(0, 0, 0, 0, 0, 0, 0, facts=[{"lotId": "lot", "plan": "iso"}], lots=[{"id": "lot", "dateSold": "2025-01-10"}]),
        _m(0, 3, 0, 0, 0, 0, 0, noNetRegular=True),
    ]
