"""Schedule D replay rows: every printed line and routed form, loss limits, carryovers and spouse-owned lots."""

from __future__ import annotations

from passthrough_cases import _loan, _p, _s
from wash_matching_sync import day, lot

MODES = ("cents", "wholeDollar")
ROUTED_FIELDS = tuple(
    f"{form}{term}{suffix}"
    for form, suffix in (
        ("form6252", "TermGainCents"), ("form8824", "TermGainCents"), ("form6781", "TermGainLossCents"), ("section1244", "TermLossCents"),
        ("involuntaryConversion", "TermGainCents"), ("capitalLossSpecial", "TermLossCents"), ("form4684", "TermGainCents"),
        ("qofInclusion", "TermGainCents"), ("giftAnnuity", "TermGainCents"),
    )
    for term in ("Short", "Long")
)
CASUALTY = "form4684Section1231GainCents"
LOSSES = ("form6781", "section1244", "capitalLossSpecial")


def row(**fields):
    base = {
        "kind": "summary", "year": 2025, "status": "single", "mode": "cents", "lots": [], "k1": [0, 0], "carryovers": [0, 0], "form4797": 0,
        "prior1231": 0, "distributions": 0, "sCorps": [], "partnerships": [], "taxable": 10_000_000,
    }
    return {**base, **fields}


def sale(term, line, proceeds, basis, *, source="1099-b", **fields):
    return {
        "term": term, "source": source, "covered": line == 0, "reportedOn1099B": line != 2, "proceedsCents": proceeds,
        "costBasisCents": basis, "washSaleDisallowedCents": 0, **fields,
    }


def routed_form_rows():
    distinct = {key: (-1 if key.startswith(LOSSES) else 1) * (100_003 + 7_919 * index) for index, key in enumerate((*ROUTED_FIELDS, CASUALTY))}
    return [
        row(),
        row(extras={}),
        row(homeSale=[0, 0], extras=dict.fromkeys((*ROUTED_FIELDS, CASUALTY), 0)),
        row(homeSale=[1, 1], extras=dict.fromkeys((*ROUTED_FIELDS, CASUALTY), 1)),
        row(homeSale=[1, 0]),
        row(homeSale=[0, 1]),
        row(homeSale=[45_600, 78_900], extras=distinct, distributions=33_300, k1=[12_000, -7_000], carryovers=[2_100, 4_300]),
        *[row(extras={key: 1}) for key in (*ROUTED_FIELDS, CASUALTY)],
        *[row(extras={key: -1}) for key in ROUTED_FIELDS if key.startswith(LOSSES)],
    ]


def printed_line_rows(mode):
    each_line = [
        sale(term, line, 100_049 + 20_011 * line, 80_050 + 9_973 * line, source=source)
        for term in ("short", "long") for line in range(3) for source in ("1099-b", "crypto")
    ]
    adjusted = [
        sale("short", 0, 90_049, 100_099, washSaleDisallowedCents=5_025),
        sale("short", 1, 90_049, 100_099, washSaleDisallowedCents=25_000, esppOrdinaryIncomeCents=2_051),
        sale("short", 2, 50_000, 40_000, adjustmentCents=-1_050, adjustmentCode="B"),
        sale("long", 0, 90_050, 100_051, adjustmentCents=3_049, adjustmentCode="W"),
        sale("long", 1, 70_051, 60_049, basisReductionCents=149),
        sale("long", 2, 20_049, 90_051, washSaleDisallowedCents=1_051, washBasisAdjustmentCents=50),
    ]
    pennies = [sale("short", 0, 1_040, 940) for _ in range(5)] + [sale("long", 1, 1_060, 960) for _ in range(5)]
    return [
        row(mode=mode, lots=[
            sale(term, 1, 90_000, 85_000, source=source, adjustmentCode=code, adjustmentCents=amount, washSaleDisallowedCents=wash),
        ])
        for term in ("short", "long") for source in ("1099-b", "crypto")
        for code, amount, wash in (("B", -15_000, 0), ("BW", -9_000, 6_000))
    ] + [
        row(mode=mode, lots=each_line), row(mode=mode, lots=adjusted), row(mode=mode, lots=pennies),
        *[row(mode=mode, lots=[found]) for found in (*each_line[::2], *adjusted)],
        row(mode=mode, k1=[149, 250], carryovers=[151, 349], distributions=700),
        row(mode=mode, k1=[-150, -49], carryovers=[50, 51]),
    ]


