"""Z3 branch-witness extractors and concrete Bun-sync test case generators."""

from __future__ import annotations

from z3 import Ints as Ints, Not as Not, sat as sat
from common import solve as solve
from form_2210 import form_2210_model as form_2210_model
from form_6251 import AMT_PARAMS as AMT_PARAMS, form_6251_model as form_6251_model
from form_8962 import FORM_8962_FPL as FORM_8962_FPL
from form_8995a import qbi_z3 as qbi_z3
from qdcg import qdcg_model as qdcg_model
from schedule_d import schedule_d_model as schedule_d_model

from z3 import IntVal, simplify

from common import (
    CheckError, HSA_LIMITS, OASDI_BASES, ROUNDING_MODES, SCHEDULE_A_EXPENSES,
    rate_nonnegative,
)
from schedule_a import salt_effective_bounds, salt_params

from witness_cases import extract_z3_witnesses as extract_z3_witnesses  # noqa: E402
from federal_credits_surtax_cases import assert_federal_replay_witnesses as assert_federal_replay_witnesses, federal_credits_surtax_cases as federal_credits_surtax_cases  # noqa: E402


def worksheet_cases(tables: list[dict]) -> dict:
    expected_pairs = {(year, status) for year in HSA_LIMITS for status in ("single", "mfj", "hoh", "mfs")}
    if {(table["year"], table["status"]) for table in tables} != expected_pairs:
        raise CheckError(3, "drift: expected all 20 federal year/status pairs")
    cases = {"scheduleA": [], "hsa": [], "dependent": [], "se": [], "form8582": []}
    cliff_profit = {
        mode: next(profit for profit in range(43_000, 44_000)
                   if simplify(rate_nonnegative(IntVal(profit), 9235, 10_000, mode)).as_long() >= 40_000)
        for mode in ROUNDING_MODES
    }
    for table in tables:
        year, status = table["year"], table["status"]
        line1, line9_floor, threshold, rate, _divisor = salt_params(table)
        cap, floor = salt_effective_bounds(salt_params(table))
        hsa_self, family = HSA_LIMITS[year]
        wage_base = OASDI_BASES[year]
        phaseout_threshold = 40_000_000 if status == "mfj" else 20_000_000
        for mode in ROUNDING_MODES:
            row = {"year": year, "status": status, "mode": mode}
            schedule_a_inputs = [
                (-1, cap + 100, 123, 1_000, 2_000, -1),
                (653, cap, 49, 100, 1_000, 653),
                (667, cap, 50, 1_000, 100, 667),
                (table["ordinary"][-1] + 123_450, cap, 0, 1_000_000, 0, table["ordinary"][-1] + 123_450),
                (table["ordinary"][-1] + 500_000, cap, 0, 1_000_000, 0, table["ordinary"][-1] - 100_000),
                (table["ordinary"][-1] + 800_000, cap, 0, 1_000_000, 0, table["ordinary"][-1] + 200_000),
                (1_000_000, cap - 50, 75_001, 100_050, 2_550, 1_000_000),
                (1_000_000, cap + 50, 75_050, 100_050, 5_000, 1_000_000),
                (1_000_000, cap + 50, 75_050, 100_050, 400_050, 1_000_000),
                (1_000_000, cap + 50, 75_050, 400_050, 400_050, 1_000_000),
                (1_000_000, cap + 50, 75_050, 800_000, 400_050, 1_000_000),
            ]
            if rate:
                floor_agi = threshold + (line1 - line9_floor) * 100 // rate
                schedule_a_inputs += [
                    (agi, cap + 100, 0, 0, 0, agi)
                    for agi in (threshold, threshold + 501, floor_agi - 1_001, floor_agi + 1_001)
                ]
            for agi, salt, med, cash, noncash, ibi in schedule_a_inputs:
                expenses = {
                    **dict(zip(SCHEDULE_A_EXPENSES, (salt, med, cash, noncash, 1_050, 250), strict=True)),
                    "realEstateTaxesCents": 125_050 if salt >= cap else 50,
                    "personalPropertyTaxesCents": 30_050 if salt > 0 else 0,
                }
                cases["scheduleA"].append({
                    **row, "agi": agi, "incomeBeforeItemizing": ibi,
                    "expenses": expenses, "ordinary": table["ordinary"],
                })
            for mort_int, avg_bal, post_bal, grandfathered in (
                (6_000_050, 120_000_050, 0, False),
                (6_000_050, 120_000_050, 0, True),
                (4_500_000, 60_000_000, 0, False),
                (5_000_050, 60_000_050, 30_000_050, True),
                (6_500_050, 85_000_050, 25_000_050, True),
                (4_000_050, 40_000_050, 50_000_050, False),
            ):
                expenses = {
                    **dict(zip(SCHEDULE_A_EXPENSES, (cap, 0, 500_050, 400_050, mort_int, 0), strict=True)),
                    "mortgageAverageBalanceCents": avg_bal,
                    "mortgagePostDec2017AverageBalanceCents": post_bal,
                    "mortgagePreDec2017Grandfathered": grandfathered,
                }
                cases["scheduleA"].append({
                    **row, "agi": 10_000_000, "incomeBeforeItemizing": 10_000_000,
                    "expenses": expenses, "ordinary": table["ordinary"],
                })
            for mort_int, pre_bal, post_bal, legacy_gf in (
                (5_000_050, 60_000_050, 30_000_050, None),
                (6_000_000, 90_000_000, 30_000_000, False),
                (4_500_000, 0, 90_000_000, None),
            ):
                expenses = {
                    **dict(zip(SCHEDULE_A_EXPENSES, (cap, 0, 500_050, 400_050, mort_int, 0), strict=True)),
                    "mortgagePreDec2017AverageBalanceCents": pre_bal,
                    "mortgagePostDec2017AverageBalanceCents": post_bal,
                    **({"mortgagePreDec2017Grandfathered": legacy_gf} if legacy_gf is not None else {}),
                }
                cases["scheduleA"].append({
                    **row, "agi": 10_000_000, "incomeBeforeItemizing": 10_000_000,
                    "expenses": expenses, "ordinary": table["ordinary"],
                })
            for inv_int, gamb_loss, gamb_win in (
                (123_450, 50_050, 80_000),
                (200_050, 90_000, 12_345),
            ):
                expenses = {
                    **dict(zip(SCHEDULE_A_EXPENSES, (cap, 0, 500_050, 400_050, 1_050, 250), strict=True)),
                    "gamblingLossesCents": gamb_loss,
                }
                cases["scheduleA"].append({
                    **row, "agi": 10_000_000, "incomeBeforeItemizing": 10_000_000,
                    "expenses": expenses, "ordinary": table["ordinary"],
                    "investmentInterestCents": inv_int, "gamblingWinningsCents": gamb_win,
                })
            for extra_sa in (
                {
                    "secondHomeBoatOrRv": {
                        "hasSleepingSpace": True, "hasCookingFacilities": True, "hasToiletFacilities": True,
                        "rentedDuringYear": False, "rentalDays": 0, "personalUseDays": 0,
                        "interestCents": 800_050, "averageBalanceCents": 20_000_000, "preDec2017Grandfathered": False,
                    },
                },
                {
                    "secondHomeBoatOrRv": {
                        "hasSleepingSpace": True, "hasCookingFacilities": True, "hasToiletFacilities": True,
                        "rentedDuringYear": True, "rentalDays": 120, "personalUseDays": 15,
                        "interestCents": 600_000, "averageBalanceCents": 15_000_000, "preDec2017Grandfathered": False,
                    },
                },
                {
                    "secondHomeBoatOrRv": {
                        "hasSleepingSpace": True, "hasCookingFacilities": True, "hasToiletFacilities": False,
                        "rentedDuringYear": False, "rentalDays": 0, "personalUseDays": 30,
                        "interestCents": 500_050, "averageBalanceCents": 15_000_000, "preDec2017Grandfathered": False,
                    },
                },
                {
                    "secondHomeBoatOrRv": {
                        "hasSleepingSpace": True, "hasCookingFacilities": True, "hasToiletFacilities": True,
                        "rentedDuringYear": True, "rentalDays": 200, "personalUseDays": 15,
                        "interestCents": 400_000, "averageBalanceCents": 10_000_000, "preDec2017Grandfathered": False,
                    },
                },
                {
                    "charitableVolunteerMiles": 500,
                    "conservationEasement": {
                        "fairMarketValueCents": 3_000_000, "qualifiedFarmerOrRancher": False, "priorYearCarryforwardCents": 500_050,
                    },
                    "medicalHomeImprovements": [
                        {"costCents": 900_050, "homeValueIncreaseCents": 200_000, "disabilityAccessibility": False},
                        {"costCents": 300_000, "homeValueIncreaseCents": 250_000, "disabilityAccessibility": True},
                    ],
                },
            ):
                expenses = {
                    **dict(zip(SCHEDULE_A_EXPENSES, (cap, 400_000, 1_000_000, 500_000, 1_200_000, 0), strict=True)),
                    **extra_sa,
                }
                cases["scheduleA"].append({
                    **row, "agi": 10_000_000, "incomeBeforeItemizing": 10_000_000,
                    "expenses": expenses, "ordinary": table["ordinary"],
                })
            hsa_inputs = [
                {"coverage": "self", "months": 5, "direct": 640_050, "value": 59_850,
                 "distributions": [{"box1GrossDistributionCents": 150_050, "qualifiedMedicalExpensesCents": 43_050,
                                    "rolloverCents": 20_000}]},
                {"coverage": "self", "months": 1, "lastMonth": True, "direct": 640_050,
                 "distributions": [{"box1GrossDistributionCents": 150_150, "additionalTaxException": True}]},
                {"coverage": "self", "months": 12, "employer": hsa_self + 60_000, "direct": 40_000,
                 "distributions": [
                     {"box1GrossDistributionCents": 35_050, "box2EarningsOnExcessCents": 5_050,
                      "timelyExcessContributionWithdrawalCents": 30_000},
                     {"box1GrossDistributionCents": 90_050, "qualifiedMedicalExpensesCents": 20_050,
                      "timelyExcessContributionWithdrawalCents": 50_000},
                 ]},
                {"coverage": "self", "months": 12, "employer": hsa_self + 50_000, "direct": 0,
                 "distributions": [{"box1GrossDistributionCents": 50_000,
                                    "timelyExcessContributionWithdrawalCents": 50_000}]},
                {"coverage": "family", "spouseCoverage": "family", "months": 0, "spouseMonths": 7,
                 "spouseEmployer": 200_000, "spouseDirect": 300_000,
                 "spouseDistributions": [
                     {"box1GrossDistributionCents": 100_050, "timelyExcessContributionWithdrawalCents": 80_000},
                     {"box1GrossDistributionCents": 60_050, "qualifiedMedicalExpensesCents": 10_000,
                      "additionalTaxException": True},
                 ]},
                {"coverage": "self", "employer": hsa_self - 1_000, "direct": 1_500},
                {"coverage": "self", "employer": hsa_self + 100},
                {"coverage": "family", "spouseCoverage": "self"},
                {"coverage": "self", "spouseCoverage": "family", "agreed": 50, "primaryCatchup": True,
                 "spouseCatchup": True, "employer": 60_050, "spouseEmployer": 100_050, "spouseDirect": 150_050},
                {"coverage": "family", "spouseCoverage": "family", "agreed": family - 50},
                {"coverage": "family", "spouseDirect": 150_050},
                {"coverage": "self", "months": 12, "medicareStartMonth": 7, "lastMonth": True,
                 "primaryCatchup": True, "direct": 200_050, "priorExcess": 100_050},
                {"coverage": "self", "months": 12, "medicareStartMonth": 1, "primaryCatchup": True,
                 "direct": 50_000, "priorExcess": 80_050, "value": 90_000},
                {"coverage": "family", "spouseCoverage": "family", "months": 12, "spouseMonths": 12,
                 "spouseMedicareStartMonth": 4, "spouseLastMonth": True, "spouseCatchup": True,
                 "direct": 100_000, "priorExcess": 250_050, "spousePriorExcess": 300_050},
                {"coverage": "family", "spouseCoverage": "self", "months": 12, "spouseMonths": 5,
                 "primaryCatchup": True, "direct": 22_501, "spouseDirect": 106_300},
                {"coverage": "family", "spouseCoverage": "family", "months": 12, "spouseMonths": 12,
                 "spouseMedicareStartMonth": 1, "primaryCatchup": True, "spouseCatchup": True,
                 "direct": 400_000, "priorExcess": 100_000,
                 "distributions": [{"box1GrossDistributionCents": 100_000, "qualifiedMedicalExpensesCents": 0}]},
                {"coverage": "self", "months": 12, "priorExcess": 100_000, "direct": 0,
                 "distributions": [{"box1GrossDistributionCents": 100_000, "qualifiedMedicalExpensesCents": 0}]},
                {"coverage": "self", "months": 12, "direct": 100_000,
                 "lastMonthFailure": 250_050, "qhfdFailure": 150_075},
                {"coverage": "family", "spouseCoverage": "self", "months": 12, "spouseMonths": 12, "direct": 50_000,
                 "lastMonthFailure": 100_005, "spouseLastMonthFailure": 300_050, "spouseQhfdFailure": 90_025},
                {"coverage": "self", "months": 12, "direct": 400_000, "primaryClaimable": True},
                {"coverage": "family", "spouseCoverage": "self", "months": 12, "spouseMonths": 12,
                 "direct": 300_000, "spouseDirect": 300_000, "spouseClaimable": True},
            ]
            cases["hsa"].extend({**row, **hsa} for hsa in hsa_inputs)
            zero_at_8582 = 7_500_000 if status == "mfs" else 15_000_000
            for rental_raw, add_r, roy, inc_b, adj, act, lived_apart, prior_susp, prior_non_act, prior_act, half_se, disposed_all in (
                (500_050, 0, 100_000, 8_000_000, 0, True, True, 0, 0, True, 0, False),
                (500_050, 0, 100_000, 8_000_000, 0, True, True, 200_050, 0, True, 0, False),
                (500_050, 0, 100_000, zero_at_8582 + 100, 0, False, False, 1_500_050, 0, True, 0, False),
                (500_050, 0, 100_000, zero_at_8582 + 100, 0, False, False, 1_500_050, 0, True, 0, True),
                (-3_000_050, -50_000, 200_000, zero_at_8582 - 6_000_000, 100_000, True, True, 400_050, 0, True, 0, False),
                (-3_000_050, 0, 250_000, zero_at_8582 - 2_000_051, 0, True, True, 0, 0, True, 0, False),
                (-3_000_050, 0, 0, zero_at_8582 + 100, 0, True, True, 500_000, 0, True, 0, False),
                (-3_000_050, 0, 0, zero_at_8582 + 100, 0, False, False, 500_000, 0, True, 0, True),
                (-1_000_000, 0, 50_000, 5_000_000, 0, False, True, 0, 0, True, 0, False),
                (-1_000_000, 0, 50_000, 5_000_000, 0, True, False, 0, 0, True, 0, False),
                (500_000, 0, 0, 6_000_000, 0, True, True, 0, 1_200_000, True, 0, False),
                (-800_000, 0, 0, 6_000_000, 0, True, True, 500_000, 1_000_000, False, 0, False),
                (-2_000_000, 0, 0, zero_at_8582 - 1_000_000, 800_000, True, True, 0, 0, True, 800_000, False),
            ):
                cases["form8582"].append({
                    **row, "rentalRaw": rental_raw, "additionalRental": add_r, "royalties": roy,
                    "incomeBefore": inc_b, "adjustments": adj, "active": act, "livedApart": lived_apart,
                    "priorSuspended": prior_susp, "priorNonActive": prior_non_act,
                    "priorActive": prior_act, "halfSe": half_se, "disposedAll": disposed_all,
                })
            for offset, children, others, tax, wages, profit, half_se, extra_dep in (
                (0, 0, 0, 0, 0, 0, 0, {}),
                (0, 0, 1, 30_000, 900_000, 0, 0, {}),
                (0, 1, 1, 300_000, 600_000, -100_000, 0, {}),
                (1, 1, 1, 30_000, 600_050, 100_000, 1_050, {}),
                (100_000, 1, 1, 0, 2_000_000, 0, 0, {}),
                (100_001, 1, 1, 0, 2_000_000, 0, 0, {}),
                (10_000_001, 1, 0, 50_000, 500_000, 0, 0, {}),
                (0, 2, 0, 50_000, 1_200_000, 0, 0, {"ssWithheld": 250_050, "medicareWithheld": 75_050}),
                (0, 3, 0, 200_000, 600_000, 0, 0, {"ssWithheld": 150_050, "medicareWithheld": 45_050, "eic": 30_000, "excessSs": 5_000}),
                (0, 3, 0, 50_000, 800_000, 200_000, 15_000, {"ssWithheld": 480_050, "medicareWithheld": 120_050, "eic": 20_000, "addlMedWage": 10_000, "addlMedSe": 5_050, "addlMedWithheld": 4_000}),
                (0, 3, 0, 150_000, 3_650_000, 0, 0, {"ssWithheld": 226_300, "medicareWithheld": 52_925}),
            ):
                cases["dependent"].append({
                    **row, "agi": phaseout_threshold + offset, "children": children, "others": others,
                    "tax": tax, "wages": wages, "profit": profit, "halfSe": half_se, **extra_dep,
                })
            for profit, box3 in (
                (-50_000, wage_base), (0, wage_base), (cliff_profit[mode] - 1, 0), (cliff_profit[mode], 0),
                (123_456, wage_base - 4_950), (123_456, wage_base + 50),
                (2 * wage_base, wage_base // 2 + 50),
            ):
                cases["se"].append({
                    **row, "primaryProfit": 0 if status == "mfj" else profit,
                    "spouseProfit": profit if status == "mfj" else 0,
                    "primaryBox3": wage_base + 100 if status == "mfj" else box3,
                    "spouseBox3": box3 if status == "mfj" else wage_base + 100,
                })
            if status == "mfj":
                for p_prof, p_b3, s_prof, s_b3 in (
                    (500_050, wage_base - 200_000, 800_050, 1_000_000),
                    (cliff_profit[mode], 0, cliff_profit[mode] - 1, 0),
                    (2 * wage_base, wage_base + 50, 300_000, wage_base - 100_000),
                ):
                    cases["se"].append({
                        **row, "primaryProfit": p_prof, "spouseProfit": s_prof,
                        "primaryBox3": p_b3, "spouseBox3": s_b3,
                    })
    return cases

from worksheet_expected import extra_form_cases as extra_form_cases, worksheet_expected as worksheet_expected  # noqa: E402
