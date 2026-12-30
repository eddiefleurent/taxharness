"""Concrete Bun-sync replay cases for the Schedule K-1 basis, at-risk and routing waterfall."""

from __future__ import annotations


def _c(
    form: str, k1: dict, *, basis: dict | None = None, at_risk: dict | None = None, re_pro: bool = False, unlinked: bool = False,
    f4797: int = 0,
) -> dict:
    case = {"form": form, "k1": k1, "rePro": re_pro, "unlinked": unlinked, "f4797": f4797}
    if basis is not None:
        case["basis"] = basis
    if at_risk is not None:
        case["atRisk"] = at_risk
    return case


def schedule_k1_cases() -> list[dict]:
    return [
        _c("1120S", {"ordinary": -100_000, "material": True}, basis={"begin": 100_000}, at_risk={"ordinary": 50_000}),
        _c("1065", {"ordinary": -1000}, basis={"begin": 1000}, at_risk={"ordinary": 500, "deductions": 500, "begin": 500}),
        _c("1065", {"lt": -1000}, basis={"begin": 1000}, at_risk={"disposition": -3000, "begin": 2000}),
        _c("1065", {"lt": -1000}, basis={"begin": 1000}, at_risk={"disposition": 500}),
        _c("1120S", {"material": True}, basis={"begin": 5000, "carryPref": 5000}, at_risk={"begin": 2500}),
        _c("1120S", {"ordinary": -2_500_000, "interest": 50_000, "lt": 300_000, "material": True}, basis={"begin": 1_000_000}, at_risk={"begin": 1_000_000}),
        _c("1120S", {"ordinary": -800_000, "rental": -200_000, "s179": 100_000, "material": True}, basis={"begin": 500_000, "dist": 100_000}),
        _c("1120S", {"ordinary": -800_000, "s179": 100_000}, basis={"begin": 500_000, "carryOrd": 300_000}),
        _c("1120S", {"ordinary": 400_000, "divs": 30_000, "qualified": 20_000, "dist": 900_000, "nonded": 10_000}, basis={"begin": 300_000}),
        _c("1065", {"ordinary": -600_000, "gp": 200_000, "material": True, "se": 400_000}, basis={"begin": 250_000}),
        _c("1065", {"ordinary": -600_000, "st": -100_000, "lt": -300_000}, basis={"begin": 250_000}),
        _c("1065", {"st": -100_000, "lt": -300_000, "material": True}, basis={"begin": 200_001}),
        _c("1065", {"st": 50_000, "lt": -30_000, "s1231": -40_000, "material": True}, basis={"begin": 60_000}),
        _c("1065", {"s1231": 70_000, "otherRental": -20_000}, basis={"begin": 0}),
        _c("1065", {"rental": -500_000, "material": True}, basis={"begin": 1_000_000}, re_pro=True),
        _c("1065", {"rental": -500_000, "material": True}, basis={"begin": 1_000_000}),
        _c("1065", {"rental": 300_000, "ordinary": -100_000}, basis={"begin": 0}),
        _c("1065", {"other": -50_000, "otherDed": 20_000, "foreign": 5_000, "material": True}, basis={"begin": 40_000}),
        _c("1065", {"other": 90_000, "royalties": 10_000, "taxExempt": 3_000}, basis={"begin": 0, "nonded": 1_000}),
        _c("1065", {"ordinary": -300_000, "foreign": 4_000, "divs": 0}, basis={"begin": 0}),
        _c("1120S", {"ordinary": -300_000, "amt": -12_000, "qbi": -300_000}),
        _c("1120S", {"ordinary": -300_000}, basis={"begin": 900_000}, unlinked=True),
        _c("1041", {"ordinary": -100_000, "interest": 40_000, "lt": 200_000}, basis={"begin": 0}, at_risk={"begin": 0}),
        _c("1041", {"rental": 100_000, "amt": 7_000}),
        _c("1120S", {"ordinary": -1_000_000, "material": True}, basis={"begin": 2_000_000}, at_risk={"begin": 200_000, "inc": 100_000, "dec": 50_000}),
        _c("1065", {"ordinary": 200_000, "qbi": 200_000, "material": True}, basis={"begin": 500_000}, at_risk={"begin": 300_000, "priorNonded": 150_000}),
        _c("1120S", {"ordinary": -1_000_000, "lt": 100_000, "material": True}, basis={"begin": 2_000_000}, at_risk={"begin": 0, "priorNonded": 150_000}),
        _c("1120S", {"ordinary": 600_000, "material": True}, basis={"begin": 0}, at_risk={"begin": 0, "priorNonded": 150_000}),
        _c("1120S", {"ordinary": -100_000}, basis={"begin": 500_000}, at_risk={"begin": 100_000, "dec": 300_000, "priorAllowed": 150_000}),
        _c("1065", {"ordinary": -700_000, "rental": -300_000, "s179": 200_000}, basis={"begin": 800_000}, at_risk={"begin": 450_000}),
        _c("1065", {"ordinary": -1, "rental": -1, "otherRental": -1, "s179": 1}, basis={"begin": 2}),
        _c("1065", {"ordinary": 1, "other": 1, "st": 1, "lt": 1, "s1231": 1, "rental": 1, "otherRental": 1}, basis={"begin": 0}),
        _c("1120S", {"ordinary": -500_000, "other": 200_000, "material": True}, basis={"begin": 100_000}, at_risk={"begin": 100_000}),
        _c("1065", {"ordinary": -400_000, "material": False}, basis={"begin": 500_000}, at_risk={"begin": 0}),
        _c("1120S", {"ordinary": 300_000, "material": True}),
        _c("1065", {"ordinary": -1, "material": True}),
        _c("1065", {"st": -100_000, "lt": 20_000, "material": True}, basis={"begin": 500_000}),
        _c("1065", {"st": 20_000, "lt": -100_001, "material": True}, basis={"begin": 500_000}),
        _c("1120S", {"ordinary": 1_000, "ein": "12-3456789"}, basis={"begin": 0}),
        _c("1065", {"gp": 1, "material": True}),
        _c("1065", {"se": 1, "material": True}),
        _c("1065", {"royalties": 1, "material": True}),
        _c("1065", {"qbi": 1, "material": True}),
        _c("1065", {"otherDed": 1, "material": True}),
        _c("1065", {"interest": 1, "divs": 1, "material": True}),
        _c("1065", {"foreign": 1, "material": True}),
        _c("1120S", {"amt": 1, "material": True}),
        _c("1065", {"ordinary": -50_000, "dist": 10_000, "material": True}, basis={"begin": 100_000, "dist": 5_000}),
        _c("1120S", {"ordinary": -50_000, "dist": 10_000, "material": True}, basis={"begin": 100_000, "dist": 5_000}),
        _c("1065", {"gp": 300_000, "gpS": 200_000, "gpC": 100_000, "se": 500_000, "limited": True}),
        _c("1065", {"gp": 300_000, "gpS": 200_000, "gpC": 100_000, "limited": True, "owner": "spouse"}),
        _c("1065", {"gp": 300_000, "limited": True}),
        _c("1065", {"gp": 300_000, "se": 450_000, "limited": True}),
        _c("1065", {"gp": 300_000, "se": 250_000, "limited": True}),
        _c("1065", {"gp": 300_000, "se": -50_000, "limited": True}),
        _c("1065", {"ordinary": 500_000, "gp": 100_000, "s179": 50_000, "material": True}),
        _c("1065", {"ordinary": 500_000, "s179": 50_000, "material": True}, basis={"begin": 10_000}),
        _c("1065", {"gp": 1}),
        _c("1065", {"ordinary": 1}),
        _c("1065", {"ordinary": -200_000, "se": -200_000, "material": True}),
        _c("1065", {"ordinary": 400_000, "se": 380_000, "s179": 30_000, "owner": "spouse", "material": True}, basis={"begin": 20_000}),
        _c("1120S", {"ordinary": 400_000, "se": 100_000, "material": True}),
        _c("1041", {"se": -1}),
        _c("1065", {"gp": 200_000, "gpS": 200_000, "limited": True}),
        _c("1065", {"gp": 1, "gpC": 1, "se": 1, "limited": True}),
        _c("1065", {"gp": 1, "gpS": 1, "limited": True}),
        _c("1065", {"gp": 300_000, "se": 300_001, "limited": True}),
        _c("1065", {"limited": True}),
        _c("1065", {"gp": 1, "limited": True}),
        _c("1065", {"royalties": 25_000, "owner": "spouse", "material": True}),
        _c("1120S", {"ordinary": 100_000, "char": 30_000, "inv": 20_000, "material": True}, basis={"begin": 0}),
        _c("1065", {"ordinary": -100_000, "char": 30_000, "inv": 20_000}, basis={"begin": 60_000}),
        _c("1065", {"divs": 40_000, "qualified": 10_000, "reit": 15_000, "material": True}),
        _c("1065", {"ordinary": 500_000, "qbi": 480_000, "w2": 100_000, "ubia": 900_000, "sstb": True, "material": True}),
        _c("1120S", {"ordinary": -800_000, "qbi": -800_000, "w2": 50_000, "material": True}, basis={"begin": 300_000}),
        _c("1120S", {"ordinary": -800_000, "s179": 100_000, "qbi": -900_000}, basis={"begin": 300_000}, at_risk={"begin": 200_000}),
        _c("1120S", {"ordinary": 200_000, "qbi": 200_000, "material": True}, basis={"begin": 0, "carryOrd": 150_000}),
        _c("1065", {"ordinary": 60_000, "ptp": 60_000}),
        _c("1065", {"ptp": -20_000, "w2": 1}),
        _c("1065", {"ubia": 1}),
        _c("1065", {"qbi": 1, "other": -1, "otherRental": -1, "rental": -1}, basis={"begin": 0}),
        _c("1065", {"char": 1, "inv": 1, "material": True}),
        _c("1065", {"s1231": -40_000}, f4797=10_000),
        _c("1065", {"s1231": -5}),
        _c("1065", {"s1231": -40_000}, f4797=-10_000),
        _c("1065", {"s1231": -1}, f4797=1),
        _c("1065", {"s1231": 55_000, "ordinary": -70_000}, basis={"begin": 500_000}),
        _c("1120S", {"s1231": 55_000, "material": True}),
        _c("1065", {"s1231": 1, "material": True}),
        _c("1065", {"s1231": -30_000, "material": True}, f4797=50_000),
        _c("1065", {"s1231": -60_000, "ordinary": 10_000}, basis={"begin": 20_000}, f4797=5_000),
        _c("1120S", {"material": True}, basis={"begin": 5_000_000, "carryCap": 5_000_000}),
        _c("1065", {"lt": -1_000_000, "material": True}, basis={"begin": 6_000_000, "carryCap": 5_000_000}),
        _c("1065", {"st": -100_000, "lt": 40_000, "material": True}, basis={"begin": 500_000, "carryCap": 200_000}),
        _c("1120S", {"material": True}, basis={"begin": 1, "carryCap": 1}),
        _c("1065", {"st": -100_000, "lt": -200_000, "material": True}, basis={"begin": 150_000, "carryCap": 50_000}),
        _c("1065", {"rental": -100_000, "material": True}, basis={"begin": 5_000_000}, at_risk={"begin": 5_000_000, "priorNonded": 3_000_000}),
        _c("1065", {"rental": -100_000, "material": True}, basis={"begin": 5_000_000}, at_risk={"begin": 5_000_000, "priorNonded": 3_000_000}, re_pro=True),
        _c("1065", {"rental": 500_000, "material": True}, basis={"begin": 0}, at_risk={"begin": 0, "priorNonded": 300_000}),
        _c("1065", {"otherRental": -50_000, "material": True}, basis={"begin": 500_000}, at_risk={"begin": 500_000, "priorNonded": 200_000}),
        _c("1065", {"otherRental": 50_000, "material": True}, basis={"begin": 0}, at_risk={"begin": 0, "priorNonded": 25_000}),
        _c("1065", {"material": True}, basis={"begin": 500_000}, at_risk={"begin": 500_000, "priorNonded": 100_000}),
        _c("1065", {"ordinary": -100_000, "rental": -300_000, "material": True}, basis={"begin": 5_000_000}, at_risk={"begin": 5_000_000, "priorNonded": 1_000_000}),
        _c("1065", {"ordinary": 1, "rental": 1, "material": True}, basis={"begin": 0}, at_risk={"begin": 0, "priorNonded": 1}),
        _c("1065", {"ordinary": -100_000, "rental": -300_000, "material": False}, basis={"begin": 5_000_000}, at_risk={"begin": 5_000_000, "priorNonded": 1_000_000}),
        _c("1065", {"ordinary": -100_000, "rental": -300_000, "material": True}, basis={"begin": 5_000_000}, at_risk={"begin": 5_000_000, "priorNonded": 1_000_000}, re_pro=True),
        _c("1065", {"ordinary": -100_000, "rental": -300_000, "material": True}, basis={"begin": 5_000_000}, at_risk={"begin": 5_000_000, "priorNonded": 0}),
        _c("1065", {"other": 200_000, "rental": 200_000, "material": True}, basis={"begin": 0}, at_risk={"begin": 0, "priorNonded": 100_001}),
        _c("1065", {"other": -100_000, "otherRental": -100_000, "material": True}, basis={"begin": 0}, at_risk={"begin": 500_000, "priorNonded": 100_000}),
        _c("1120S", {"lt": -1_000_000, "s1231": -1_000_000, "ordinary": -2_000_000, "material": True}, basis={"begin": 5_000_000}, at_risk={"begin": 1_000_000}),
        _c("1120S", {"ordinary": -1_000_000, "char": 980_000, "foreign": 20_000, "material": True}, basis={"begin": 5_000_000}, at_risk={"begin": 1_000_000}),
        _c(
            "1120S", {"ordinary": 500_000, "qbi": 500_000, "material": True}, basis={"begin": 5_000_000},
            at_risk={"begin": 3_000_000, "priorNonded": 3_500_000, "priorCarryovers": {"capital": 500_000, "section1231": 1_000_000, "ordinary": 1_500_000, "taxPreference": 500_000}},
        ),
        _c(
            "1065", {"ordinary": -100_000, "s1231": -200_000, "lt": -300_000, "material": False}, basis={"begin": 5_000_000},
            at_risk={"begin": 500_000, "priorNonded": 400_000, "priorCarryovers": {"capital": 100_000, "section1231": 200_000, "ordinary": 100_000, "taxPreference": 0}},
        ),
        _c("1065", {"rental": 100_000, "qbi": 100_000, "material": True}, basis={"begin": 500_000, "carryPref": 60_000}),
        _c("1065", {"rental": 100_000, "qbi": 100_000, "material": True}, basis={"begin": 500_000, "carryPref": 60_000}, re_pro=True),
        _c(
            "1065", {"otherRental": 100_000, "qbi": 100_000, "material": True}, basis={"begin": 500_000},
            at_risk={"begin": 500_000, "priorNonded": 40_000, "priorCarryovers": {"taxPreference": 40_000}},
        ),
        _c(
            "1065", {"ordinary": 100_000, "rental": 300_000, "material": True}, basis={"begin": 500_000, "carryPref": 80_000},
            at_risk={"begin": 500_000},
        ),
    ]


