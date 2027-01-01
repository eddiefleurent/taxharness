"""Replay rows for Form 6251 Part III, the AMT foreign earned income worksheet, credit baskets and Form 8801."""

from __future__ import annotations

MODES = ("cents", "wholeDollar")
LAWS = ((2025, "single"), (2025, "mfj"), (2025, "hoh"), (2025, "mfs"), (2026, "single"), (2026, "mfj"))
PREFERENCES = {
    "depreciationAdjustmentCents": 100_049, "passiveActivitiesAdjustmentCents": -20_051, "lossLimitationsAdjustmentCents": 3_050,
    "depletionPreferenceCents": 40_149, "intangibleDrillingCostsCents": 5_151, "otherAdjustmentsCents": 600_250, "taxRefundAdjustmentCents": 70_351,
}


def row(kind, given, year=2025, status="single", mode="cents", **extra):
    return {"kind": kind, "year": year, "status": status, "mode": mode, "input": given, **extra}


def gains(excess, income, total, s1250=None, r28=None, line9=None, stack=None):
    optional = {
        "unrecapturedSection1250GainCents": s1250, "rate28GainCents": r28, "scheduleDLine10Cents": line9, "form2555StackingCents": stack,
    }
    return {
        "amtTaxableExcessCents": excess, "taxableIncomeCents": income, "netCapitalGainCents": total,
        **{key: cents for key, cents in optional.items() if cents is not None},
    }


def bonds(entered, box9=(), box13=(), excluded=None):
    return {
        "privateActivityBondInterestCents": entered,
        "form1099Ints": [{"box9PrivateActivityBondInterestCents": cents} if cents is not None else {} for cents in box9],
        "form1099Divs": [{"box13SpecifiedPrivateActivityBondInterestCents": cents} for cents in box13],
        **({} if excluded is None else {"privateActivityBondExcludedCents": excluded}),
    }


BOND_INTEREST = (
    bonds(0), bonds(500), bonds(500, excluded=100), bonds(500, excluded=0), bonds(500, excluded=500), bonds(500, excluded=501),
    bonds(500, excluded=-100), bonds(0, excluded=250), bonds(30_049, (1_051, None, 7), (2_003, 11)), bonds(30_049, (1_051, None), (2_003,), 32_000),
    bonds(0, (900,), excluded=899), bonds(0, (), (900,), 1),
)
PART_THREE = (
    gains(-10, 100, 500, 1, 1, -5), gains(100, 100, -500, 5, 5), gains(100, 100, 100, 1, 1, 500), gains(100, 100, 100, -7, -9, 50),
    gains(60_000_000, 55_000_000, 50_000_000, 5_000_000, 3_000_000, 10_000_000), gains(40_000_000, 35_000_000, 30_000_000, 25_000_000, None, 25_000_000),
    gains(60_000_000, 50_000_000, 60_000_000), gains(80_000_000, 80_000_000, 10_000_000), gains(10_000_000, 10_000_000, 5_000_000, 3_000_000, 4_000_000, 5_000_000),
    gains(10_000_000, 10_000_000, 5_000_000, 3_000_000, 4_000_000, 2_500_000), gains(3_000_051, 6_000_049, 4_000_151, 1_000_050, 500_049),
    gains(70_000_000, 62_000_000, 58_000_000, 20_000_000, 9_000_000, 40_000_000), gains(25_000_000, 21_000_000, 9_000_000, None, 9_000_000),
    gains(5_000_000, 4_000_000, 6_000_000, 6_000_000), gains(30_000_000, 1_000_000, 3_000_000, 2, 1, 2_999_999),
)
LINE_SEVEN = (
    gains(-5, 0, 0), gains(0, 0, 0, stack=100_000), gains(0, 700_000, 900_000, 200_000, 100_000, stack=100_000), gains(1, 1, 1), gains(1, 1, 0),
    gains(3_000_000, 2_000_000, 5_000_000, 1_000_000, 500_000), gains(1_000_000, 1_000_000, 0, stack=500_000), gains(100, 100, 0, stack=-5), gains(100, 100, 0, stack=1), gains(100, 50, 200, stack=1),
    gains(3_190_000, 10_425_000, 12_000_000, stack=13_000_000), gains(100_000, 100_000, 200_000, stack=100_000),
    gains(2_500_051, 2_425_049, 4_000_149, 600_050, 300_049, 3_000_151, 13_000_000),
    gains(2_500_000, 1_000_000, 4_000_000, 2_000_000, 1_000_000, 3_500_000, 13_000_000),
    gains(6_000_000, 6_000_000, 9_000_000, 2_500_000, 4_000_000, 9_000_000, 2_000_000),
    gains(6_000_000, 6_000_000, 9_000_000, 2_500_000, 1_000_000, 9_000_000, 2_000_000),
    gains(6_000_000, 6_000_000, 9_000_000, 8_000_000, 500_000, 8_000_000, 2_000_000),
    gains(7_000_000, 4_000_000, 7_500_000, 1_000_000, 200_000, 1_500_000, 3_000_000), gains(9_000_000, 0, 5_000_000, stack=1_500_000),
    gains(3_000_000, 5_000_000, 3_000_001, 1, 1, stack=3_000_000), gains(8_000_000, 2_999_999, 3_000_000, 3_000_000, stack=1_000_000),
    gains(40_000_000, 35_000_000, 38_000_000, 6_000_000, 4_000_000, 20_000_000, 26_000_000),
    gains(4_000_000, 60_000_000, 58_000_000, 7_000_000, None, 30_000_000, 13_000_000),
)


