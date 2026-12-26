"""Replay rows for Schedule C income by owner, Form 1099 routing and joint or separate filing."""

from __future__ import annotations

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


def sparse(owner):
    return {"scheduleCOwner": owner, "scheduleCNetProfitCents": 500_000, "spouseScheduleCNetProfitCents": 100_000}


def wages(owner, box3, box7=None, rrta=None):
    optional = {"box7SocialSecurityTipsCents": box7, "rrtaCompensationCents": rrta}
    return {"owner": owner, "box3SsWagesCents": box3, **{key: cents for key, cents in optional.items() if cents is not None}}


WAGE_SETS = (
    [], [wages("primary", 0)], [wages("primary", 100), wages("spouse", 40)], [wages("primary", 100, 7), wages("primary", 0, None, 13)],
    [wages("spouse", 5_000_049, 20_051), wages("primary", 3_000_051, 0, 900_007), wages("spouse", 1), wages("primary", 250, 125, 0)],
)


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
    profits = [*fulls, sparse("primary"), sparse("spouse"), {**sparse("spouse"), "scheduleCExpensesCents": 50_000}]
    rows += [{"kind": "profit", "joint": joint, "input": entered} for entered in profits for joint in (True, False)]
    rows += [{"kind": "wages", "w2s": w2s} for w2s in WAGE_SETS]
    return rows
