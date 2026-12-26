"""Synthetic IRA contribution rows at the published limits, phase-out edges and spousal pay boundaries."""

from __future__ import annotations

from break_tables_sync import TABLES

WAGES = {"primaryWagesCents": 10_000_000}


def ira(traditional=0, roth=0, **fields):
    return {"traditionalContributionCents": traditional, "rothContributionCents": roth, **fields}


def row(deduction=None, *, year=2025, status="single", mode="cents", magi=5_000_000, comp=WAGES, surviving=False, **source):
    given = {} if deduction is None else {"iraDeduction": deduction}
    return {"year": year, "status": status, "mode": mode, "magi": magi, "comp": comp, "survivingSpouse": surviving, "input": {**given, **source}}


def plan_w2(owner, retirement_plan=True):
    return {"owner": owner, "box13": {"retirementPlan": retirement_plan}}


def couple(primary=None, spouse=None, *, pay=(1_000_000, 100_000), extra=None, **fields):
    comp = {"primaryWagesCents": pay[0], "spouseWagesCents": pay[1], **(extra or {})}
    people = {name: value for name, value in (("primary", primary), ("spouse", spouse)) if value is not None}
    ira_fields = {key: fields.pop(key) for key in ("spouseCoveredByWorkplacePlan",) if key in fields}
    return row({**people, **ira_fields}, status="mfj", comp=comp, **fields)


def phaseout_rows():
    rows = []
    for year in (2022, 2025, 2026):
        figures = [value * 100 for value in TABLES[year][6]]
        full = figures[0]
        for status, covered, roth in (
            ("single", figures[2:4], figures[8:10]),
            ("hoh", figures[2:4], figures[8:10]),
            ("mfj", figures[4:6], figures[10:12]),
            ("mfs", [0, 1_000_000], [0, 1_000_000]),
        ):
            for (low, high), entry in ((covered, ira(full, 0, coveredByWorkplacePlan=True)), (roth, ira(0, full))):
                middle = (low + high) // 2
                for magi in (low, low + 1, middle, middle + 1, high - 1, high):
                    rows.append(row({"primary": entry}, year=year, status=status, magi=magi))
    return rows


def noncovered_rows():
    entry = ira(700_000, 0, coveredByWorkplacePlan=False)
    return [
        *(row({"primary": entry, "spouseCoveredByWorkplacePlan": True}, status=status, magi=magi, surviving=surviving)
          for status, surviving, magi in (
              ("mfj", False, 24_000_000), ("mfj", False, 23_600_000), ("mfj", False, 24_600_000), ("mfj", True, 25_000_000),
              ("single", False, 24_000_000), ("mfs", False, 500_000),
          )),
        row({"primary": entry, "spouseCoveredByWorkplacePlan": True}, status="mfs", magi=8_000_000, mfsLivedApartAllYear=True),
        row({"primary": ira(500_000, coveredByWorkplacePlan=True), "spouse": ira(100_000)}, status="mfs", magi=8_000_000, mfsLivedApartAllYear=True),
        row({"primary": entry}, status="mfs", magi=500_000, mfsLivedApartAllYear=False),
        row({"primary": entry}, status="single", magi=500_000, mfsLivedApartAllYear=True),
    ]


def limit_rows():
    return [
        *(row({"primary": ira(cents, 0, **entry)}, **age)
          for cents in (700_000, 700_001, 800_000, 800_001)
          for entry, age in (({}, {}), ({}, {"primaryAge": 49}), ({}, {"primaryAge": 50}), ({"age": 50}, {"primaryAge": 40}),
                             ({"age50OrOlder": False, "age": 60}, {}), ({"age50OrOlder": True}, {"primaryAge": 30}))),
        row({"primary": ira(700_000, 100_000)}, primaryAge=52, year=2026),
        row({"primary": ira(400_000, 400_000)}),
        row({"primary": ira(400_050, 400_050)}, mode="wholeDollar"),
        row({"primary": ira(1, 0, coveredByWorkplacePlan=True)}, magi=9_000_000),
        row({"primary": ira(800_009, 200_008)}),
        row({"primary": ira(300_000, 100_000)}, comp={"primaryWagesCents": 0}),
        row({"primary": ira(0, 1)}, comp={"primaryWagesCents": 1}),
        row({"primary": ira(0, 2)}, comp={"primaryWagesCents": 1}),
        row({"primary": ira(0, 30_000)}, comp={"primaryWagesCents": 30_000}, magi=16_499_999),
        row({"primary": ira(0, 10_000)}, comp={"primaryWagesCents": 10_000}, magi=16_499_999),
    ]