def basket(tax, income, carried=None, expenses=0, gross=None, worldwide=40_000_000):
    return {
        "foreignTaxPaidCents": tax, "foreignIncomeCents": income, "relatedExpensesCents": expenses, "grossForeignIncomeCents": gross or income,
        "worldwideGrossIncomeCents": worldwide, **({"priorCarryforwardCents": carried} if carried is not None else {}),
    }


def return_facts(**changes):
    return {
        "isoBargainElementCents": 15_000_000, "priorYearAmtCreditCents": 0, "taxableIncomeBeforeFloorCents": 20_000_000,
        "taxableIncomeCents": 20_000_000, "netCapitalGainCents": 0, "deductionUsed": "standard", "deductionCents": 1_575_000, "saltCappedCents": 0,
        "taxAfterForeignCreditCents": 4_000_000, "appliedForeignTaxCreditCents": 250_000, **changes,
    }


SEPARATE = {
    "passive": basket(10_000, 5_000_000), "general": basket(20_000, 5_000_000, 2_500), "foreignBranch": basket(30_000, 5_000_000, 5_000),
    "section951a": basket(40_000, 5_000_000, 5_000),
}
ITEMIZED = {"deductionUsed": "itemized", "deductionCents": 3_000_000, "saltCappedCents": 1_000_000, "otherTaxesCents": 50_000, "section68ReductionCents": 20_000}
GAINS = {"netCapitalGainCents": 12_000_000, "unrecapturedSection1250GainCents": 2_000_000, "rate28GainCents": 1_000_000, "scheduleDLine10Cents": 9_000_000}
TENTATIVE = (
    *[return_facts(
        **deductions, form1116Itemized={"mortgageInterestCents": 0, "investmentInterestCents": 100_000},
        amtForm1116Baskets={"passive": {**basket(300_000, 400_000), "totalGrossForeignIncomeCents": 600_000,
                                        "foreignAssetsCents": 200_000, "worldwideTotalAssetsCents": 800_000},
                            "general": basket(10_000, 200_000)},
    ) for deductions in ({}, ITEMIZED)],
    return_facts(amtForm1116Baskets=SEPARATE), return_facts(amtForm1116Baskets={}), return_facts(),
    *[return_facts(amtForm1116Baskets={name: row}) for name, row in SEPARATE.items()],
    return_facts(amtForm1116Baskets={"passive": basket(7_296_000, 40_000_000, 0), "general": basket(1, 5_000_000, 0)}),
    return_facts(amtForm1116Baskets={name: basket(cents, 30_000_000) for name, cents in zip(SEPARATE, (5_000_001, 3_000_007, 2_000_011, 900_013), strict=True)}),
    return_facts(
        isoBargainElementCents=100, taxableIncomeBeforeFloorCents=0, taxableIncomeCents=0, deductionCents=0, taxAfterForeignCreditCents=0,
        amtForm1116Baskets={"passive": basket(10_000, 100_000, 0, worldwide=-500)},
    ),
    return_facts(**ITEMIZED, amtLine3aExcludedDeductionsCents=600_000,
                 form1116Itemized={"mortgageInterestCents": 500_000, "investmentInterestCents": 100_000},
                 amtForm1116Baskets={"general": {**basket(3_000_000, 5_000_000), "foreignAssetsCents": 200_000, "worldwideTotalAssetsCents": 800_000}}),
    return_facts(**ITEMIZED, amtLine3aExcludedDeductionsCents=400_000, amtForm1116Baskets={"general": basket(3_000_000, 5_000_000, 0, 100_000, 6_000_000)}),
    return_facts(**ITEMIZED, amtForm1116Baskets={"general": basket(3_000_000, 5_000_000)}), return_facts(**ITEMIZED, **GAINS),
    return_facts(**GAINS, form2555StackingCents=13_000_049, taxAfterForeignCreditCents=0),
    return_facts(
        isoBargainElementCents=0, taxableIncomeBeforeFloorCents=10_425_000, taxableIncomeCents=10_425_000, netCapitalGainCents=12_000_000,
        form2555StackingCents=13_000_000, taxAfterForeignCreditCents=1_563_750, appliedForeignTaxCreditCents=0,
    ),
    return_facts(isoBargainElementCents=0, taxableIncomeBeforeFloorCents=1_000_000, taxableIncomeCents=1_000_000),
    return_facts(taxRefundCents=400_051), return_facts(taxRefundCents=1), return_facts(**ITEMIZED, taxRefundCents=400_051, otherAmtPreferencesCents=100_000),
    return_facts(isoBargainElementCents=0, taxableIncomeBeforeFloorCents=1_000_000, taxableIncomeCents=1_000_000, taxRefundCents=400_000),
    return_facts(otherAmtPreferencesCents=-400_051, seniorDeductionCents=600_000, privateActivityBondInterestCents=33_049),
)


