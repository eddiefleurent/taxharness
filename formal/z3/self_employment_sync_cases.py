"""Replay rows for Schedule C income by owner, Form 1099 routing and joint or separate filing."""

from __future__ import annotations

from common import OASDI_BASES, ROUNDING_MODES

PLAIN = {"scheduleCOwner": "primary", "scheduleCNetProfitCents": 0, "scheduleCExpensesCents": 0, "spouseScheduleCNetProfitCents": 0}


def given(**fields):
    lists = {"form1099Necs": [], "form1099Ks": [], "form1099Miscs": [], "scheduleCBusinesses": []}
    return {**PLAIN, **lists, **fields}


def nec(owner, cents, withheld=0):
    return {"owner": owner, "box1NonemployeeCompensationCents": cents, "box4FedWithheldCents": withheld}


def card(owner, cents, personal=False):
    return {"owner": owner, "box1aGrossAmountCents": cents, "isPersonalOrNonBusiness": personal}


def misc(owner=None, subject=False, withheld=0, **boxes):
    names = {
        "rents": "box1RentsCents", "royalties": "box2RoyaltiesCents", "other": "box3OtherIncomeCents", "fishing": "box5FishingBoatProceedsCents",
        "medical": "box6MedicalHealthCarePaymentsCents", "substitute": "box8SubstitutePaymentsCents",
    }
    row = {"subjectToSeTax": subject, "box4FedWithheldCents": withheld, **{column: boxes.pop(key, 0) for key, column in names.items()}}
    return {**row, **({"owner": owner} if owner else {}), **boxes}


def business(owner, receipts, **costs):
    return {"owner": owner, "grossReceiptsCents": receipts, **costs}


def full(scalar_owner):
    return given(
        scheduleCOwner=scalar_owner, scheduleCNetProfitCents=1_000_051, scheduleCExpensesCents=200_049, spouseScheduleCNetProfitCents=300_150,
        scheduleCBusinesses=[
            business("primary", 500_050, suppliesCents=100_049, homeOfficeCents=10_051), business("spouse", 400_149, wagesCents=50_050),
            business("spouse", 7_000, returnsAndAllowancesCents=1_250, costOfGoodsSoldCents=2_750, otherIncomeCents=375),
        ],
        form1099Necs=[nec("primary", 150_049, 10_003), nec("spouse", 250_051, 20_007), nec("primary", 1_049, 11)],
        form1099Ks=[card("primary", 80_049), card("primary", 90_000, True), card("spouse", 70_051), card("spouse", 9_999, True)],
        form1099Miscs=[
            misc("primary", True, 5_001, rents=10_049, royalties=20_000, other=30_000, substitute=40_000),
            misc("spouse", True, 3_002, rents=5_051, other=15_000), misc("spouse", False, 1_004, rents=6_149, royalties=7_049, other=8_051),
            misc("primary", False, 2_008, rents=12_051, royalties=18_051, other=22_049, substitute=8_000), misc(None, True, 16, other=4_000),
            misc(None, False, 32, medical=64_049, rents=128), misc("primary", False, 64, medical=33_051, box6SubjectToSeTax=False),
            misc(None, False, 128, fishing=5_151, royalties=256),
        ],
    )


def activity_inputs():
    """Each input nets to zero or has one source, so an owner's activity depends on a single line."""
    for owner, other in (("primary", "spouse"), ("spouse", "primary")):
        for cents in (1, 100):
            yield given(scheduleCOwner=owner, scheduleCNetProfitCents=cents)
            yield given(scheduleCOwner=owner, scheduleCNetProfitCents=-cents, form1099Necs=[nec(owner, cents)])
            yield given(scheduleCOwner=owner, scheduleCNetProfitCents=-cents, form1099Ks=[card(owner, cents)])
            yield given(scheduleCOwner=owner, scheduleCNetProfitCents=-cents, form1099Miscs=[misc(owner, True, other=cents)])
            yield given(scheduleCOwner=owner, scheduleCNetProfitCents=cents, scheduleCExpensesCents=cents)
            yield given(scheduleCOwner=owner, scheduleCExpensesCents=cents, form1099Ks=[card(owner, cents)])
            yield given(scheduleCOwner=other, scheduleCNetProfitCents=cents, form1099Necs=[nec(owner, cents)])
            yield given(scheduleCOwner=other, scheduleCNetProfitCents=cents, scheduleCExpensesCents=cents)
            yield given(scheduleCBusinesses=[business(owner, cents)])
            yield given(scheduleCBusinesses=[business(owner, 0, suppliesCents=cents)], form1099Necs=[nec(owner, cents)])
        yield given(scheduleCOwner=owner)
        yield given(scheduleCOwner=owner, form1099Ks=[card(owner, 500, True)])
        yield given(scheduleCOwner=owner, scheduleCBusinesses=[business(owner, 0)])
        yield given(scheduleCOwner=owner, form1099Miscs=[misc(owner, False, 7, rents=300, royalties=100)])
    for cents in (1, 100):
        yield given(spouseScheduleCNetProfitCents=cents)
        yield given(spouseScheduleCNetProfitCents=-cents, form1099Necs=[nec("spouse", cents)])
        yield given(spouseScheduleCNetProfitCents=-cents, form1099Ks=[card("spouse", cents)])
        yield given(spouseScheduleCNetProfitCents=-cents, form1099Miscs=[misc("spouse", True, other=cents)])
        yield given(scheduleCOwner="spouse", scheduleCNetProfitCents=cents, spouseScheduleCNetProfitCents=-cents)


