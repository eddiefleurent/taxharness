"""Parameter-aware fixtures and mutant specs for the 16 federal Z3 worksheet models."""

from __future__ import annotations

from deduction_credit_worksheets import (
    form_5695_part1,
    form_5695_part2,
    form_8396,
    home_sale_exclusion,
    ira_deduction,
    qsbs_exclusion,
    se_benefits,
)
from supplemental_income_worksheets import (
    form_1099q,
    form_1116_vintages,
    form_4137_8919,
    form_8815_exclusion,
    form_8958,
    individual_adjustments,
    qcd_exclusion,
    schedule_r,
    state_tax_refund,
)
from worksheet_params import FILING_STATUSES, YEARS

ALL_YEAR_STATUS = tuple((y, s) for y in YEARS for s in FILING_STATUSES)
ALL_YEARS_SINGLE = tuple((y, "single") for y in YEARS)
ALL_YEARS_MFS = tuple((y, "mfs") for y in YEARS)

DEDUCTION_CREDIT_SCOPES = {
    form_5695_part2: ALL_YEARS_SINGLE,
    form_5695_part1: ALL_YEARS_SINGLE,
    ira_deduction: ALL_YEAR_STATUS,
    qsbs_exclusion: ALL_YEAR_STATUS,
    home_sale_exclusion: ALL_YEAR_STATUS,
    form_8396: ALL_YEARS_SINGLE,
    se_benefits: ALL_YEARS_SINGLE,
}

SUPPLEMENTAL_INCOME_SCOPES = {
    form_4137_8919: ALL_YEARS_SINGLE,
    qcd_exclusion: ALL_YEARS_SINGLE,
    form_8815_exclusion: ALL_YEAR_STATUS,
    form_1099q: ALL_YEARS_SINGLE,
    form_1116_vintages: ALL_YEARS_SINGLE,
    form_8958: ALL_YEARS_MFS,
    schedule_r: ALL_YEAR_STATUS,
    state_tax_refund: ALL_YEAR_STATUS,
    individual_adjustments: ALL_YEAR_STATUS,
}


def mutants_for(model, p: dict) -> list[bool | str]:
    if model is ira_deduction:
        return ["floor", "mfs_phaseout", "cap"] if p["ira"]["mfsLivedApartUsesSingleRules"] else ["floor", "cap"]
    if model is home_sale_exclusion:
        return [True, "cap"]
    if model is qsbs_exclusion:
        return ["amt", "multilot"]
    if model is se_benefits:
        return ["w2", "cap"]
    if model is qcd_exclusion:
        return ["anti", "cap"]
    if model is form_1099q:
        return ["cap_tracking", "esa_gate"] if p["form1099q"]["rothRolloverYearEligible"] else ["year_gate"]
    if model is form_8958:
        return ["odd_cent", "reconciliation", "se_guard"]
    if model is schedule_r:
        return ["ss", "mfs_apart"] if p["scheduleR"]["requiresLivingApart"] else ["ss"]
    if model is individual_adjustments:
        return ["cap", "mfs_sl"] if not p["studentLoan"]["eligible"] else ["cap"]
    return [True]