def k1_self_employment_cases() -> list[dict]:
    cases = []
    for mode in ("cents", "wholeDollar"):
        for status, p_other, s_other, p_box3, s_box3, k1s in (
            ("single", 0, 0, 0, 0, [{"se": 5_000_050}]),
            ("single", 2_000_025, 0, 0, 0, [{"se": 3_000_075}, {"se": -1_000_049}]),
            ("single", -1_500_000, 0, 0, 0, [{"se": 2_000_000}]),
            ("single", 0, 0, 17_000_000, 0, [{"se": 12_345_678}]),
            ("single", 0, 0, 0, 0, [{"se": 43_000}, {"se": 100, "owner": "spouse"}]),
            ("single", 1_000_000, 0, 0, 0, [{"se": -2_000_000}]),
            ("mfj", 500_000, 0, 0, 16_000_000, [{"se": 4_000_000, "owner": "spouse"}, {"se": 100_000}]),
            ("mfj", 0, 30_000_000, 0, 0, [{"se": 30_000_000, "owner": "spouse"}, {"se": -40_050}]),
            ("mfj", 0, 0, 0, 0, []),
            ("mfj", 4_000_000, 0, 0, 0, [{"bare": True}, {"se": 2_000_000, "bareOwner": True}, {"se": 1_000_000, "owner": "spouse"}]),
            ("mfj", 0, 0, 0, 0, [{"se": 1_000_000, "owner": "spouse"}, {"se": -300_000, "owner": "spouse"}]),
            ("single", 0, 0, 0, 0, [{"se": 1_000_000, "owner": "spouse"}, {"se": -300_000, "owner": "spouse"}]),
        ):
            cases.append({
                "mode": mode, "status": status, "year": 2025, "pOther": p_other, "sOther": s_other,
                "pBox3": p_box3, "sBox3": s_box3, "k1s": k1s,
            })
    cases.extend([
        {"mode": "cents", "status": "single", "year": 2025, "pOther": 0, "sOther": 0, "pExtraSe": 85_000, "pBox3": 0, "sBox3": 0, "k1s": [{"se": 10_000}]},
        {"mode": "cents", "status": "single", "year": 2025, "pOther": 10_000, "sOther": 0, "pExtraSe": 85_000, "pBox3": 0, "sBox3": 0, "k1s": [{"se": 0}]},
    ])
    return cases