def compensation_rows():
    business = {"primaryWagesCents": 100_000, "primarySeProfitCents": 500_000, "primaryDeductibleHalfSeTaxCents": 35_325}
    entry = {"primary": ira(700_000)}
    return [
        row(entry, comp=business),
        row(entry, comp={**business, "primarySeRetirementDeductionCents": 90_000}),
        row({"primary": ira(700_000, seRetirementDeductionCents=60_000)}, comp={**business, "primarySeRetirementDeductionCents": 90_000}),
        row({"primary": ira(700_000, seRetirementDeductionCents=90_050)}, comp={**business, "primarySeRetirementDeductionCents": 60_000}, mode="wholeDollar"),
        row(entry, comp={**business, "primarySeProfitCents": -500_000}),
        row(entry, comp={**business, "primaryExcludedForeignEarnedIncomeCents": 200_050}, mode="wholeDollar"),
        row(entry, comp={**business, "primaryExcludedForeignEarnedIncomeCents": 900_000}),
        row({"primary": ira(700_000, taxableCompensationOverrideCents=250_050)}, mode="wholeDollar"),
        row({"primary": ira(700_000, taxableCompensationOverrideCents=0)}),
        row(entry, comp={}),
        row(entry, comp={**business, "spouseWagesCents": 900_000, "spouseSeProfitCents": 900_000}),
        couple(ira(700_000), ira(700_000), pay=(100_000, 50_000), extra={
            "spouseSeProfitCents": 300_000, "spouseDeductibleHalfSeTaxCents": 20_000,
            "spouseSeRetirementDeductionCents": 30_000, "spouseExcludedForeignEarnedIncomeCents": 10_000,
        }),
        couple(ira(0), ira(0), pay=(0, 0), extra={"primarySeProfitCents": 100_000, "spouseSeProfitCents": 100_000}),
    ]


def spousal_rows():
    return [
        couple(ira(400_000, 500_000), ira(600_000, 200_000)),
        couple(ira(100_000, 50_000), ira(600_000)),
        couple(ira(600_000), ira(100_000, 50_000), pay=(100_000, 1_000_000)),
        couple(ira(600_000), ira(400_000, 500_000), pay=(100_000, 1_000_000)),
        couple(ira(800_000), ira(900_000), pay=(100_000, 1_000_000), spouseAge=50),
        couple(ira(900_000), ira(800_000), primaryAge=50),
        couple(ira(100_000), ira(800_000), pay=(100_000, 1_000_000), primaryAge=50),
        couple(ira(700_000), ira(800_000), pay=(500_000, 500_000), spouseAge=50),
        couple(ira(700_000), ira(700_000), pay=(500_000, 500_001)),
        couple(ira(700_000), ira(700_000), pay=(500_001, 500_000)),
        couple(ira(700_000), ira(700_000), pay=(0, 300_000)),
        couple(ira(700_000), ira(700_000), pay=(300_000, 0)),
        couple(None, ira(100_000), pay=(500_000, 100_000)),
        couple(ira(100_000), None, pay=(100_000, 500_000)),
        couple(ira(800_009, 200_008), ira(900_009, 300_008), pay=(9_000_000, 9_000_000)),
        couple(ira(800_900, 200_800), ira(900_900, 300_800), pay=(9_000_000, 9_000_000), mode="wholeDollar"),
        couple(ira(700_000, coveredByWorkplacePlan=True), ira(600_000), pay=(9_000_000, 9_000_000), magi=24_000_000),
        couple(ira(700_000), ira(600_000, coveredByWorkplacePlan=True), pay=(9_000_000, 9_000_000), magi=13_600_000),
        couple(ira(700_000), ira(600_000, coveredByWorkplacePlan=True), pay=(9_000_000, 9_000_000), magi=24_000_000),
        *(row({"primary": ira(100_000), "spouse": ira(*given)}, status=status, surviving=surviving, magi=1)
          for given in ((0, 0), (1, 0), (0, 1), (5, 5))
          for status, surviving in (("mfs", False), ("mfj", True), ("single", False))),
        row({"primary": ira(100_000), "spouse": ira(100_000)}, status="mfj", comp={**WAGES, "spouseWagesCents": 700_000}, surviving=True),
    ]