def fixtures_for(model, p: dict) -> list[list[int]]:
    if model is form_5695_part2:
        return [
            [100_000, 90_000, 80_000, 250_000, 300_000, 700_000, 500_000],
            [50_000, 40_000, 0, 100_000, 100_000, 200_000, 100_000],
        ]
    if model is form_5695_part1:
        return [
            [1_000_000, 200_000, 1, 500_000, 2, 100_000, 300_000],
            [1_000_000, 200_000, 0, 0, 0, 150_000, 100_000],
        ]
    if model is ira_deduction:
        ip = p["ira"]
        lim = ip["contributionLimitCents"]
        c_end = ip["coveredEndCents"]
        c_near_end = c_end - 10_000
        s_mid = (ip["singleCoveredStartCents"] + ip["singleCoveredEndCents"]) // 2
        rows = [
            [c_near_end, lim + 200_000, lim + 300_000, lim + 100_000, lim, 1, 0, 0, 0],
            [s_mid, 0, 2_000_000, lim, lim, 1, 1, 1, 0],
        ]
        if ip["mfsLivedApartUsesSingleRules"]:
            rows.append([s_mid, lim + 200_000, 0, lim, 0, 1, 1, 0, 1])
            rows.append([s_mid, lim + 200_000, 0, lim, 0, 0, 1, 0, 1])
            rows.append([c_near_end, lim + 200_000, 0, lim, 0, 0, 1, 0, 0])
        elif ip["nonCoveredEndCents"] is not None:
            rows.append([ip["nonCoveredEndCents"] - 10_000, 1_000_000, 1_000_000, lim, lim, 0, 1, 0, 0])
        return rows
    if model is qsbs_exclusion:
        pre_cap = p["qsbs"]["preObbbaDollarCapCents"]
        post_cap = p["qsbs"]["postObbbaDollarCapCents"]
        return [
            [500_000_000, 10_000_000, 2008_01_01, 2025_06_01, 400_000_000, 10_000_000, 2009_03_01, 2025_06_01, 0],
            [pre_cap, 5_000_000, 2018_01_01, 2025_06_01, pre_cap, 5_000_000, 2018_01_01, 2025_06_01, 100_000_000],
            [post_cap, 5_000_000, 2025_07_05, 2028_07_05, 300_000_000, 5_000_000, 2025_07_05, 2029_07_05, 0],
            [400_000_000, 20_000_000, 2025_07_04, 2030_07_04, 400_000_000, 20_000_000, 2025_07_05, 2030_07_05, 0],
        ]
    if model is home_sale_exclusion:
        return [
            [60_000_000, 5_000_000, 30_000_000, 10_000_000, 200, 730, 0],
            [60_000_000, 2_000_000, 40_000_000, 0, 0, 365, 1],
            [90_000_000, 3_000_000, 25_000_000, 5_000_000, 100, 730, 2],
            [20_000_000, 1_000_000, 30_000_000, 0, 0, 730, 0],
        ]
    if model is form_8396:
        return [
            [1_200_000, 25, 50, 80_000, 40_000, 30_000, 120_000],
            [1_000_000, 15, 100, 50_000, 20_000, 10_000, 200_000],
        ]
    if model is se_benefits:
        lim_415c = p["seRetirement"]["section415cLimitCents"]
        return [
            [45_000_000, 1_500_000, 0, lim_415c + 500_000, 0, 600_000, 12, 0],
            [15_000_000, 1_000_000, 2_000_000, 2_500_000, 1_500_000, 800_000, 6, 1],
            [20_000_000, 1_200_000, 3_000_000, 3_000_000, 1_000_000, 500_000, 12, 2],
            [25_000_000, 1_500_000, 3_500_000, 4_000_000, 500_000, 1_200_000, 0, 3],
        ]
    if model is form_4137_8919:
        base = p["oasdiWageBaseCents"]
        return [
            [base - 1_500_000, 500_000, 1_000_000, 100_000, 50_000, 20_000, 1_000_000],
            [base, 0, 500_000, 0, 0, 0, 500_000],
        ]
    if model is qcd_exclusion:
        cap = p["qcdAnnualCapCents"]
        return [
            [5_000_000, 4_000_000, 1_000_000, 200_000, 300_000, 1],
            [cap + 1_200_000, cap + 3_000_000, 0, 0, 0, 1],
            [2_000_000, 5_000_000, 0, 0, 0, 0],
        ]
    if model is form_8815_exclusion:
        f88 = p["form8815"]
        mid = (f88["startCents"] + f88["endCents"]) // 2 if f88["eligible"] else 5_000_000
        above = f88["endCents"] + 500_000 if f88["eligible"] else 12_000_000
        below = max(0, f88["startCents"] - 500_000) if f88["eligible"] else 1_000_000
        return [
            [400_000, 800_000, 100_000, mid, 500_000, 1],
            [300_000, 1_200_000, 0, below, 200_000, 1],
            [300_000, 1_000_000, 0, above, 500_000, 1],
            [300_000, 1_000_000, 0, below, 500_000, 0],
        ]
    if model is form_1099q:
        return [
            [600_000, 500_000, 500_000, 3_000_000, 50_000, 400_000, 200_000, 400_000, 0, 1],
            [500_000, 1_500_000, 400_000, 0, 0, 500_000, 500_000, 400_000, 0, 0],
            [600_000, 300_000, 400_000, 0, 0, 400_000, 200_000, 300_000, 2, 1],
        ]
    if model is form_1116_vintages:
        return [
            [100_000, 200_000, 150_000, 300_000, 550_000],
            [50_000, 100_000, 200_000, 400_000, 250_000],
        ]
    if model is form_8958:
        return [
            [100_000, 50_000, 100_001, 20_000, 10_000, 10_000, 30_000, 0, 0, 15_000, 0, 0, 40_000, 25_000, 15_000, 1, 150_001, 25_000, 30_000, 15_000, 25_000, 1],
            [100_000, 50_000, 100_001, 0, 0, 0, 0, 0, 0, 0, 0, 0, 40_000, 20_000, 15_000, 1, 100_000, 5_000, 0, 0, 25_000, 1],
            [100_000, 50_000, 100_000, 0, 0, 0, 0, 0, 5_000, 0, 0, 0, 0, 0, 0, 0, 150_000, 0, 0, 0, 0, 1],
            [100_000, 50_000, 100_000, 0, 0, 0, 0, 0, 0, 0, 0, 2_500, 0, 0, 0, 0, 150_000, 0, 0, 0, 0, 1],
        ]
    if model is schedule_r:
        agi_lim = p["scheduleR"]["agiLimitCents"]
        return [
            [agi_lim + 200_000, 150_000, 50_000, 100_000, 1, 1],
            [agi_lim - 100_000, 100_000, 0, 50_000, 0, 0],
        ]
    if model is state_tax_refund:
        cap = p["saltDefaultCapCents"] or 1_000_000
        return [
            [300_000, cap + 200_000, cap, 250_000, 1, 0],
            [300_000, cap + 200_000, cap, 250_000, 1, 1],
            [300_000, cap + 200_000, cap, 250_000, 0, 0],
        ]
    if model is individual_adjustments:
        cap = p["educatorExpenseCapCents"]
        sl = p["studentLoan"]
        mid = (sl["startCents"] + sl["endCents"]) // 2 if sl["eligible"] else 5_000_000
        above = sl["endCents"] + 500_000 if sl["eligible"] else 10_500_000
        return [
            [cap + 15_000, 25_000, 300_000, mid, 1, 1, 0],
            [20_000, cap + 10_000, 200_000, above, 1, 0, 1],
        ]
    raise ValueError(f"Unknown worksheet model: {model}")