def linked_inputs():
    """1099-NECs linked by id or name, including links that must stay separate income."""
    def shop(key, name, owner, receipts, **extra):
        return {**business(owner, receipts, **extra), "id": key, "businessName": name}

    def slip(owner, cents, link, withheld=7):
        return {**nec(owner, cents, withheld), "scheduleCBusinessId": link}

    for owner, other in (("primary", "spouse"), ("spouse", "primary")):
        mine, theirs = shop("a", "Consulting", owner, 1_049, suppliesCents=51), shop("b", "Consulting", other, 2_000)
        for link in ("a", "Consulting", "b", "missing"):
            yield given(scheduleCBusinesses=[mine, theirs], form1099Necs=[slip(owner, 49, link), slip(owner, 2, link)])
        yield given(scheduleCBusinesses=[mine], form1099Necs=[slip(owner, 150_049, "a"), nec(owner, 250_051, 3)])
        yield given(scheduleCBusinesses=[mine, shop("c", "Consulting", owner, 0)], form1099Necs=[slip(owner, 100, "Consulting")])
        yield given(scheduleCBusinesses=[shop("x", "a", owner, 0), mine], form1099Necs=[slip(owner, 100, "a")])
        for flag in ("statutoryEmployee", "isTraderBusiness"):
            yield given(scheduleCBusinesses=[shop("a", "Consulting", owner, 500, **{flag: True})], form1099Necs=[slip(owner, 100, "a")])


def sparse(owner):
    return {"scheduleCOwner": owner, "scheduleCNetProfitCents": 500_000, "spouseScheduleCNetProfitCents": 100_000}


def wages(owner, box3, box7=None, rrta=None):
    optional = {"box7SocialSecurityTipsCents": box7, "rrtaCompensationCents": rrta}
    return {"owner": owner, "box3SsWagesCents": box3, **{key: cents for key, cents in optional.items() if cents is not None}}


WAGE_SETS = (
    [], [wages("primary", 0)], [wages("primary", 100), wages("spouse", 40)], [wages("primary", 100, 7), wages("primary", 0, None, 13)],
    [wages("spouse", 5_000_049, 20_051), wages("primary", 3_000_051, 0, 900_007), wages("spouse", 1), wages("primary", 250, 125, 0)],
)


def blank_box3_cases():
    """One job leaves Box 3 blank while the owner's other job covers more or less of the Social Security wage base."""
    def job(owner, box1, box3, **extra):
        return {**wages(owner, box3), "box1WagesCents": box1, **extra}

    for year, cap in OASDI_BASES.items():
        for mode in ROUNDING_MODES:
            for covered in (cap - 100, cap - 51, cap - 1, cap, cap + 1, cap + 100):
                yield {
                    "kind": "blankBox3", "year": year, "status": "single", "mode": mode, "primaryProfit": 2_000_000, "spouseProfit": 0,
                    "w2s": [job("primary", 33_301, 0), job("primary", covered, covered)],
                }
    cap = OASDI_BASES[2025]
    jobs = [
        job("primary", 1, 0), job("spouse", 40_000, 0), job("primary", 0, 0), job("spouse", 50_000, 0, rrtaCompensationCents=1),
        job("primary", 60_000, 1), job("spouse", 70_000, cap - 300_000),
    ]
    for status in ("mfj", "mfs"):
        for primary, spouse in ((1_000_000, 900_000), (43_313, 1_000_000), (0, 0), (-5_000, 43_314)):
            yield {
                "kind": "blankBox3", "year": 2025, "status": status, "mode": "cents", "primaryProfit": primary, "spouseProfit": spouse, "w2s": jobs,
            }


def self_employment_sync_cases() -> list[dict]:
    fulls = [full("primary"), full("spouse")]
    rows = [
        {"kind": "summary", "status": status, "mode": mode, "input": entered}
        for entered in fulls for status in ("single", "mfj", "mfs") for mode in ("cents", "wholeDollar")
    ]
    rows += [
        {"kind": "summary", "status": status, "mode": "cents", "input": entered}
        for entered in activity_inputs() for status in ("mfj", "single")
    ]
    rows += [
        {"kind": "summary", "status": status, "mode": mode, "input": entered}
        for entered in linked_inputs() for status in ("mfj", "single") for mode in ("cents", "wholeDollar")
    ]
    profits = [*fulls, sparse("primary"), sparse("spouse"), {**sparse("spouse"), "scheduleCExpensesCents": 50_000}]
    rows += [{"kind": "profit", "joint": joint, "input": entered} for entered in profits for joint in (True, False)]
    rows += [{"kind": "wages", "w2s": w2s} for w2s in WAGE_SETS]
    rows += blank_box3_cases()
    return rows