def exclusion_rows():
    small = return_facts(isoBargainElementCents=0, taxableIncomeBeforeFloorCents=1_000_000, taxableIncomeCents=1_000_000)
    phaseout = return_facts(isoBargainElementCents=0, taxableIncomeBeforeFloorCents=48_500_002, taxableIncomeCents=48_500_002)
    for mode in MODES:
        yield row("exclusionItems", small, mode=mode)
        yield row("exclusionItems", {**small, "isoBargainElementCents": 500_000}, mode=mode)
        yield row("exclusionItems", phaseout, mode=mode)
        yield row("exclusionItems", return_facts(priorYearAmtCreditCents=90_000), mode=mode)
        deferred = return_facts(otherAmtPreferencesCents=900_000)
        yield row("exclusionItems", deferred, mode=mode, prefs=PREFERENCES)
        yield row("exclusionItems", deferred, mode=mode, prefs=PREFERENCES, oilGas=123_050)
        yield row("exclusionItems", {**deferred, "taxRefundCents": 90_051}, mode=mode, prefs=PREFERENCES)
        yield row("exclusionItems", return_facts(taxRefundCents=90_051), mode=mode)


def attached_rows():
    calm = {
        "amtCents": 0, "tentativeMinimumTaxBeforeFtcCents": 100_000, "isoBargainElementCents": 0, "privateActivityBondInterestCents": 0,
        "priorYearAmtCreditAvailableCents": 0,
    }
    changes = (
        {}, {"amtCents": 1}, {"isoBargainElementCents": 1}, {"privateActivityBondInterestCents": 1}, {"qsbsAmtPreferenceCents": 1},
        {"otherAmtPreferencesCents": -1}, {"priorYearAmtCreditAvailableCents": 1},
    )
    yield row("attached", None)
    for change in changes:
        yield row("attached", None, form={**calm, **change}, regularTax=100_000)
    yield row("attached", None, form=calm)
    yield row("attached", None, form=calm, regularTax=99_999)


def amt_worksheets_sync_cases() -> list[dict]:
    rows = [row("bondInterest", given) for given in BOND_INTEREST]
    rows += [row("preferences", None, mode=mode) for mode in MODES]
    rows += [row("preferences", None, mode=mode, prefs=PREFERENCES) for mode in MODES]
    rows += [row("preferences", None, mode=mode, prefs=PREFERENCES, oilGas=12_350) for mode in MODES]
    for kind, table in (("partThree", PART_THREE), ("line7", LINE_SEVEN)):
        rows += [row(kind, given, mode=mode) for given in table for mode in MODES]
        rows += [row(kind, given, year, status) for given in table for year, status in LAWS[1:]]
    rows += [row("tentative", given, mode=mode) for given in TENTATIVE for mode in MODES]
    rows += [row("tentative", given, 2025, "mfs") for given in TENTATIVE[-6:]]
    lots = [{"id": "lot-1", "dateAcquired": "2023-05-01", "dateSold": "2025-06-01"}]
    fact = {"id": "f1", "plan": "iso", "lotId": "lot-1", "acquiredDate": "2023-05-01"}
    rows += [row("isoDisposition", {"capitalLots": lots}), row("isoDisposition", {"capitalLots": lots, "equityCompFacts": [fact]})]
    return [*rows, *exclusion_rows(), *attached_rows()]
