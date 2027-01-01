"""Extracted helpers for cases."""

from __future__ import annotations

from common import (
    ROUNDING_MODES,
)
from extra_form_cases_baskets import form_1116_baskets_cases, qbi_sstb_and_aggregation_cases
from form_6251 import AMT_PARAMS
from form_8962 import FORM_8962_FPL
from witness_cases import extract_z3_witnesses as extract_z3_witnesses  # noqa: E402



def extra_form_cases(tables: list[dict]) -> dict[str, list[dict]]:
    cases: dict[str, list[dict]] = {
        "form1116": [], "form1116Baskets": form_1116_baskets_cases(), "form6251": [], "form8606": [], "retirement": [],
        "form2210": [], "form2441": [], "obbb": [], "qbiMulti": qbi_sstb_and_aggregation_cases(), "form8582Activities": [],
        "form8962": [], "socialSecurity": [],
    }
    for mode in ROUNDING_MODES:
        for spec in (
            {"paid": 120_050, "foreignPassive": 0, "worldwideGross": 10_000_000, "deduction": 1_500_000, "worldwideTi": 8_500_000, "regularTax": 2_000_000},
            {"paid": 120_050, "foreignPassive": 1_000_050, "worldwideGross": 1_000_050, "deduction": 1_500_000, "worldwideTi": 0, "regularTax": 0},
            {"paid": 120_050, "foreignPassive": 1_000_050, "worldwideGross": 500_000, "deduction": 1_500_000, "worldwideTi": -50_000, "regularTax": 500_000},
            {"paid": 250_050, "foreignPassive": 1_500_050, "worldwideGross": 11_500_000, "deduction": 1_500_000, "worldwideTi": 10_000_000, "regularTax": 1_800_000},
            {"paid": 50_050, "foreignPassive": 1_500_050, "worldwideGross": 11_500_000, "deduction": 1_500_050, "worldwideTi": 10_000_000, "regularTax": 1_800_000},
            {"paid": 500_000, "foreignPassive": 12_000_050, "worldwideGross": 10_000_000, "deduction": 2_000_000, "worldwideTi": 8_000_000, "regularTax": 1_400_000},
            {"paid": 90_001, "foreignPassive": 333_333, "worldwideGross": 1_333_333, "deduction": 333_333, "worldwideTi": 1_000_000, "regularTax": 250_000},
            {"paid": 180_000, "foreignPassive": 1_000_000, "worldwideGross": 10_000_000, "deduction": 1_500_000, "worldwideTi": 8_500_000, "regularTax": 1_700_000},
            {"paid": 100_050, "priorCarryforward": 150_050, "foreignPassive": 1_500_050, "worldwideGross": 11_500_000, "deduction": 1_500_000, "worldwideTi": 10_000_000, "regularTax": 1_800_000},
            {"paid": 50_000, "priorCarryforward": 300_050, "foreignPassive": 1_000_000, "worldwideGross": 10_000_000, "deduction": 1_500_000, "worldwideTi": 8_500_000, "regularTax": 1_700_000},
            {"paid": 300_000, "foreignPassive": 1_999_900, "worldwideGross": 12_000_000, "deduction": 1_575_000, "worldwideTi": 10_425_000, "regularTax": 1_750_000,
             "qdcg": {"foreignQdcgCents": 1_999_900, "worldwideNetCapitalGainCents": 2_500_000, "l1": 4_835_000, "l2": 53_340_000}},
            {"paid": 400_000, "foreignPassive": 2_500_050, "worldwideGross": 15_000_000, "deduction": 1_575_000, "worldwideTi": 13_425_000, "regularTax": 2_200_000,
             "qdcg": {"foreignQdcgCents": 2_000_050, "worldwideNetCapitalGainCents": 3_000_000, "l1": 4_835_000, "l2": 53_340_000}},
            {"paid": 400_000, "foreignPassive": 2_500_000, "worldwideGross": 3_500_000, "deduction": 1_575_000, "worldwideTi": 1_925_000, "regularTax": 0,
             "qdcg": {"foreignQdcgCents": 2_500_000, "worldwideNetCapitalGainCents": 2_500_000, "l1": 4_835_000, "l2": 53_340_000}},
            {"paid": 200_000, "foreignPassive": 800_050, "worldwideGross": 65_000_000, "deduction": 1_575_000, "worldwideTi": 63_425_000, "regularTax": 18_500_000,
             "qdcg": {"foreignQdcgCents": 500_050, "worldwideNetCapitalGainCents": 15_000_000, "l1": 4_835_000, "l2": 53_340_000}},
            {"paid": 300_000, "foreignPassive": 1_500_000, "worldwideGross": 12_000_000, "deduction": 1_575_000, "worldwideTi": 10_425_000, "regularTax": 1_750_000,
             "qdcg": {"foreignQdcgCents": 2_500_000, "worldwideNetCapitalGainCents": 2_500_000, "l1": 4_835_000, "l2": 53_340_000, "topRatePercent": 37}},
            {"paid": 500_000, "foreignPassive": 3_000_000, "worldwideGross": 18_000_000, "deduction": 0, "worldwideTi": 18_000_000, "regularTax": 2_200_000,
             "qdcg": {"foreignQdcgCents": 3_000_000, "worldwideNetCapitalGainCents": 3_000_000, "l1": 4_835_000, "l2": 53_340_000, "topRatePercent": 28, "stackingBaseCents": 10_000_000}},
            {"paid": 500_000, "foreignPassive": 3_000_000, "worldwideGross": 42_000_000, "deduction": 0, "worldwideTi": 42_000_000, "regularTax": 8_000_000,
             "qdcg": {"foreignQdcgCents": 3_000_000, "worldwideNetCapitalGainCents": 3_000_000, "l1": 4_835_000, "l2": 53_340_000, "topRatePercent": 28, "stackingBaseCents": 33_000_000}},
            {"paid": 600_000, "foreignPassive": 4_000_000, "worldwideGross": 30_000_000, "deduction": 1_575_000, "worldwideTi": 28_425_000, "regularTax": 6_500_000,
             "qdcg": {"foreignQdcgCents": 2_500_000, "worldwideNetCapitalGainCents": 4_000_000, "worldwide25Cents": 3_000_050, "worldwide28Cents": 2_000_050, "l1": 4_835_000, "l2": 53_340_000, "topRatePercent": 37}},
            {"paid": 550_000, "foreignPassive": 3_500_000, "worldwideGross": 25_000_000, "deduction": 0, "worldwideTi": 25_000_000, "regularTax": 5_800_000,
             "qdcg": {"foreignQdcgCents": 2_500_000, "worldwideNetCapitalGainCents": 3_000_000, "worldwide25Cents": 2_000_000, "worldwide28Cents": 4_000_000, "l1": 4_835_000, "l2": 53_340_000, "topRatePercent": 28, "stackingBaseCents": 20_000_000}},
            {"paid": 350_000, "foreignPassive": 2_500_000, "worldwideGross": 20_000_000, "deduction": 0, "worldwideTi": 20_000_000, "regularTax": 4_200_000,
             "qdcg": {"foreignQdcgCents": 2_000_000, "worldwideNetCapitalGainCents": 0, "worldwide25Cents": 3_000_000, "worldwide28Cents": 1_500_000, "l1": 4_835_000, "l2": 53_340_000, "topRatePercent": 37}},
            {"paid": 3_000_050, "foreignPassive": 30_000_050, "relatedExpenses": 24_000_050, "worldwideGross": 40_000_000, "deduction": 1_575_000, "worldwideTi": 13_900_000, "regularTax": 2_600_000},
            {"paid": 3_150_000, "foreignPassive": 7_000_050, "grossForeign": 20_000_050, "worldwideGross": 25_000_000, "deduction": 1_575_000, "worldwideTi": 10_425_000, "regularTax": 2_800_000},
            {"paid": 500_000, "foreignPassive": 2_000_000, "relatedExpenses": 1_900_000, "grossForeign": 60_000_000, "worldwideGross": 50_000_000, "deduction": 1_575_000, "worldwideTi": 9_000_000, "regularTax": 1_500_000},
        ):
            cases["form1116"].append({"mode": mode, **spec})
        for fields in (
            {"foreignPassive": 500_000}, {"foreignPassive": 500_001}, {"foreignPassive": 1, "totalGrossForeign": 600_000},
            {"foreignPassive": 0, "totalGrossForeign": 600_000}, {"foreignPassive": 600_000, "worldwideAssets": 0},
            {"foreignPassive": 600_000, "worldwideAssets": 1, "foreignAssets": 1, "investmentInterest": 1},
            {"foreignPassive": 600_000, "worldwideAssets": 1, "investmentInterest": None},
            {"foreignPassive": 600_000, "homeMortgageInterest": None}, {"foreignPassive": 600_000, "foreignAssets": None},
            {"foreignPassive": 600_000, "worldwideAssets": None},
        ):
            row = {"mode": mode, "paid": 100_000, "worldwideTi": 800_000, "regularTax": 200_000,
                   "homeMortgageInterest": 40_000, "investmentInterest": 30_000, "foreignAssets": 2, "worldwideAssets": 5, **fields}
            cases["form1116"].append({k: v for k, v in row.items() if v is not None})
    for table in tables:
        year, status = table["year"], table["status"]
        base_ex, phase_thr, r28_thr, pct = AMT_PARAMS[(year, status)]
        agi_thr = 7_500_000 if status == "mfs" else 15_000_000
        for mode in ROUNDING_MODES:
            row = {"year": year, "status": status, "mode": mode}
            for spec in (
                {"iso": 0, "pab": 0, "priorMtc": 0, "tiBeforeFloor": base_ex - 200_000, "ti": base_ex - 200_000,
                 "ncg": 0, "deductionUsed": "itemized", "deduction": 0, "saltCapped": 0,
                 "ftc": 0, "taxAfterFtc": 0, "ctcOdc": 0},
                {"iso": 0, "pab": 150_050, "priorMtc": 0, "tiBeforeFloor": base_ex - 500_000, "ti": base_ex - 500_000,
                 "ncg": 0, "deductionUsed": "itemized", "deduction": 0, "saltCapped": 0,
                 "ftc": 0, "taxAfterFtc": 0, "ctcOdc": 0},
                {"iso": 0, "pab": 8_000_050, "priorMtc": 0, "tiBeforeFloor": base_ex, "ti": base_ex,
                 "ncg": 0, "deductionUsed": "standard", "deduction": 1_575_000, "saltCapped": 0,
                 "ftc": 0, "taxAfterFtc": 1_200_000, "ctcOdc": 0},
                {"iso": 0, "pab": 0, "priorMtc": 0, "tiBeforeFloor": phase_thr + base_ex * 100 // pct, "ti": phase_thr + base_ex * 100 // pct,
                 "ncg": 4_000_000, "deductionUsed": "itemized", "deduction": 4_000_000, "saltCapped": 1_000_000,
                 "section68Reduction": 1_500_000, "senior": 100_000, "ftc": 0, "taxAfterFtc": 0, "ctcOdc": 0},
                {"iso": 15_000_050, "pab": 0, "priorMtc": 0, "tiBeforeFloor": 20_000_000, "ti": 20_000_000,
                 "ncg": 0, "deductionUsed": "standard", "deduction": 1_575_000, "saltCapped": 1_000_000,
                 "ftc": 0, "taxAfterFtc": 4_200_000, "ctcOdc": 0},
                {"iso": 25_000_000, "pab": 2_500_050, "priorMtc": 500_000, "tiBeforeFloor": phase_thr - 10_000_000, "ti": phase_thr - 10_000_000,
                 "ncg": 5_000_000, "deductionUsed": "itemized", "deduction": 4_000_000, "saltCapped": 1_000_000,
                 "section68Reduction": 250_000, "ftc": 25_000, "taxAfterFtc": 12_000_000, "careCredit": 120_000, "ctcOdc": 200_000},
                {"iso": 0, "pab": 0, "priorMtc": 1_250_050, "tiBeforeFloor": r28_thr + base_ex, "ti": r28_thr + base_ex,
                 "ncg": 1_000_000, "deductionUsed": "itemized", "deduction": 2_000_000, "saltCapped": 1_000_000,
                 "ftc": 0, "taxAfterFtc": 15_000_000, "careCredit": 60_000, "eduCredit": 150_000, "saversCredit": 40_000,
                 "ctcOdc": 220_000, "adoptionCredit": 100_000},
                {"iso": 5_000_000, "pab": 0, "priorMtc": 600_000, "tiBeforeFloor": base_ex + 5_000_000, "ti": base_ex + 5_000_000,
                 "ncg": 0, "deductionUsed": "itemized", "deduction": 0, "saltCapped": 0,
                 "ftc": 0, "taxAfterFtc": 2_200_000, "ctcOdc": 0, "excessAptc": 800_000},
                {"iso": 20_000_000, "pab": 1_000_050, "priorMtc": 0, "tiBeforeFloor": 12_000_000, "ti": 12_000_000,
                 "ncg": 0, "deductionUsed": "standard", "deduction": 1_575_000, "saltCapped": 0,
                 "ftc": 0, "taxAfterFtc": 2_000_000, "ctcOdc": 0,
                 "amtForm1116Passive": {"foreignTaxPaidCents": 600_050, "foreignPassiveIncomeCents": 3_000_050, "worldwideGrossIncomeCents": 13_575_000}},
                {"iso": 15_000_000, "pab": 0, "priorMtc": 0, "tiBeforeFloor": 18_000_000, "ti": 18_000_000,
                 "ncg": 0, "deductionUsed": "itemized", "deduction": 3_500_000, "saltCapped": 1_000_000,
                 "ftc": 0, "taxAfterFtc": 3_500_000, "ctcOdc": 0,
                 "amtForm1116Passive": {"foreignTaxPaidCents": 450_000, "priorCarryforwardCents": 125_050, "foreignPassiveIncomeCents": 2_500_000, "worldwideGrossIncomeCents": 21_500_000}},
                {"iso": 6_000_000, "pab": 0, "priorMtc": 0, "tiBeforeFloor": 14_000_000, "ti": 14_000_000,
                 "ncg": 3_000_000, "deductionUsed": "standard", "deduction": 1_575_000, "saltCapped": 0,
                 "ftc": 0, "taxAfterFtc": 2_000_000, "ctcOdc": 0,
                 "amtForm1116Passive": {"foreignTaxPaidCents": 600_000, "foreignPassiveIncomeCents": 3_000_000, "worldwideGrossIncomeCents": 15_575_000,
                                        "qdcg": {"foreignQdcgCents": 3_000_000, "worldwideNetCapitalGainCents": 3_000_000}}},
                {"iso": 25_000_000, "pab": 0, "priorMtc": 0, "tiBeforeFloor": 35_000_000, "ti": 35_000_000,
                 "ncg": 6_000_000, "deductionUsed": "standard", "deduction": 1_575_000, "saltCapped": 0,
                 "ftc": 0, "taxAfterFtc": 7_000_000, "ctcOdc": 0,
                 "amtForm1116Passive": {"foreignTaxPaidCents": 900_000, "foreignPassiveIncomeCents": 4_000_000, "worldwideGrossIncomeCents": 36_575_000,
                                        "qdcg": {"foreignQdcgCents": 4_000_000, "worldwideNetCapitalGainCents": 6_000_000}}},
                {"iso": 0, "pab": 0, "priorMtc": 0, "tiBeforeFloor": 2_000_000, "ti": 2_000_000,
                 "ncg": 0, "deductionUsed": "standard", "deduction": 135_000, "saltCapped": 0,
                 "ftc": 0, "taxAfterFtc": 200_000, "ctcOdc": 0, "kiddieTaxApplies": True},
                {"iso": 0, "pab": 0, "priorMtc": 0, "tiBeforeFloor": 700_000, "ti": 700_000,
                 "ncg": 0, "deductionUsed": "standard", "deduction": 130_000, "saltCapped": 0,
                 "ftc": 0, "taxAfterFtc": 50_000, "ctcOdc": 0, "kiddieTaxApplies": True, "childEarnedIncomeCents": -50_000},
                {"iso": 3_000_000, "pab": 0, "priorMtc": 0, "tiBeforeFloor": 455_000, "ti": 455_000,
                 "ncg": 0, "deductionUsed": "standard", "deduction": 445_000, "saltCapped": 0,
                 "ftc": 0, "taxAfterFtc": 73_200, "ctcOdc": 0, "kiddieTaxApplies": True, "childEarnedIncomeCents": 400_050},
                {"iso": 0, "pab": 0, "priorMtc": 0, "tiBeforeFloor": base_ex, "ti": base_ex,
                 "ncg": 0, "deductionUsed": "itemized", "deduction": 0, "saltCapped": 0,
                 "ftc": 0, "taxAfterFtc": 0, "ctcOdc": 0, "kiddieTaxApplies": True, "childEarnedIncomeCents": base_ex + 5_000_000},
            ):
                cases["form6251"].append({**row, **spec})
            for spec in (
                {"totalTax": 1_000_000, "actc": 0, "excessSs": 5_000, "priorTax": 900_000, "priorAgi": agi_thr,
                 "withheld": 0, "estimated": 900_000, "quarterly": [0, 0, 0, 900_000]},
                {"totalTax": 1_000_000, "actc": 0, "excessSs": 5_000, "priorTax": 900_000, "priorAgi": agi_thr,
                 "withheld": 0, "estimated": 900_000, "quarterly": [0, 0, 0, 900_000],
                 "annualized": [0, 0, 0, 1_000_000]},
                {"totalTax": 1_000_000, "actc": 0, "excessSs": 0, "priorTax": 900_000, "priorAgi": agi_thr,
                 "withheld": 0, "estimated": 900_000, "quarterly": [90_000, 180_000, 270_000, 360_000],
                 "annualized": [400_000, 600_000, 800_000, 1_000_000]},
                {"totalTax": 1_000_000, "actc": 0, "excessSs": 5_000, "priorTax": 900_000, "priorAgi": agi_thr,
                 "withheld": 600_100, "estimated": 0,
                 "quarterlyWithholding": [100_050, 150_050, 150_000, 200_000]},
                {"totalTax": 1_000_000, "actc": 0, "excessSs": 0, "priorTax": 900_000, "priorAgi": agi_thr,
                 "withheld": 600_000, "estimated": 0,
                 "quarterlyWithholding": [100_000, 100_000, 100_000, 100_000]},
                {"totalTax": 1_000_000, "actc": 0, "excessSs": 0, "priorTax": 900_000, "priorAgi": agi_thr,
                 "withheld": 900_001, "estimated": 0},
                {"totalTax": 1_000_000, "actc": 0, "excessSs": 0, "priorTax": 900_000, "priorAgi": agi_thr,
                 "withheld": 900_000, "estimated": 0},
                {"totalTax": 2_000_000, "actc": 100_000, "otherRefundable": 125_050, "excessSs": 50_000, "priorTax": 1_500_050, "priorAgi": agi_thr + 100,
                 "withheld": 1_200_000, "estimated": 450_000},
                {"totalTax": 2_000_000, "actc": 0, "otherRefundable": 500_000, "excessSs": 0, "priorTax": 1_500_050, "priorAgi": -150_050,
                 "withheld": 1_000_000, "estimated": 500_100},
                {"totalTax": 1_500_000, "actc": 0, "excessSs": 0, "priorTax": 800_000, "priorAgi": -50,
                 "withheld": 800_000, "estimated": 0},
            ):
                cases["form2210"].append({**row, **spec})
            for spec in (
                {"expenses": 650_050, "explicitBenefits": 100_050, "box10Benefits": 150_050, "box10InBox1": 50_000, "qualifyingPersons": 2,
                 "mfsException": False, "primaryWages": 9_000_000, "primarySe": 0, "primaryHalfSe": 0, "primaryMonths": 0,
                 "spouseWages": 0, "spouseSe": 0, "spouseHalfSe": 0, "spouseMonths": 10, "agi": 7_500_001, "taxAfterFtc": 500_000},
                {"expenses": 350_000, "explicitBenefits": 0, "box10Benefits": 400_000, "box10InBox1": 450_000, "qualifyingPersons": 1,
                 "mfsException": True, "primaryWages": 4_000_000, "primarySe": 500_000, "primaryHalfSe": 35_000, "primaryMonths": 0,
                 "spouseWages": 3_000_000, "spouseSe": 0, "spouseHalfSe": 0, "spouseMonths": 0, "agi": 15_000_001, "taxAfterFtc": 50_000},
                {"expenses": 0, "explicitBenefits": 0, "box10Benefits": 600_000, "qualifyingPersons": 0,
                 "mfsException": False, "primaryWages": 5_000_000, "primarySe": 0, "primaryHalfSe": 0, "primaryMonths": 0,
                 "spouseWages": 5_000_000, "spouseSe": 0, "spouseHalfSe": 0, "spouseMonths": 0, "agi": 1_500_000, "taxAfterFtc": 500_000},
                {"expenses": 600_000, "explicitBenefits": 0, "box10Benefits": 0, "qualifyingPersons": 2,
                 "mfsException": False, "primaryWages": 50_000, "primarySe": 0, "primaryHalfSe": 0, "primaryMonths": 8,
                 "spouseWages": 200_000, "spouseSe": 0, "spouseHalfSe": 0, "spouseMonths": 7, "agi": 4_000_000, "taxAfterFtc": 500_000},
                {"expenses": 600_000, "explicitBenefits": 0, "box10Benefits": 0, "qualifyingPersons": 2,
                 "mfsException": False, "primaryWages": 300_000, "primarySe": 0, "primaryHalfSe": 0, "primaryMonths": 9,
                 "spouseWages": 0, "spouseSe": 0, "spouseHalfSe": 0, "spouseMonths": 8, "agi": 4_000_000, "taxAfterFtc": 500_000},
                {"expenses": 600_000, "explicitBenefits": 0, "box10Benefits": 0, "qualifyingPersons": 1,
                 "mfsException": False, "primaryWages": 150_000, "primarySe": 0, "primaryHalfSe": 0, "primaryMonths": 5,
                 "spouseWages": 0, "spouseSe": 0, "spouseHalfSe": 0, "spouseMonths": 8, "agi": 4_000_000, "taxAfterFtc": 500_000},
                {"expenses": 600_000, "explicitBenefits": 0, "box10Benefits": 100_000, "qualifyingPersons": 2,
                 "mfsException": False, "primaryWages": 5_000_000, "primarySe": 0, "primaryHalfSe": 0, "primaryMonths": 0, "primaryFeie": 4_800_000,
                 "spouseWages": 4_000_000, "spouseSe": 0, "spouseHalfSe": 0, "spouseMonths": 0, "spouseFeie": 3_900_000, "agi": 5_000_000, "taxAfterFtc": 500_000},
                {"expenses": 800_000, "explicitBenefits": 0, "box10Benefits": 800_000, "qualifyingPersons": 1,
                 "mfsException": True, "primaryWages": 5_000_000, "primarySe": 0, "primaryHalfSe": 0, "primaryMonths": 0,
                 "spouseWages": 0, "spouseSe": 0, "spouseHalfSe": 0, "spouseMonths": 0, "agi": 5_000_000, "taxAfterFtc": 500_000},
                {"expenses": 800_000, "explicitBenefits": 0, "box10Benefits": 800_000, "qualifyingPersons": 1,
                 "mfsException": False, "primaryWages": 5_000_000, "primarySe": 0, "primaryHalfSe": 0, "primaryMonths": 0,
                 "spouseWages": 0, "spouseSe": 0, "spouseHalfSe": 0, "spouseMonths": 0, "agi": 5_000_000, "taxAfterFtc": 500_000},
            ):
                cases["form2441"].append({**row, **spec})
            for spec in (
                {"tips": 3_000_050, "overtime": 1_500_050, "primaryAge65": True, "spouseAge65": True,
                 "autoLoan": 1_200_050, "charity": 250_050, "agi": 15_025_001, "deductionUsed": "standard"},
                {"tips": 1_000_000, "overtime": 2_600_000, "primaryAge65": True, "spouseAge65": False,
                 "autoLoan": 800_000, "charity": 150_000, "agi": 30_000_001, "deductionUsed": "itemized"},
                {"tips": 1_000_000, "overtime": 500_000, "primaryAge65": True, "spouseAge65": False,
                 "autoLoan": 800_000, "charity": 0, "agi": 14_000_000, "deductionUsed": "standard",
                 "puertoRico": 1_000_050, "form4563": 1_000_050, "possession": 2_000_100},
            ):
                cases["obbb"].append({**row, **spec})
    for mode in ROUNDING_MODES:
        for box_e_spec in (
            {"year": 2025, "status": "mfs", "priorStatus": "mfj", "allocRatio": 0.4, "priorTax": 2_000_050, "priorAgi": 10_000_000,
             "totalTax": 2_500_000, "actc": 0, "excessSs": 0, "withheld": 800_000, "estimated": 0},
            {"year": 2025, "status": "single", "priorStatus": "mfj", "allocRatio": 0.65, "priorTax": 3_000_050, "priorAgi": 16_000_000,
             "totalTax": 3_500_000, "actc": 0, "excessSs": 0, "withheld": 1_000_000, "estimated": 500_000},
            {"year": 2025, "status": "mfj", "priorStatus": "mfs", "spousePriorTax": 600_050, "priorTax": 1_000_050, "priorAgi": 10_000_000,
             "totalTax": 3_000_000, "actc": 0, "excessSs": 0, "withheld": 1_760_000, "estimated": 0},
            {"year": 2025, "status": "mfs", "priorStatus": "mfj", "priorTax": 4_000_000, "priorAgi": 10_000_000,
             "totalTax": 1_500_000, "actc": 0, "excessSs": 0, "withheld": 1_400_000, "estimated": 0},
            {"year": 2026, "status": "mfj", "priorStatus": "single", "spousePriorTax": 750_000, "priorTax": 900_000, "priorAgi": 14_000_000,
             "totalTax": 2_500_000, "actc": 0, "excessSs": 0, "withheld": 1_650_000, "estimated": 0},
        ):
            cases["form2210"].append({"mode": mode, **box_e_spec})
        for table in tables:
            yr, st, thr, ph = table["year"], table["status"], table["threshold"], table["phase"]
            cases["qbiMulti"].extend([
                {"mode": mode, "year": yr, "status": st, "taxable": thr + ph // 2, "gain": 1_000_000, "reit": 50_050, "prior": 2_000_050,
                 "threshold": thr, "phase": ph,
                 "trades": [
                     {"qbiCents": 8_000_050, "w2WagesCents": 3_000_000, "ubiaCents": 1_000_000, "isSstb": True, "materialParticipation": True},
                     {"qbiCents": 4_000_000, "w2WagesCents": 1_500_000, "ubiaCents": 0, "isSstb": False, "materialParticipation": False},
                     {"qbiCents": -3_000_050, "w2WagesCents": 10_000_000, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 ]},
                {"mode": mode, "year": yr, "status": st, "taxable": 2_000_000, "gain": 0, "reit": 0, "prior": 0,
                 "threshold": thr, "phase": ph,
                 "trades": [
                     {"qbiCents": 60_050, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                     {"qbiCents": 50_050, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 ]},
            ])
        for qm_spec in (
            {"year": 2025, "status": "single", "taxable": 35_000_000, "gain": 0, "reit": 0, "prior": 0,
             "threshold": 19_730_000, "phase": 5_000_000,
             "trades": [
                 {"qbiCents": 10_000_050, "w2WagesCents": 2_000_050, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 {"qbiCents": 30_000_000, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
                 {"qbiCents": -8_000_050, "w2WagesCents": 10_000_000, "ubiaCents": 0, "isSstb": False, "materialParticipation": True},
             ]},
            {"year": 2025, "status": "single", "taxable": 5_000_000, "gain": 0, "reit": 0, "prior": 0,
             "threshold": 19_730_000, "phase": 5_000_000,
             "trades": [
                 {"qbiCents": 10_000, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": False},
                 {"qbiCents": 10_000, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": False},
                 {"qbiCents": 10_000, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": False},
                 {"qbiCents": -1, "w2WagesCents": 0, "ubiaCents": 0, "isSstb": False, "materialParticipation": False},
             ]},
        ):
            cases["qbiMulti"].append({"mode": mode, **qm_spec})
        for table in tables:
            yr, st = table["year"], table["status"]
            zero_at_a = 7_500_000 if st == "mfs" else 15_000_000
            cases["form8582Activities"].extend([
                {"mode": mode, "year": yr, "status": st, "incomeBefore": zero_at_a - 3_000_000, "adjustments": 500_000,
                 "rePro": False, "livedApart": True, "additionalRental": 250_000, "portfolioRoyalties": 300_000,
                 "halfSe": 400_000, "disposedAll": False,
                 "activities": [
                     {"currentIncomeOrLossCents": -2_000_050, "priorSuspendedLossCents": 0, "activeRentalParticipation": True, "materialParticipation": False, "disposedInFull": False},
                     {"currentIncomeOrLossCents": -1_000_050, "priorSuspendedLossCents": 500_050, "activeRentalParticipation": False, "materialParticipation": False, "disposedInFull": True},
                     {"currentIncomeOrLossCents": -800_050, "priorSuspendedLossCents": 400_000, "activeRentalParticipation": False, "materialParticipation": False, "disposedInFull": False},
                 ]},
                {"mode": mode, "year": yr, "status": st, "incomeBefore": 5_000_000, "adjustments": 200_000,
                 "rePro": True, "livedApart": False, "additionalRental": 100_000, "portfolioRoyalties": 150_000,
                 "halfSe": 600_000, "disposedAll": False,
                 "activities": [
                     {"currentIncomeOrLossCents": -4_000_050, "priorSuspendedLossCents": 0, "activeRentalParticipation": True, "materialParticipation": True, "disposedInFull": False},
                     {"currentIncomeOrLossCents": 1_000_000, "priorSuspendedLossCents": 0, "activeRentalParticipation": False, "materialParticipation": False, "disposedInFull": False},
                     {"currentIncomeOrLossCents": -2_500_000, "priorSuspendedLossCents": 500_000, "activeRentalParticipation": True, "disposedInFull": False},
                 ]},
            ])
        for f85_spec in (
            {"year": 2025, "status": "single", "incomeBefore": 30_000_000, "adjustments": 0, "rePro": False, "livedApart": True,
             "additionalRental": 0, "portfolioRoyalties": 0, "halfSe": 0, "disposedAll": False,
             "activities": [
                 {"currentIncomeOrLossCents": 1_200_000, "priorSuspendedLossCents": 200_000, "activeRentalParticipation": False, "selfRentalRecharacterization": True, "disposedInFull": False},
                 {"currentIncomeOrLossCents": -400_000, "priorSuspendedLossCents": 0, "activeRentalParticipation": False, "selfRentalRecharacterization": True, "disposedInFull": False},
             ]},
            {"year": 2025, "status": "single", "incomeBefore": 20_000_000, "adjustments": 0, "rePro": False, "livedApart": True,
             "additionalRental": 0, "portfolioRoyalties": 75_000, "halfSe": 0, "disposedAll": True,
             "activities": [
                 {"currentIncomeOrLossCents": -1_200_050, "priorSuspendedLossCents": 300_000, "activeRentalParticipation": False, "materialParticipation": False, "disposedInFull": False},
                 {"currentIncomeOrLossCents": -900_000, "priorSuspendedLossCents": 200_050, "activeRentalParticipation": False, "materialParticipation": False, "disposedInFull": False},
             ]},
        ):
            cases["form8582Activities"].append({"mode": mode, **f85_spec})
    for mode in ROUNDING_MODES:
        for spec in (
            {"ndBasis": 700_000, "priorBasis": 0, "yearEnd": 0, "distributions": 0, "rothConversion": 700_000, "reported1099R": 700_000},
            {"ndBasis": 700_000, "priorBasis": 300_050, "yearEnd": 9_000_000, "distributions": 100_050, "rothConversion": 700_050, "reported1099R": 0},
            {"ndBasis": 700_000, "priorBasis": 0, "yearEnd": 300_000, "distributions": 0, "rothConversion": 0, "reported1099R": 700_000},
            {"ndBasis": 0, "priorBasis": 0, "yearEnd": 500_000, "distributions": 250_000, "rothConversion": 100_000, "reported1099R": 100_000},
            {"ndBasis": 800_000, "priorBasis": 500_000, "yearEnd": 0, "distributions": 400_000, "rothConversion": 600_000, "reported1099R": 600_000},
        ):
            cases["form8606"].append({"mode": mode, **spec})
    for mode in ROUNDING_MODES:
        for claimed, early1, simple_s, other7 in (
            (0, 500_050, 0, 0),
            (600_051, 500_050, 0, 0),
            (500_050, 0, 500_050, 0),
            (10, 0, 500_050, 0),
            (0, 200_050, 300_050, 0),
            (750_050, 200_050, 300_050, 100_050),
            (0, 123_456, 234_567, 50_000),
        ):
            cases["retirement"].append({
                "mode": mode, "year": 2025, "status": "single",
                "entered": claimed, "early1": early1, "simpleS": simple_s, "other7": other7,
                "pension": 10_005, "basis": 301_050, "yearEnd": 2_000_049,
            })
        for ret_year in (2022, 2024, 2025, 2026):
            cases["retirement"].append({
                "mode": mode, "year": ret_year, "status": "mfj",
                "entered": 200_050, "early1": 150_050, "simpleS": 100_050, "other7": 50_000,
                "pension": 25_005, "ndBasis": 700_000, "basis": 300_050, "yearEnd": 1_500_049, "rothConversion": 500_000,
                "spouse": {
                    "entered": 100_050, "early1": 120_050, "simpleS": 80_050, "other7": 0,
                    "pension": 15_005, "ndBasis": 600_000, "basis": 200_050, "yearEnd": 900_049, "rothConversion": 400_050,
                },
            })
        for non_mfj_status in ("single", "hoh", "mfs"):
            cases["retirement"].append({
                "mode": mode, "year": 2026, "status": non_mfj_status,
                "entered": 0, "early1": 200_050, "simpleS": 0, "other7": 50_000,
                "pension": 10_005, "basis": 150_000, "yearEnd": 1_000_000,
                "spouse": {
                    "entered": 0, "early1": 300_000, "simpleS": 100_000, "other7": 0,
                    "pension": 20_000, "ndBasis": 500_000, "basis": 0, "yearEnd": 0, "rothConversion": 500_000,
                },
            })
        for year in (2022, 2023, 2024, 2025, 2026):
            for region in ("contiguous", "alaska", "hawaii"):
                base_fpl, inc_fpl = FORM_8962_FPL[year][region]
                fpl2 = base_fpl + inc_fpl
                cases["form8962"].append({
                    "mode": mode, "year": year, "status": "mfj", "region": region, "familySize": 2,
                    "agi": fpl2 * 2 + 50_050, "taxExemptInt": 0, "depMagi": 0, "mfsException": False,
                    "annual": {"enrollmentPremiumsCents": 1_200_000, "slcspCents": 1_000_000, "aptcCents": 950_000},
                })
            base_fpl, _ = FORM_8962_FPL[year]["contiguous"]
            for status in ("single", "mfj", "hoh"):
                for pct_num in (150, 250, 350):
                    cases["form8962"].append({
                        "mode": mode, "year": year, "status": status, "region": "contiguous", "familySize": 1,
                        "agi": (base_fpl * pct_num) // 100, "taxExemptInt": 0, "depMagi": 0, "mfsException": False,
                        "annual": {"enrollmentPremiumsCents": 1_200_000, "slcspCents": 400_000, "aptcCents": 1_000_000},
                    })
        for f8962_spec in (
            {"year": 2025, "status": "hoh", "region": "contiguous", "familySize": 3, "agi": -500_050, "taxExemptInt": 0, "depMagi": 0, "mfsException": False,
             "annual": {"enrollmentPremiumsCents": 1_200_000, "slcspCents": 1_100_000, "aptcCents": 700_000}},
            {"year": 2026, "status": "single", "region": "contiguous", "familySize": 1, "agi": -300_050, "taxExemptInt": 2_500_000, "depMagi": 0, "mfsException": False,
             "annual": {"enrollmentPremiumsCents": 1_200_000, "slcspCents": 1_100_000, "aptcCents": 700_000}},
            {"year": 2026, "status": "hoh", "region": "hawaii", "familySize": 2, "agi": -100_050, "taxExemptInt": 0, "nontaxableSs": 50_050, "depMagi": 0, "mfsException": False,
             "annual": {"enrollmentPremiumsCents": 1_000_000, "slcspCents": 900_000, "aptcCents": 600_000}},
            {"year": 2025, "status": "mfs", "region": "contiguous", "familySize": 2, "agi": 4_000_000, "taxExemptInt": 0, "depMagi": 0, "mfsException": False,
             "annual": {"enrollmentPremiumsCents": 1_200_000, "slcspCents": 1_100_000, "aptcCents": 700_000}},
            {"year": 2025, "status": "mfs", "region": "contiguous", "familySize": 2, "agi": 4_000_000, "taxExemptInt": 0, "depMagi": 0, "mfsException": True,
             "annual": {"enrollmentPremiumsCents": 1_200_000, "slcspCents": 1_100_000, "aptcCents": 700_000}},
            {"year": 2025, "status": "single", "region": "contiguous", "familySize": 1, "agi": 7_500_000, "taxExemptInt": 0, "depMagi": 0, "mfsException": False,
             "annual": {"enrollmentPremiumsCents": 1_400_000, "slcspCents": 1_300_000, "aptcCents": 500_000}},
            {"year": 2026, "status": "single", "region": "contiguous", "familySize": 1, "agi": 6_260_000, "taxExemptInt": 0, "depMagi": 0, "mfsException": False,
             "annual": {"enrollmentPremiumsCents": 1_200_000, "slcspCents": 1_100_000, "aptcCents": 400_000}},
            {"year": 2026, "status": "single", "region": "contiguous", "familySize": 1, "agi": 6_260_001, "taxExemptInt": 0, "depMagi": 0, "mfsException": False,
             "annual": {"enrollmentPremiumsCents": 1_200_000, "slcspCents": 1_100_000, "aptcCents": 400_000}},
            {"year": 2026, "status": "single", "region": "contiguous", "familySize": 1, "agi": 6_000_000, "taxExemptInt": 0, "nontaxableSs": 260_050, "depMagi": 0, "mfsException": False,
             "annual": {"enrollmentPremiumsCents": 1_200_000, "slcspCents": 1_100_000, "aptcCents": 400_000}},
            {"year": 2026, "status": "mfj", "region": "alaska", "familySize": 4, "agi": 9_500_050, "taxExemptInt": 20_050, "nontaxableSs": 150_050, "depMagi": 10_050, "mfsException": False,
             "months": [
                 {"enrollmentPremiumsCents": 150_050, "slcspCents": 140_050, "aptcCents": 100_050},
                 {"enrollmentPremiumsCents": 150_050, "slcspCents": 140_050, "aptcCents": 120_000},
                 {"enrollmentPremiumsCents": 0, "slcspCents": 0, "aptcCents": 0},
             ]},
        ):
            cases["form8962"].append({"mode": mode, **f8962_spec})
        if mode == "cents":
            for status, boundaries in (("single", (2_500_000, 3_400_000)), ("mfj", (3_200_000, 4_400_000)), ("mfs", (0,))):
                for boundary in boundaries:
                    for offset in (-1, 0, 1):
                        expected = (1 if offset > 0 else 0) if status == "mfs" or boundary == boundaries[0] else (450_000 if status == "single" else 600_000) + (1 if offset > 0 else 0)
                        cases["socialSecurity"].append({"mode": mode, "year": 2025, "status": status, "gross": 2_000_000,
                            "magiExSs": boundary + offset - 1_000_000, "taxExemptInt": 0, "mfsLivedApart": False,
                            "boundaryExpected": expected})
        for ss_spec in (
            {"status": "single", "gross": 0, "magiExSs": 3_000_000, "taxExemptInt": 0, "mfsLivedApart": False},
            {"status": "single", "gross": 2_000_050, "magiExSs": 1_000_050, "taxExemptInt": 100_050, "mfsLivedApart": False},
            {"status": "single", "gross": 2_000_050, "magiExSs": 2_000_050, "taxExemptInt": 100_050, "mfsLivedApart": False},
            {"status": "single", "gross": 2_000_050, "magiExSs": 6_000_050, "taxExemptInt": 100_050, "mfsLivedApart": False},
            {"status": "hoh", "gross": 2_400_000, "magiExSs": 2_000_000, "taxExemptInt": 0, "mfsLivedApart": False},
            {"status": "mfj", "gross": 3_600_050, "magiExSs": 1_200_050, "taxExemptInt": 50_000, "mfsLivedApart": False},
            {"status": "mfj", "gross": 3_600_050, "magiExSs": 2_400_050, "taxExemptInt": 50_000, "mfsLivedApart": False},
            {"status": "mfj", "gross": 3_600_050, "magiExSs": 8_000_050, "taxExemptInt": 50_000, "mfsLivedApart": False},
            {"status": "mfs", "gross": 2_400_050, "magiExSs": 500_050, "taxExemptInt": 0, "mfsLivedApart": False},
            {"status": "mfs", "gross": 2_400_050, "magiExSs": 500_050, "taxExemptInt": 0, "mfsLivedApart": True},
        ):
            cases["socialSecurity"].append({"mode": mode, "year": 2025, **ss_spec})
    return cases