def business_property_rows(mode):
    return [
        *[
            row(mode=mode, form4797=business, prior1231=prior, extras={CASUALTY: casualty})
            for business, prior, casualty in (
                (1, 1, 0), (2, 1, 0), (149, 0, 149), (150, 100, 150), (500_050, 200_049, 0), (500_050, 700_000, 0), (-90_050, 5_000, 40_049),
                (-90_050, 5_000, 140_049), (-100, 0, 0), (0, 0, 60_051),
            )
        ],
        row(mode=mode, form4797=-100), row(mode=mode, form4797=75_050, prior1231=25_049),
        *[
            row(mode=mode, partnerships=[{**_p(0, 0, cents, 0, []), "long": held}])
            for cents in (1, 150, 40_049) for held in (False, True)
        ],
        row(mode=mode, sCorps=[_s(0, 0, 0, 0, [], [_loan(2_000_000, 500_000, repay=1_000_050, kind="open_account")])]),
        row(mode=mode, sCorps=[{**_s(100, 0, 60_149, 0, [], []), "long": False}], partnerships=[_p(100, 0, 90_250, 0, [])], form4797=-20_050),
    ]


def loss_limit_rows():
    nets = (
        (-299_999, 0), (-300_000, 0), (-300_001, 0), (0, -300_001), (-149_999, 0), (-150_001, 0), (-500_000, -400_000), (-500_000, 200_000),
        (200_000, -900_000), (-100_000, -100_000), (0, 0), (0, -1), (-1, 0), (1, -1),
    )
    return [
        *[row(status=status, k1=list(net)) for status in ("single", "mfj", "hoh", "mfs") for net in nets],
        *[
            row(status=status, carryovers=[700_000, 800_000], k1=[250_000, 0], taxable=taxable)
            for status in ("single", "mfs") for taxable in (-500_000, -300_000, -299_999, -150_000, -100_000, -1, 0, 1)
        ],
        *[row(year=year, status=status, carryovers=[200_000, 300_000]) for year in (2022, 2023, 2024, 2026) for status in ("mfj", "mfs")],
    ]


def owner_rows():
    mine, theirs = {"owner": "primary"}, {"owner": "spouse"}
    loss = lot("a", **mine)
    spouse_loss = lot("s", "B", 100, 200, 3, 57, **theirs)
    pairs = [
        ([loss], []),
        ([lot("a", loss=-50, **mine), lot("b", "B", 1, 80, 3, -500, **theirs)], []),
        ([loss, lot("b", "B", 1, 80, 3, -500, **theirs)], []),
        ([lot("a", **theirs), lot("b", "B", 1, 80, 3, -500, **mine)], []),
        ([loss, lot("b", "B", 1, 80, 1, -500, **theirs)], [lot("c", "C", 2, None)]),
        ([loss, spouse_loss], [lot("c", "C", 2, None), lot("d", "D", 201, None)]),
        ([loss, spouse_loss], [lot("c", "C", 2, None, accountType="IRA"), lot("d", "D", 201, None)]),
        ([loss, spouse_loss], [lot("c", "C", 2, None), lot("d", "D", 201, None, accountType="IRA")]),
        ([lot("a", **theirs), {**spouse_loss, **mine}], [lot("c", "C", 2, None), lot("d", "D", 201, None)]),
        ([lot("a", **theirs), spouse_loss], [lot("c", "C", 2, None), lot("d", "D", 201, None)]),
        ([loss, {**spouse_loss, "id": "a"}], [lot("c", "C", 2, None), lot("d", "D", 201, None)]),
        ([{**spouse_loss, "id": "a"}, loss], [lot("c", "C", 2, None), lot("c", "D", 201, None)]),
    ]
    rows = [
        {"kind": "owners", "lots": lots, "buys": buys, "joint": joint, "context": context}
        for lots, buys in pairs for joint in (True, False) for context in (True, False)
    ]
    for start in (-100, -101):
        prior = {
            "acquisitionId": "prior", "lossLotId": "prior-sale", "securityKey": "X", "microShares": 3_000_000,
            "tackedAcquiredDate": day(-120), "replacementAcquiredDate": day(start),
        }
        roll = {"sourceYear": 2024, "entries": [{"kind": "wash", "amountCents": 31, "originYear": 2024, "wash": prior}]}
        rows += [
            {"kind": "owners", "lots": [lot("a", start=-100, loss=-50, **mine)], "buys": [], "joint": joint, "context": context, "roll": roll}
            for joint in (True, False) for context in (True, False)
        ]
    return rows


def schedule_d_sync_cases():
    return [
        *routed_form_rows(), *[found for mode in MODES for found in (*printed_line_rows(mode), *business_property_rows(mode))],
        *loss_limit_rows(), *owner_rows(),
    ]