def _q(k1s, *, activities=(), half=0, spouse_half=0, user=(), src=None, inp=None, reit=0, ebl=0):
    return {
        "k1s": list(k1s), "activities": list(activities), "halfSe": half, "primaryHalfSe": half, "spouseHalfSe": spouse_half,
        "userTrades": list(user),
        "sources": src or {"c": 0, "f": 0, "active": False, "w2": 0, "ubia": 0},
        "input": inp or {"w2": 0, "ubia": 0, "sstb": False, "material": True}, "reit": reit, "ebl": ebl,
    }


def _k(qbi, *, kid=None, se=None, owner=None, w2=0, ubia=0, ptp=0, trade=True, sstb=False, material=True):
    k = {"w2": w2, "ubia": ubia, "qbi": {"trade": trade, "qbiCents": qbi, "ptp": ptp, "sstb": sstb, "material": material}}
    if kid is not None:
        k["id"] = kid
    if se is not None:
        k["se"] = se
    if owner is not None:
        k["owner"] = owner
    return k


def k1_qbi_cases() -> list[dict]:
    plain = {"w2": 0, "ubia": 0}
    return [
        _q([_k(800_000, kid="a", se=500_000, w2=100_000)], half=35_000),
        _q([_k(400_000, kid="a", se=300_000), _k(200_000, kid="b", se=100_001), _k(50_000, kid="c", se=-5)], half=28_257,
           src={"c": 300_000, "f": -20_000, "active": True, "w2": 50_000, "ubia": 70_000}),
        _q([_k(5_000_000, kid="qbi", se=5_000_000), {"w2": 0, "ubia": 0, "se": 10_000_000}], half=1_059_716),
        _q(
            [
                _k(5_000_000, kid="p1", se=5_000_000, owner="primary"),
                {"w2": 0, "ubia": 0, "se": 5_000_000, "owner": "spouse"},
                _k(4_000_000, kid="s1", se=5_000_000, owner="spouse"),
            ],
            half=353_239,
            spouse_half=706_478,
        ),
        _q([_k(100_000, kid="t1", se=200_000), _k(90_000, kid="b", se=100_000)], user=["t1"], half=21_000),
        _q([_k(10_000, kid="p", se=2, owner="primary"), _k(10_000, kid="s", se=2, owner="spouse")], half=2, spouse_half=0),
        _q([_k(-400_000, kid="a", material=False), plain], activities=[{"index": 0, "prior": 100_000, "disallowed": 300_000}]),
        _q([_k(100_000, kid="t1"), _k(90_000, kid="b")], user=["t1"]),
        _q([_k(0, trade=False, ptp=-50_000)], reit=20_000),
        _q([_k(0, trade=False, ptp=-50_000)], reit=50_000),
        _q([_k(-10_000, kid="a")], ebl=1),
        _q([_k(10_000, kid="a")], src={"c": 0, "f": 0, "active": True, "w2": 1, "ubia": 2},
           inp={"w2": 7, "ubia": 9, "sstb": True, "material": False}),
        _q([_k(10_000)], src={"c": 5, "f": 0, "active": False, "w2": 0, "ubia": 0}),
        _q([_k(10_000, sstb=True, material=False)], src={"c": 0, "f": 0, "active": False, "w2": 4, "ubia": 4}),
        _q([plain, _k(30_000, kid="z", se=1)], activities=[{"index": 1, "prior": 5, "disallowed": 0}, {"index": 0, "prior": 9}], half=1),
        _q([]),
        _q([plain], reit=-1, ebl=5),
        _q([_k(30_000, kid="p")], activities=[{"index": 0, "kind": "passive_activity", "prior": 7}, {"index": 0, "prior": 3, "disallowed": 1}]),
        _q([_k(30_000, kid="p"), _k(20_000, kid="q", se=-4)], half=1),
        _q([_k(30_000)], src={"c": 1, "f": 0, "active": True, "w2": 5, "ubia": 6}, inp={"w2": 1, "ubia": 1, "sstb": False, "material": True}),
    ]
