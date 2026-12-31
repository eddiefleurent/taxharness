"""Concrete replay cases for loss, retirement, and amendment federal calculators (Forms 982, 5329, 1040-X, 6781, 1244, NOL, 8615 worksheet)."""

from __future__ import annotations

from common import ROUNDING_MODES
from se_benefits_businesses import se_benefits_businesses_sync_cases


def _f1099r(fid: str, taxable: int, **kw) -> dict:
    return {
        "id": fid,
        "owner": kw.get("owner", "primary"),
        "payer": kw.get("payer", "Custodian"),
        "box1GrossDistributionCents": kw.get("gross", taxable),
        "box2aTaxableAmountCents": taxable,
        "box7DistributionCode": kw.get("box7", "1"),
        "iraSepSimple": kw.get("ira", True),
        **{k: v for k, v in kw.items() if k not in ("owner", "payer", "gross", "box7", "ira")},
    }


def loss_amendment_extra_cases() -> dict[str, list[dict]]:
    form982: list[dict] = []
    form6781: list[dict] = []
    section1244: list[dict] = []
    nol: list[dict] = []
    ws8615: list[dict] = []
    f5329_p1: list[dict] = []
    f5329: list[dict] = []
    f1040x: list[dict] = []

    for mode in ROUNDING_MODES:
        # Form 982: Title 11, solvent 1e (2025 single & mfs over cap, 2026 expired), insolvency (partial/full/solvent), 1c/1d unsupported, zero debt
        form982.extend([
            dict(year=2025, status="single", mode=mode, canceledDebtCents=0, liabilitiesBeforeDischargeCents=100_000, assetsFmvBeforeDischargeCents=50_000, title11Bankruptcy=False, insolvency=True, qualifiedPrincipalResidence=False),
            dict(year=2025, status="single", mode=mode, canceledDebtCents=500_050, liabilitiesBeforeDischargeCents=100_000, assetsFmvBeforeDischargeCents=200_000, title11Bankruptcy=True, insolvency=False, qualifiedPrincipalResidence=False, nolReductionCents=500_050),
            dict(year=2025, status="single", mode=mode, canceledDebtCents=80_000_000, liabilitiesBeforeDischargeCents=100_000, assetsFmvBeforeDischargeCents=200_000, title11Bankruptcy=False, insolvency=False, qualifiedPrincipalResidence=True, principalResidenceBasisReductionCents=75_000_000),
            dict(year=2025, status="mfs", mode=mode, canceledDebtCents=40_000_000, liabilitiesBeforeDischargeCents=100_000, assetsFmvBeforeDischargeCents=200_000, title11Bankruptcy=False, insolvency=False, qualifiedPrincipalResidence=True, principalResidenceBasisReductionCents=0),
            dict(year=2026, status="single", mode=mode, canceledDebtCents=500_000, liabilitiesBeforeDischargeCents=100_000, assetsFmvBeforeDischargeCents=200_000, title11Bankruptcy=False, insolvency=False, qualifiedPrincipalResidence=True),
            dict(year=2025, status="single", mode=mode, canceledDebtCents=3_000_050, liabilitiesBeforeDischargeCents=12_000_050, assetsFmvBeforeDischargeCents=10_000_000, title11Bankruptcy=False, insolvency=True, qualifiedPrincipalResidence=False, basisReductionCents=1_000_000, nolReductionCents=1_000_000),
            dict(year=2025, status="single", mode=mode, canceledDebtCents=1_000_000, liabilitiesBeforeDischargeCents=100_000, assetsFmvBeforeDischargeCents=200_000, title11Bankruptcy=False, insolvency=True, qualifiedPrincipalResidence=False, qualifiedFarmIndebtedness=True, qualifiedRealPropertyBusiness=True),
            dict(year=2025, status="single", mode=mode, canceledDebtCents=1_000_000, liabilitiesBeforeDischargeCents=500_000, assetsFmvBeforeDischargeCents=200_000, title11Bankruptcy=False, insolvency=False, qualifiedPrincipalResidence=False, generalBusinessCreditReductionCents=10_000, minimumTaxCreditReductionCents=20_000, capitalLossCarryoverReductionCents=30_000, passiveActivityLossReductionCents=40_000, foreignTaxCreditReductionCents=50_000),
        ])
    # Form 982 1-cent & single-flag boundary cases (cents mode)
    form982.extend([
        dict(year=2025, status="single", mode="cents", canceledDebtCents=1, liabilitiesBeforeDischargeCents=0, assetsFmvBeforeDischargeCents=0, title11Bankruptcy=False, insolvency=False, qualifiedPrincipalResidence=False),
        dict(year=2025, status="single", mode="cents", canceledDebtCents=1, liabilitiesBeforeDischargeCents=0, assetsFmvBeforeDischargeCents=0, title11Bankruptcy=True, insolvency=False, qualifiedPrincipalResidence=False),
        dict(year=2025, status="single", mode="cents", canceledDebtCents=100, liabilitiesBeforeDischargeCents=101, assetsFmvBeforeDischargeCents=100, title11Bankruptcy=False, insolvency=True, qualifiedPrincipalResidence=False, nolReductionCents=1),
        dict(year=2025, status="single", mode="cents", canceledDebtCents=10_000, liabilitiesBeforeDischargeCents=0, assetsFmvBeforeDischargeCents=0, title11Bankruptcy=False, insolvency=False, qualifiedPrincipalResidence=False, qualifiedFarmIndebtedness=True, qualifiedRealPropertyBusiness=False),
        dict(year=2025, status="single", mode="cents", canceledDebtCents=3_500_000, liabilitiesBeforeDischargeCents=0, assetsFmvBeforeDischargeCents=0, title11Bankruptcy=False, insolvency=False, qualifiedPrincipalResidence=False, studentLoanDeathOrDisability=True),
    ])

    for mode in ROUNDING_MODES:
        # Form 6781: empty, direct gain, direct loss, contracts + 1099B adj, straddle flags
        form6781.extend([
            dict(year=2025, status="single", mode=mode, contracts=[], netSection1256GainLossCents=0, form1099BAdjustmentsCents=0),
            dict(year=2025, status="single", mode=mode, contracts=[], netSection1256GainLossCents=2_500_050, form1099BAdjustmentsCents=0),
            dict(year=2025, status="single", mode=mode, contracts=[], netSection1256GainLossCents=-1_000_050, form1099BAdjustmentsCents=100_000),
            dict(year=2025, status="single", mode=mode, contracts=[{"description": "ES", "lossCents": 1_200_050, "gainCents": 0}, {"description": "SPX", "lossCents": 0, "gainCents": 200_050}], netSection1256GainLossCents=0, form1099BAdjustmentsCents=-50_000),
            dict(year=2025, status="single", mode=mode, contracts=[], netSection1256GainLossCents=0, form1099BAdjustmentsCents=0, mixedStraddleElection=True),
            dict(year=2025, status="single", mode=mode, contracts=[], netSection1256GainLossCents=500_000, form1099BAdjustmentsCents=0, straddleByStraddleElection=True),
            dict(year=2025, status="single", mode=mode, contracts=[], netSection1256GainLossCents=500_000, form1099BAdjustmentsCents=0, mixedStraddleAccountElection=True),
        ])
    form6781.extend([
        dict(year=2025, status="single", mode="cents", contracts=[{"description": "One", "lossCents": 0, "gainCents": 2}], netSection1256GainLossCents=0, form1099BAdjustmentsCents=0),
        dict(year=2025, status="single", mode="cents", contracts=[], netSection1256GainLossCents=2, form1099BAdjustmentsCents=0),
    ])

    for mode in ROUNDING_MODES:
        # Section 1244: empty, zero loss, single/mfj/qss caps, mixed ST+LT in both orders
        section1244.extend([
            dict(year=2025, status="single", mode=mode, losses=[]),
            dict(year=2025, status="single", mode=mode, losses=[{"description": "Gain", "proceedsCents": 100_000, "costBasisCents": 50_000, "term": "long"}]),
            dict(year=2025, status="single", mode=mode, losses=[
                {"description": "ShortA", "proceedsCents": 0, "costBasisCents": 4_000_050, "term": "short"},
                {"description": "LongB", "proceedsCents": 100_000, "costBasisCents": 4_100_050, "term": "long"},
            ]),
            dict(year=2025, status="single", mode=mode, losses=[
                {"description": "LongB", "proceedsCents": 100_000, "costBasisCents": 4_100_050, "term": "long"},
                {"description": "ShortA", "proceedsCents": 0, "costBasisCents": 4_000_050, "term": "short"},
            ]),
            dict(year=2025, status="mfj", mode=mode, losses=[
                {"description": "MFJLot", "proceedsCents": 0, "costBasisCents": 12_000_000, "term": "long"},
            ]),
            dict(year=2025, status="mfj", qss=True, mode=mode, losses=[
                {"description": "QssLot", "proceedsCents": 0, "costBasisCents": 7_500_000, "term": "short"},
            ]),
        ])
    # Section 1244 comparator tie-breakers & 1-cent boundaries
    section1244.extend([
        dict(year=2025, status="single", mode="cents", losses=[{"description": "Tiny", "proceedsCents": 0, "costBasisCents": 1, "term": "short"}]),
        dict(year=2025, status="single", mode="cents", losses=[{"description": "OverS", "proceedsCents": 0, "costBasisCents": 5_000_001, "term": "short"}]),
        dict(year=2025, status="single", mode="cents", losses=[{"description": "OverL", "proceedsCents": 0, "costBasisCents": 5_000_001, "term": "long"}]),
        dict(year=2025, status="single", mode="cents", losses=[
            {"description": "B", "proceedsCents": 0, "costBasisCents": 4_000_000, "term": "long"},
            {"description": "A", "proceedsCents": 0, "costBasisCents": 4_000_000, "term": "long"},
        ]),
        dict(year=2025, status="single", mode="cents", losses=[
            {"description": "Same", "proceedsCents": 0, "costBasisCents": 4_000_000, "term": "long"},
            {"description": "Same", "proceedsCents": 0, "costBasisCents": 3_000_000, "term": "long"},
        ]),
        dict(year=2025, status="single", mode="cents", losses=[
            {"description": "Same", "proceedsCents": 100_000, "costBasisCents": 3_100_000, "term": "long"},
            {"description": "Same", "proceedsCents": 500_000, "costBasisCents": 3_500_000, "term": "long"},
        ]),
        *(dict(year=2025, status="single", mode="cents", losses=[{"description": n, "proceedsCents": 0, "costBasisCents": b, "term": t} for n, b, t in pair[::step]])
          for pair in ((("Z-long", 4_000_000, "long"), ("A-short", 4_000_000, "short")), (("A", 3_000_000, "long"), ("B", 4_000_000, "long"))) for step in (1, -1)),
    ])

    for mode in ROUNDING_MODES:
        # NOL carryforward: zero, negative TI, pre2018 only, post2017 only, mixed pre+post
        nol.extend([
            dict(year=2025, status="single", mode=mode, pre2018CarryforwardCents=0, post2017CarryforwardCents=0, taxableIncomeBeforeNolCents=5_000_000),
            dict(year=2025, status="single", mode=mode, pre2018CarryforwardCents=1_000_000, post2017CarryforwardCents=500_000, taxableIncomeBeforeNolCents=-200_000),
            dict(year=2025, status="single", mode=mode, pre2018CarryforwardCents=1_000_050, post2017CarryforwardCents=5_000_050, taxableIncomeBeforeNolCents=3_000_000),
            dict(year=2025, status="single", mode=mode, pre2018CarryforwardCents=4_000_000, post2017CarryforwardCents=1_000_000, taxableIncomeBeforeNolCents=3_000_000),
            dict(year=2025, status="single", mode=mode, pre2018CarryforwardCents=0, post2017CarryforwardCents=1_000_000, taxableIncomeBeforeNolCents=5_000_000),
        ])
    nol.extend([
        dict(year=2025, status="single", mode="cents", pre2018CarryforwardCents=0, post2017CarryforwardCents=1, taxableIncomeBeforeNolCents=100),
        dict(year=2025, status="single", mode="cents", pre2018CarryforwardCents=1, post2017CarryforwardCents=0, taxableIncomeBeforeNolCents=0),
        dict(year=2025, status="single", mode="cents", pre2018CarryforwardCents=1, post2017CarryforwardCents=0, taxableIncomeBeforeNolCents=100),
    ])

    for mode in ROUNDING_MODES:
        # Form 8615 worksheet: clamp, prorate, zero pref, branch 1 (agi>0 & agi==0), branch 2, branch 3
        ws8615.extend([
            dict(kind="clamp", mode=mode, value=-10, lo=0, hi=100),
            dict(kind="clamp", mode=mode, value=150, lo=0, hi=100),
            dict(kind="clamp", mode=mode, value=45, lo=0, hi=100),
            dict(kind="prorate", mode=mode, amountCents=0, numeratorCents=50, denominatorCents=100),
            dict(kind="prorate", mode=mode, amountCents=100_000, numeratorCents=150_000, denominatorCents=100_000),
            dict(kind="prorate", mode=mode, amountCents=100_050, numeratorCents=33_333, denominatorCents=100_000),
            dict(kind="ws", mode=mode, qualifiedDividendsCents=0, netCapitalGainCents=0, line1Cents=900_000, line2Cents=270_000, line3Cents=630_000, line5Cents=500_000, baseCents=135_000, secondThresholdCents=270_000, directlyConnectedCents=0, agiCents=900_000, worksheet3DeductionCents=0),
            dict(kind="ws", mode=mode, qualifiedDividendsCents=400_000, netCapitalGainCents=200_000, line1Cents=900_000, line2Cents=270_000, line3Cents=630_000, line5Cents=500_000, baseCents=135_000, secondThresholdCents=270_000, directlyConnectedCents=60_000, agiCents=900_000, worksheet3DeductionCents=340_000),
            dict(kind="ws", mode=mode, qualifiedDividendsCents=400_000, netCapitalGainCents=200_000, line1Cents=900_000, line2Cents=270_000, line3Cents=630_000, line5Cents=500_000, baseCents=135_000, secondThresholdCents=270_000, directlyConnectedCents=60_000, agiCents=0, worksheet3DeductionCents=340_000),
            dict(kind="ws", mode=mode, qualifiedDividendsCents=300_000, netCapitalGainCents=300_000, line1Cents=900_000, line2Cents=270_000, line3Cents=630_000, line5Cents=630_000, baseCents=135_000, secondThresholdCents=270_000, directlyConnectedCents=0, agiCents=900_000, worksheet3DeductionCents=0),
            dict(kind="ws", mode=mode, qualifiedDividendsCents=400_000, netCapitalGainCents=500_000, line1Cents=800_000, line2Cents=335_000, line3Cents=465_000, line5Cents=465_000, baseCents=135_000, secondThresholdCents=270_000, directlyConnectedCents=200_000, agiCents=800_000, worksheet3DeductionCents=0),
        ])
    # Form 8615 worksheet zero-clamping & noMath prorate boundary cases
    ws8615.extend([
        dict(kind="prorate", mode="cents", noMath=True, amountCents=1, numeratorCents=1, denominatorCents=2),
        dict(kind="prorate", mode="cents", noMath=True, amountCents=1, numeratorCents=1, denominatorCents=3),
        dict(kind="ws", mode="cents", qualifiedDividendsCents=100, netCapitalGainCents=100, line1Cents=900_000, line2Cents=270_000, line3Cents=630_000, line5Cents=500_000, baseCents=135_000, secondThresholdCents=270_000, directlyConnectedCents=300, agiCents=900_000, worksheet3DeductionCents=0),
        dict(kind="ws", mode="cents", qualifiedDividendsCents=100, netCapitalGainCents=100, line1Cents=900_000, line2Cents=270_000, line3Cents=630_000, line5Cents=500_000, baseCents=135_000, secondThresholdCents=270_000, directlyConnectedCents=0, agiCents=200, worksheet3DeductionCents=300),
        dict(kind="ws", mode="cents", qualifiedDividendsCents=100, netCapitalGainCents=100, line1Cents=200, line2Cents=270_000, line3Cents=100, line5Cents=100, baseCents=135_000, secondThresholdCents=270_000, directlyConnectedCents=0, agiCents=200, worksheet3DeductionCents=0),
        dict(kind="ws", mode="cents", qualifiedDividendsCents=100, netCapitalGainCents=100, line1Cents=200, line2Cents=335_000, line3Cents=100, line5Cents=100, baseCents=135_000, secondThresholdCents=270_000, directlyConnectedCents=300, agiCents=200, worksheet3DeductionCents=0),
        dict(kind="ws", mode="cents", qualifiedDividendsCents=200, netCapitalGainCents=200, line1Cents=400, line2Cents=335_000, line3Cents=100, line5Cents=100, baseCents=500, secondThresholdCents=270_000, directlyConnectedCents=100, agiCents=400, worksheet3DeductionCents=0),
        dict(kind="ws", mode="cents", qualifiedDividendsCents=100, netCapitalGainCents=100, line1Cents=400, line2Cents=335_000, line3Cents=100, line5Cents=100, baseCents=0, secondThresholdCents=270_000, directlyConnectedCents=300, agiCents=400, worksheet3DeductionCents=0),
        dict(kind="prorate", mode="cents", amountCents=100, numeratorCents=10, denominatorCents=0),
        dict(kind="prorate", mode="cents", amountCents=100, numeratorCents=1, denominatorCents=1),
        dict(kind="ws", mode="cents", qualifiedDividendsCents=1, netCapitalGainCents=0, line1Cents=100, line2Cents=270_000, line3Cents=10, line5Cents=1, baseCents=0, secondThresholdCents=270_000, directlyConnectedCents=0, agiCents=1, worksheet3DeductionCents=100),
        dict(kind="ws", mode="cents", qualifiedDividendsCents=1, netCapitalGainCents=0, line1Cents=100, line2Cents=270_000, line3Cents=10, line5Cents=1, baseCents=0, secondThresholdCents=270_000, directlyConnectedCents=0, agiCents=100, worksheet3DeductionCents=0),
        dict(kind="ws", mode="cents", qualifiedDividendsCents=100, netCapitalGainCents=0, line1Cents=100, line2Cents=270_000, line3Cents=10, line5Cents=-10, baseCents=0, secondThresholdCents=270_000, directlyConnectedCents=0, agiCents=100, worksheet3DeductionCents=0),
        dict(kind="ws", mode="cents", qualifiedDividendsCents=200, netCapitalGainCents=100, line1Cents=200, line2Cents=335_000, line3Cents=100, line5Cents=100, baseCents=135_000, secondThresholdCents=270_000, directlyConnectedCents=0, agiCents=400, worksheet3DeductionCents=0),
        dict(kind="ws", mode="cents", qualifiedDividendsCents=250, netCapitalGainCents=100, line1Cents=200, line2Cents=335_000, line3Cents=100, line5Cents=100, baseCents=135_000, secondThresholdCents=270_000, directlyConnectedCents=0, agiCents=400, worksheet3DeductionCents=0),
    ])

    for mode in ROUNDING_MODES:
        # Form 5329 Part I: codes 01 (plan/ira/ps/age), 02, 06, 09 (order A/B & non-IRA), 19 (order A/B), 22 (2023 inelig, 2025 order A/B), 23 (one-per-year & 2023), 24 (2024 inelig, IRA, employer), disaster, uncoded, SIMPLE 25%
        f5329_p1.extend([
            dict(year=2025, mode=mode, age=40, forms=[
                _f1099r("hb1", 800_000, earlyDistributionExceptionCode="09", priorHomebuyerExclusionUsedCents=0),
                _f1099r("hb2", 600_000, earlyDistributionExceptionCode="09", priorHomebuyerExclusionUsedCents=400_000),
            ]),
            dict(year=2025, mode=mode, age=40, forms=[
                _f1099r("hb2", 600_000, earlyDistributionExceptionCode="09", priorHomebuyerExclusionUsedCents=400_000),
                _f1099r("hb1", 800_000, earlyDistributionExceptionCode="09", priorHomebuyerExclusionUsedCents=0),
            ]),
            dict(year=2025, mode=mode, age=40, forms=[
                _f1099r("ba1", 900_000, earlyDistributionExceptionCode="19", birthOrAdoptionChildCount=1),
                _f1099r("ba2", 400_000, earlyDistributionExceptionCode="19", birthOrAdoptionChildCount=2),
            ]),
            dict(year=2025, mode=mode, age=40, forms=[
                _f1099r("da1", 600_000, earlyDistributionExceptionCode="22", vestedPlanBalanceCents=1_200_000),
                _f1099r("da2", 800_000, earlyDistributionExceptionCode="22", vestedPlanBalanceCents=2_000_000),
            ]),
            dict(year=2023, mode=mode, age=40, forms=[
                _f1099r("da23", 500_000, earlyDistributionExceptionCode="22"),
                _f1099r("em23", 200_000, earlyDistributionExceptionCode="23"),
                _f1099r("lt23", 200_000, ira=False, earlyDistributionExceptionCode="24"),
            ]),
            dict(year=2025, mode=mode, age=49, forms=[
                _f1099r("c01-ira", 200_000, ira=True, earlyDistributionExceptionCode="01"),
                _f1099r("c01-ps-ok", 300_000, ira=False, earlyDistributionExceptionCode="01", isPublicSafetyEmployee=True, publicSafetyYearsOfService=25),
                _f1099r("c01-ps-no", 250_000, ira=False, earlyDistributionExceptionCode="01", isPublicSafetyEmployee=True, publicSafetyYearsOfService=10),
                _f1099r("c01-age-no", 200_000, ira=False, earlyDistributionExceptionCode="01"),
                _f1099r("c06-ira", 150_000, ira=True, earlyDistributionExceptionCode="06"),
                _f1099r("c06-plan", 150_000, ira=False, earlyDistributionExceptionCode="06"),
                _f1099r("c09-plan", 150_000, ira=False, earlyDistributionExceptionCode="09"),
            ]),
            dict(year=2025, mode=mode, age=56, forms=[
                _f1099r("c01-55", 400_000, ira=False, earlyDistributionExceptionCode="01"),
                _f1099r("c02", 300_000, earlyDistributionExceptionCode="02"),
                _f1099r("em1", 150_000, earlyDistributionExceptionCode="23", vestedPlanBalanceCents=180_000),
                _f1099r("em2", 100_000, earlyDistributionExceptionCode="23"),
                _f1099r("ltc-ira", 100_000, ira=True, earlyDistributionExceptionCode="24", distributionDate="2025-12-30"),
                _f1099r("ltc-plan", 300_000, ira=False, earlyDistributionExceptionCode="24", distributionDate="2025-12-30", vestedPlanBalanceCents=1_500_000, longTermCarePremiumsPaidCents=120_000),
                _f1099r("simple", 200_000, box7="S"),
                _f1099r("uncoded", 100_000, earlyDistributionException=True),
                _f1099r("roth-conv", 500_000, isRothConversion=True),
                _f1099r("not-early", 500_000, box7="7"),
            ]),
            dict(year=2025, mode=mode, age=40, forms=[
                _f1099r("dis1", 1_500_000, qualifiedDisasterRecoveryDistribution=True, disasterId="d1", priorDisasterExclusionUsedCents=200_000),
                _f1099r("dis2", 1_000_000, qualifiedDisasterRecoveryDistribution=True, disasterId="d1", electOutOfThreeYearDisasterSpread=True),
            ]),
        ])

    # Form 5329 Part I boundary & form8606 cases (cents & wholeDollar modes)
    for mode in ROUNDING_MODES:
        f5329_p1.append(
            dict(
                year=2025,
                mode=mode,
                age=40,
                form8606={"traditionalIraDistributionsCents": 600_000, "taxableTraditionalIraDistributionsCents": 400_000},
                forms=[
                    _f1099r("f86-roll-full", 500_000, gross=500_000, rolloverCents=500_000),
                    _f1099r("f86-roll-over", 200_000, gross=200_000, rolloverCents=250_000),
                    _f1099r("f86-roll-part", 500_000, gross=500_000, rolloverCents=200_000, box7="S"),
                    _f1099r("f86-roll-plain", 300_000, gross=300_000),
                    _f1099r("f86-dir-g", 0, gross=400_000, box7="G"),
                    _f1099r("f86-roth", 700_000, gross=700_000, box7="2", isRothConversion=True),
                    _f1099r("f86-plan-roll", 800_000, gross=1_000_000, rolloverCents=400_000, ira=False),
                ],
            )
        )
    f5329_p1.extend([
        dict(year=2025, mode="cents", age=40, form8606={"traditionalIraDistributionsCents": 0, "taxableTraditionalIraDistributionsCents": 0}, forms=[_f1099r("f86-0", 100_000)]),
        dict(year=2025, mode="cents", age=40, form8606={"traditionalIraDistributionsCents": 1, "taxableTraditionalIraDistributionsCents": 1}, forms=[_f1099r("f86-1", 100_000, gross=500)]),
        dict(year=2025, mode="cents", age=40, form8606={"traditionalIraDistributionsCents": 100, "taxableTraditionalIraDistributionsCents": 100}, forms=[_f1099r("f86-roll-1c", 100, gross=100, rolloverCents=99)]),
        dict(year=2025, mode="cents", age=40, forms=[_f1099r("hb-def", 1_200_000, earlyDistributionExceptionCode="09")]),
        dict(year=2025, mode="cents", age=40, forms=[_f1099r("hb-over", 200_000, earlyDistributionExceptionCode="09", priorHomebuyerExclusionUsedCents=1_100_000)]),
        dict(year=2025, mode="cents", age=40, forms=[_f1099r("ba-def", 600_000, earlyDistributionExceptionCode="19")]),
        dict(year=2025, mode="cents", age=40, forms=[
            _f1099r("da-b", 700_000, earlyDistributionExceptionCode="22", vestedPlanBalanceCents=1_000_000),
            _f1099r("da-s", 700_000, box7="S", earlyDistributionExceptionCode="22", vestedPlanBalanceCents=600_000),
            _f1099r("da-a", 700_000, earlyDistributionExceptionCode="22", vestedPlanBalanceCents=1_000_000),
        ]),
        dict(year=2025, mode="cents", age=40, forms=[_f1099r("hb-same", 800_000, earlyDistributionExceptionCode="09"), _f1099r("hb-same", 400_000, earlyDistributionExceptionCode="09")]),
        dict(year=2025, mode="cents", age=40, forms=[_f1099r("hb-same", 400_000, earlyDistributionExceptionCode="09"), _f1099r("hb-same", 800_000, earlyDistributionExceptionCode="09")]),
        dict(year=2025, mode="cents", age=50, forms=[
            _f1099r("ps-50", 100_000, ira=False, earlyDistributionExceptionCode="01", isPublicSafetyEmployee=True),
            _f1099r("c11", 50_000, earlyDistributionExceptionCode="11"),
            _f1099r("c20", 50_000, earlyDistributionExceptionCode="20"),
            _f1099r("c21", 50_000, earlyDistributionExceptionCode="21"),
            _f1099r("em-low", 50_000, earlyDistributionExceptionCode="23", vestedPlanBalanceCents=50_000),
            _f1099r("ltc-v", 300_000, ira=False, earlyDistributionExceptionCode="24", distributionDate="2025-12-30", vestedPlanBalanceCents=500_000),
            _f1099r("ltc-2", 300_000, ira=False, earlyDistributionExceptionCode="24", distributionDate="2025-12-30"),
            _f1099r("ltc-3", 50_000, ira=False, earlyDistributionExceptionCode="24", distributionDate="2025-12-31"),
            _f1099r("ltc-pre", 100_000, ira=False, earlyDistributionExceptionCode="24", distributionDate="2025-12-29"),
            _f1099r("ltc-nextyr", 100_000, ira=False, earlyDistributionExceptionCode="24", distributionDate="2026-01-05"),
            _f1099r("ltc-miss", 100_000, ira=False, earlyDistributionExceptionCode="24"),
        ]),
        dict(year=2022, mode="cents", age=45, forms=[
            _f1099r("ps25-miss", 100_000, ira=False, earlyDistributionExceptionCode="01", isPublicSafetyEmployee=True, publicSafetyYearsOfService=25),
            _f1099r("ps25-pre", 100_000, ira=False, earlyDistributionExceptionCode="01", isPublicSafetyEmployee=True, publicSafetyYearsOfService=25, distributionDate="2022-12-29"),
            _f1099r("ps25-ok", 100_000, ira=False, earlyDistributionExceptionCode="01", isPublicSafetyEmployee=True, publicSafetyYearsOfService=25, distributionDate="2022-12-30"),
            _f1099r("ps25-nextyr", 100_000, ira=False, earlyDistributionExceptionCode="01", isPublicSafetyEmployee=True, publicSafetyYearsOfService=25, distributionDate="2023-01-05"),
            _f1099r("c20-miss", 100_000, earlyDistributionExceptionCode="20"),
            _f1099r("c20-pre", 100_000, earlyDistributionExceptionCode="20", distributionDate="2022-12-29"),
            _f1099r("c20-ok", 100_000, earlyDistributionExceptionCode="20", distributionDate="2022-12-30"),
        ]),
        dict(year=2022, mode="cents", age=50, forms=[_f1099r("ps50-22", 100_000, ira=False, earlyDistributionExceptionCode="01", isPublicSafetyEmployee=True, distributionDate="2022-06-15")]),
        dict(year=2022, mode="cents", forms=[_f1099r("ps25-blank-pre", 100_000, ira=False, earlyDistributionExceptionCode="01", isPublicSafetyEmployee=True, publicSafetyYearsOfService=25, distributionDate="2022-06-15"), _f1099r("ps-blank-ok", 100_000, ira=False, earlyDistributionExceptionCode="01", isPublicSafetyEmployee=True, distributionDate="2022-06-15")]),
        dict(year=2025, mode="cents", age=55, forms=[_f1099r("age-55", 100_000, ira=False, earlyDistributionExceptionCode="01"), _f1099r("unc-0", 0, earlyDistributionException=True)]),
        dict(year=2025, mode="cents", age=55, forms=[_f1099r("age-55b", 100_000, ira=False, earlyDistributionExceptionCode="01"), _f1099r("unc-1", 1, earlyDistributionException=True)]),
        dict(year=2025, mode="cents", age=40, forms=[_f1099r("c02-1", 1, earlyDistributionExceptionCode="02")]),
        dict(year=2025, mode="cents", age=40, forms=[
            _f1099r("dis-0", 1, qualifiedDisasterRecoveryDistribution=True, disasterId="d0", priorDisasterExclusionUsedCents=2_200_000),
            _f1099r("dis-z", 0, qualifiedDisasterRecoveryDistribution=True, disasterId="dz"),
            _f1099r("dis-1", 1, qualifiedDisasterRecoveryDistribution=True, disasterId="d1", electOutOfThreeYearDisasterSpread=True),
            _f1099r("dis-s", 3_000_000, box7="S", qualifiedDisasterRecoveryDistribution=True, disasterId="ds", electOutOfThreeYearDisasterSpread=True),
        ]),
        dict(year=2025, mode="cents", age=40, forms=[
            _f1099r("dis-conv", 300_000, isRothConversion=True, qualifiedDisasterRecoveryDistribution=True, electOutOfThreeYearDisasterSpread=True),
            _f1099r("dis-reg", 300_000, qualifiedDisasterRecoveryDistribution=True, disasterId="dr"),
        ]),
        dict(year=2025, mode="cents", age=65, forms=[
            _f1099r("dis-ne", 100_000, qualifiedDisasterRecoveryDistribution=True, disasterId="dne", electOutOfThreeYearDisasterSpread=True),
        ]),
        dict(year=2025, mode="cents", age=40, forms=[
            _f1099r("c02-zero", 0, earlyDistributionExceptionCode="02"),
        ]),
        *[
            dict(
                year=2025, mode=mode, age=35,
                form8606={"traditionalIraDistributionsCents": 0, "taxableTraditionalIraDistributionsCents": 0},
                forms=[
                    {"id": "rechar-n", "owner": "primary", "payer": "IRA", "box1GrossDistributionCents": 700_000, "box7DistributionCode": "N", "iraSepSimple": True, "recipientUnderAge59Half": True},
                    {"id": "rechar-r", "owner": "primary", "payer": "IRA", "box1GrossDistributionCents": 700_000, "box7DistributionCode": "R", "iraSepSimple": True, "recipientUnderAge59Half": True},
                    *[_f1099r(f"ex-{c}", 50_000, gross=750_000, box7=c, recipientUnderAge59Half=True) for c in ("8", "P", "18", "81", "1P", "P1", "J8", "JP")],
                ],
            )
            for mode in ROUNDING_MODES
        ],
    ])

    for mode in ROUNDING_MODES:
        # Form 5329 orchestrator + Part IX: 2022 50% + pre-2023 reduced warning, 2025 25% & 10% reduced, waiver, age review, MFJ spouse + non-joint spouse warning
        f5329.extend([
            dict(
                year=2022, mode=mode, includesSpouseWages=False, primaryAge=70,
                primaryForms=[],
                primaryRmd={"requiredMinimumDistributionCents": 1_000_000, "actualDistributionCents": 200_000, "reasonableCauseWaiverCents": 100_000, "timelyCorrectedWithinTwoYears": True},
                spouseRmd={"requiredMinimumDistributionCents": 500_000, "actualDistributionCents": 0, "reasonableCauseWaiverCents": 0, "timelyCorrectedWithinTwoYears": False},
            ),
            dict(
                year=2025, mode=mode, includesSpouseWages=True, primaryAge=75, spouseAge=74,
                primaryForms=[_f1099r("p-dis", 900_000, qualifiedDisasterRecoveryDistribution=True)],
                spouseForms=[_f1099r("s-early", 400_000, owner="spouse")],
                primaryRmd={"requiredMinimumDistributionCents": 1_000_000, "actualDistributionCents": 400_000, "reasonableCauseWaiverCents": 0, "timelyCorrectedWithinTwoYears": True},
                spouseRmd={"requiredMinimumDistributionCents": 800_000, "actualDistributionCents": 800_000, "reasonableCauseWaiverCents": 0, "timelyCorrectedWithinTwoYears": False},
            ),
            dict(
                year=2025, mode=mode, includesSpouseWages=True, primaryAge=75, spouseAge=74,
                primaryForms=[],
                spouseForms=[],
                primaryRmd={"requiredMinimumDistributionCents": 1_000_000, "actualDistributionCents": 300_000, "reasonableCauseWaiverCents": 200_000, "timelyCorrectedWithinTwoYears": False},
                spouseRmd={"requiredMinimumDistributionCents": 600_000, "actualDistributionCents": 100_000, "reasonableCauseWaiverCents": 0, "timelyCorrectedWithinTwoYears": False},
            ),
        ])
    # Form 5329 & Part IX boundary cases (cents mode)
    f5329.extend([
        dict(year=2025, mode="cents", includesSpouseWages=False, primaryAge=40, primaryForms=[_f1099r("p1-only", 100_000)], spouseRmd={"requiredMinimumDistributionCents": 0, "actualDistributionCents": 0, "reasonableCauseWaiverCents": 0, "timelyCorrectedWithinTwoYears": False}),
        dict(year=2025, mode="cents", includesSpouseWages=False, primaryAge=73, primaryForms=[], primaryRmd={"requiredMinimumDistributionCents": 100, "actualDistributionCents": 99, "reasonableCauseWaiverCents": 0, "timelyCorrectedWithinTwoYears": False}, spouseRmd={"requiredMinimumDistributionCents": 1, "actualDistributionCents": 0, "reasonableCauseWaiverCents": 0, "timelyCorrectedWithinTwoYears": False}),
        dict(year=2022, mode="cents", includesSpouseWages=False, primaryAge=70, primaryForms=[], primaryRmd={"requiredMinimumDistributionCents": 100, "actualDistributionCents": 100, "reasonableCauseWaiverCents": 0, "timelyCorrectedWithinTwoYears": True}),
        dict(year=2022, mode="cents", includesSpouseWages=False, primaryAge=70, primaryForms=[], primaryRmd={"requiredMinimumDistributionCents": 100, "actualDistributionCents": 99, "reasonableCauseWaiverCents": 1, "timelyCorrectedWithinTwoYears": True}),
        dict(year=2025, mode="cents", includesSpouseWages=True, primaryAge=45, spouseAge=45, primaryForms=[], spouseForms=[_f1099r("sp-dis-1c", 1, owner="spouse", ira=True, qualifiedDisasterRecoveryDistribution=True)]),
        dict(year=2025, mode="cents", includesSpouseWages=True, primaryAge=45, spouseAge=45, primaryForms=[], spouseForms=[]),
    ])

    # Form 1040-X (2025 only): neg->pos unclamp, neg->neg zero change, pos->neg, 4a-only QBI unclamp, settlement owed vs refund, 1-cent & QSS & warning
    f1040x.extend([
        dict(
            original=dict(agiCents=1_475_000, deductionCents=1_575_000, qbiDeductionCents=0, obbbDeductionsCents=0, totalTaxCents=0, totalPaymentsCents=0),
            corrected=dict(agiCents=1_675_000, deductionCents=1_575_000, qbiDeductionCents=0, obbbDeductionsCents=0, totalTaxCents=10_000, totalPaymentsCents=0),
            paidCents=0, overpaymentCents=10_000,
        ),
        dict(
            original=dict(agiCents=1_000_000, deductionCents=1_575_000, qbiDeductionCents=0, obbbDeductionsCents=0, totalTaxCents=0, totalPaymentsCents=0),
            corrected=dict(agiCents=1_200_000, deductionCents=1_575_000, qbiDeductionCents=0, obbbDeductionsCents=0, totalTaxCents=0, totalPaymentsCents=0),
            paidCents=0, overpaymentCents=0,
        ),
        dict(
            original=dict(agiCents=2_500_000, deductionCents=1_575_000, qbiDeductionCents=1_000_000, obbbDeductionsCents=0, totalTaxCents=0, totalPaymentsCents=200_000),
            corrected=dict(agiCents=2_500_000, deductionCents=1_575_000, qbiDeductionCents=0, obbbDeductionsCents=0, totalTaxCents=92_500, totalPaymentsCents=200_000),
            paidCents=50_000, overpaymentCents=25_000,
        ),
        dict(
            original=dict(agiCents=2_000_000, deductionCents=1_575_000, qbiDeductionCents=0, obbbDeductionsCents=0, totalTaxCents=42_500, totalPaymentsCents=50_000),
            corrected=dict(agiCents=1_400_000, deductionCents=1_575_000, qbiDeductionCents=0, obbbDeductionsCents=0, totalTaxCents=0, totalPaymentsCents=50_000),
            paidCents=0, overpaymentCents=7_500,
        ),
        dict(
            status="mfj", qss=True,
            original=dict(agiCents=2_000_000, deductionCents=1_575_000, qbiDeductionCents=0, obbbDeductionsCents=0, totalTaxCents=42_500, totalPaymentsCents=50_000, hasWarning=True),
            corrected=dict(agiCents=2_000_001, deductionCents=1_575_000, qbiDeductionCents=0, obbbDeductionsCents=0, totalTaxCents=42_500, totalPaymentsCents=50_000, hasWarning=False),
            paidCents=0, overpaymentCents=0,
        ),
        dict(
            original=dict(agiCents=1_500_000, deductionCents=1_575_000, qbiDeductionCents=0, obbbDeductionsCents=0, totalTaxCents=0, totalPaymentsCents=0),
            corrected=dict(agiCents=1_500_000, deductionCents=1_400_000, qbiDeductionCents=0, obbbDeductionsCents=0, totalTaxCents=10_000, totalPaymentsCents=0),
            paidCents=0, overpaymentCents=0,
        ),
        dict(
            original=dict(agiCents=2_000_000, deductionCents=1_575_000, qbiDeductionCents=0, obbbDeductionsCents=500_000, totalTaxCents=0, totalPaymentsCents=0),
            corrected=dict(agiCents=2_000_000, deductionCents=1_575_000, qbiDeductionCents=0, obbbDeductionsCents=424_999, totalTaxCents=0, totalPaymentsCents=0),
            paidCents=0, overpaymentCents=0,
        ),
        dict(
            mode="wholeDollar",
            original=dict(agiCents=2_500_000, deductionCents=1_575_000, qbiDeductionCents=0, obbbDeductionsCents=0, totalTaxCents=92_500, totalPaymentsCents=100_000),
            corrected=dict(agiCents=2_800_000, deductionCents=1_575_000, qbiDeductionCents=0, obbbDeductionsCents=0, totalTaxCents=135_050, totalPaymentsCents=100_050),
            paidCents=25_049, overpaymentCents=10_050,
        ),
        dict(
            mode="wholeDollar",
            original=dict(agiCents=2_500_000, deductionCents=1_575_000, qbiDeductionCents=0, obbbDeductionsCents=0, totalTaxCents=120_000, totalPaymentsCents=150_000),
            corrected=dict(agiCents=2_000_000, deductionCents=1_575_000, qbiDeductionCents=0, obbbDeductionsCents=0, totalTaxCents=42_549, totalPaymentsCents=150_050),
            paidCents=10_050, overpaymentCents=30_049,
        ),
    ])

    from magi_addbacks import magi_addbacks_sync_cases
    from retirement_excise_sync_cases import retirement_excise_sync_cases
    return {
        "form982": form982,
        "form6781": form6781,
        "section1244": section1244,
        "nolCarryforward": nol,
        "form8615Worksheet": ws8615,
        "form5329Part1": f5329_p1,
        "form5329": f5329,
        "form1040x": f1040x,
        "seBenefitsBusinesses": se_benefits_businesses_sync_cases(),
        "magiAddBacks": magi_addbacks_sync_cases(),
        "retirementExcise": retirement_excise_sync_cases(),
    }