def coverage_rows():
    unmarked, denied = ira(100_000), ira(100_000, coveredByWorkplacePlan=False)
    both = [plan_w2("primary"), plan_w2("spouse")]
    rows = [
        row({} if entry is None else {"primary": entry}, w2s=w2s, magi=8_500_000)
        for entry in (unmarked, denied, ira(100_000, coveredByWorkplacePlan=True), None)
        for w2s in (both, [plan_w2("spouse")], [plan_w2("primary", False)], [{"owner": "primary"}])
    ]
    rows.extend(
        couple(denied, spouse, w2s=w2s, magi=13_600_000, **general)
        for spouse in (None, unmarked, denied, ira(100_000, coveredByWorkplacePlan=True))
        for general in ({}, {"spouseCoveredByWorkplacePlan": False}, {"spouseCoveredByWorkplacePlan": True})
        for w2s in ([], both, [plan_w2("spouse")])
    )
    rows.extend(row({"primary": denied}, comp={**WAGES, "primarySeRetirementDeductionCents": cents}, magi=8_500_000) for cents in (0, 1))
    rows.extend(row({"primary": {**denied, "seRetirementDeductionCents": cents}}, magi=8_500_000) for cents in (0, 1))
    rows.extend(couple(denied, denied, extra={"spouseSeRetirementDeductionCents": cents}, magi=13_600_000) for cents in (0, 1))
    rows.extend(couple(denied, {**denied, "seRetirementDeductionCents": cents}, magi=13_600_000) for cents in (0, 1))
    rows.append(row({"primary": denied, "spouse": ira(coveredByWorkplacePlan=True)}, status="mfj", surviving=True, w2s=both, magi=24_000_000))
    return rows


def magi_rows():
    adoption = "excludedEmployerAdoptionBenefitsCents"
    entry = ira(700_000, 0, coveredByWorkplacePlan=True)
    bond = {"interestRedeemedCents": 100_050, "totalProceedsCents": 80_050}
    base = {"primary": entry, "excludedSavingsBondInterestCents": 120_050, adoption: 20_000}
    return [
        row(base, magi=8_000_000, mode=mode, **source)
        for mode in ("cents", "wholeDollar")
        for source in (
            {},
            {"form8815": bond},
            {"form8815": {**bond, "totalProceedsCents": 300_000}},
            {"form8815": {**bond, adoption: 30_000}},
            {"form8815": {**bond, adoption: 30_000}, "form8582MagiAdjustments": {adoption: 50_000}},
            {"form8582MagiAdjustments": {adoption: 10_000}},
        )
    ] + [
        row({"primary": entry, "foreignEarnedIncomeExclusionCents": 300_000, "foreignHousingExclusionOrDeductionCents": 100_000}, magi=7_900_000),
        row({"primary": ira(0, 700_000)}, magi=15_500_000, comp={**WAGES, "taxableRothConversionCents": 200_050}, mode="wholeDollar"),
        row({"primary": ira(300_000, 700_000, coveredByWorkplacePlan=True)}, magi=8_400_000, comp={**WAGES, "taxableRothConversionCents": 9_000_000}),
    ]


def carryover_rows():
    accounts = ("primaryTraditionalIraExcess", "primaryRothIraExcess", "spouseTraditionalIraExcess", "spouseRothIraExcess")
    rows = [row(status=status, form5329={name: {"priorYearExcessCents": cents}}) for name in accounts for cents in (0, 1) for status in ("single", "mfj")]
    everyone = {name: {"priorYearExcessCents": 10_000} for name in accounts}
    return [row(), row(form5329={}), row({}), *rows, row(status="mfj", form5329=everyone), row({"primary": ira(100)}, status="mfj", form5329=everyone)]


def ira_contributions_sync_cases():
    return [
        *phaseout_rows(),
        *noncovered_rows(),
        *limit_rows(),
        *compensation_rows(),
        *spousal_rows(),
        *coverage_rows(),
        *magi_rows(),
        *carryover_rows(),
    ]
