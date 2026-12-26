"""Synthetic benefit, student loan, add-back, educator, saver and adoption facts at each statutory edge."""

from __future__ import annotations

from break_tables_sync import TABLES
from common import ROUNDING_MODES
from form_8839 import ADOPTION_PARAMS
from form_8880 import SAVERS_LIMITS

STATUSES = (("single", False), ("hoh", False), ("mfj", False), ("mfj", True), ("mfs", False))
BASES = {"single": (2_500_000, 3_400_000), "hoh": (2_500_000, 3_400_000), "mfj": (3_200_000, 4_400_000), "mfs": (0, 0)}


def row(kind, *, year=2025, status="single", mode="cents", surviving=False, **facts):
    return {"kind": kind, "year": year, "status": status, "mode": mode, "survivingSpouse": surviving, **facts}


def benefit(cents, recipient="primary", withheld=0):
    return {"id": f"s-{recipient}", "recipient": recipient, "box5NetBenefitsCents": cents, "box6FederalTaxWithheldCents": withheld}


def benefit_rows():
    received, rows = 2_000_000, []
    for status, surviving in STATUSES:
        for apart in (None, False, True):
            edges = BASES["single"] if surviving or (status == "mfs" and apart) else BASES[status]
            around = [edge - received // 2 + step for edge in edges for step in (-1, 0, 1, 2, 4, 5)]
            answered = {} if apart is None else {"livedApart": apart}
            rows += [
                row("benefits", status=status, surviving=surviving, forms=[benefit(received)], income=income, exemptInterest=0, **answered)
                for income in (*around, 500_000, 900_000_000)
            ]
            rows.append(row("benefits", status=status, surviving=surviving, forms=[benefit(8)], income=0, exemptInterest=0, **answered))
    both = [benefit(1_200_050, withheld=100_050), benefit(900_049, "spouse", 50_049)]
    rows += [
        row("benefits", status=status, surviving=surviving, mode=mode, forms=both, income=income, exemptInterest=100_050)
        for mode in ROUNDING_MODES for status, surviving in STATUSES for income in (1_000_050, 3_000_050, 6_000_050)
    ]
    return rows + [
        row("benefits", status=status, forms=forms, income=5_000_000, exemptInterest=0)
        for status in ("single", "mfs") for forms in ([], [benefit(0, withheld=5)], [benefit(-1)], [benefit(-90_000, withheld=100)], [benefit(1)])
    ]


def interest_rows():
    rows = [row("interest", magi=0), row("interest", input={"interestPaidCents": 100_000, "disqualified": True}, magi=0), row("interest", input={"interestPaidCents": 0}, magi=0)]
    for year in range(2022, 2027):
        for status, surviving in STATUSES:
            joint = status == "mfj" and not surviving
            start, end = (amount * 100 for amount in TABLES[year][1][4 if joint else 0 :][:2])
            for magi in (start - 1, start, start + 1, start + 3_010, (start + end) // 2, end - 1, end, end + 1):
                rows.append(row("interest", year=year, status=status, surviving=surviving, input={"interestPaidCents": 250_000}, magi=magi))
            rows += [
                row("interest", year=year, status=status, surviving=surviving, mode=mode, input={"interestPaidCents": paid}, magi=start + 333_333)
                for mode in ROUNDING_MODES for paid in (100_050, 249_999, 250_001)
            ]
    return rows


def add_back_rows():
    bonds, adoption, territory = "excludedSavingsBondInterestCents", "excludedEmployerAdoptionBenefitsCents", "possessionIncomeExclusionCents"
    entered = {"iraDeduction": {bonds: 50_050, adoption: 20_050}, "form8582MagiAdjustments": {bonds: 40_050, adoption: 30_050, territory: 9_050}}
    swapped = {"iraDeduction": entered["form8582MagiAdjustments"], "form8582MagiAdjustments": entered["iraDeduction"]}
    lines = ("totalProceedsCents", "interestRedeemedCents", "qualifiedHigherEducationExpensesCents")
    forms = [{}, *[{line: cents} for line in lines for cents in (0, 1, 50, 100)], {line: 100_000 for line in lines}, {adoption: 60_050}, {adoption: 60_050, lines[0]: 100}]
    rows = [
        row("addBacks", mode=mode, input={**manual, **({"form8815": form} if form else {})}, applied=15_000)
        for mode in ROUNDING_MODES for manual in ({}, entered, swapped) for form in forms
    ]
    single = [{source: {field: 1}} for source in ("iraDeduction", "form8582MagiAdjustments") for field in (bonds, adoption)]
    return rows + [row("addBacks", input=given, applied=0) for given in (*single, {"scheduleA": {territory: 700}})]


def educator_rows():
    def given(primary, spouse, *eligible):
        return {"primaryEligibleEducator": eligible[0], "spouseEligibleEducator": eligible[1], "primaryExpensesCents": primary, "spouseExpensesCents": spouse}

    rows = [
        row("educator", status=status, surviving=surviving, mode=mode, input=given(12_050, 40_000, *eligible))
        for mode in ROUNDING_MODES for status, surviving in STATUSES for eligible in ((True, True), (True, False), (False, True), (False, False))
    ]
    return [row("educator"), *rows, *[row("educator", year=year, status="mfj", input=given(cents, 5_000, True, True)) for year in (2022, 2025, 2026) for cents in (29_999, 30_001, 35_001)]]


def saver_rows():
    def person(contributed=100_000, withdrawn=0, **rest):
        return {"contributionsCents": contributed, "distributionsCents": withdrawn, "ineligible": False, **rest}

    def able(paid, beneficiary=True, contributed=0, withdrawn=0, **rest):
        return person(contributed, withdrawn, ableContributionsCents=paid, ableDesignatedBeneficiary=beneficiary, **rest)

    def saver(primary=None, spouse=None, *, agi=0, tax_limit=900_000_000, **rest):
        people = {key: value for key, value in (("primary", primary), ("spouse", spouse)) if value is not None}
        return row("saver", input=people, agi=agi, taxLimit=tax_limit, **rest)

    working = {"ableToWorkEarnedIncomeCents": 500_050}
    people = [able(cents, owner) for owner in (True, False) for cents in (0, 1, 1_900_000, 1_900_001, 2_000_050)]
    people += [
        able(50_000, contributed=100_000), able(1, contributed=100), able(150_050, contributed=100_050, withdrawn=70_050), able(50_000, contributed=10_000, withdrawn=60_001),
        able(50_000, withdrawn=50_000), able(300_000, withdrawn=1), able(5_000_000, **working), able(5_000_000, **working, ableEmployerPlanParticipant=True),
        able(1, **working, ableEmployerPlanParticipant=False), able(5_000_000, ableToWorkEarnedIncomeCents=9_000_000), {**able(9_000_000), "ineligible": True},
        *[able(5_000_000, ableToWorkEarnedIncomeCents=9_000_000, ableJurisdiction=place) for place in ("alaska", "hawaii")],
        person(), person(200_001), person(100_050, 50_049), person(50_000, 60_000), {**person(), "ineligible": True},
    ]
    rows = [row("saver"), saver()]
    rows += [saver(given, mode=mode) for mode in ROUNDING_MODES for given in people]
    rows += [saver(person(), given, status=status, surviving=surviving) for status, surviving in STATUSES[2:] for given in people]
    rows += [
        saver(person(123_456), status=status, surviving=surviving, agi=edge + step, tax_limit=limit)
        for status, surviving in STATUSES for edge in SAVERS_LIMITS[2025, "single" if surviving else status] for step in (0, 1) for limit in (-100, 0, 20_000, 90_000)
    ]
    return [*rows, saver(people[4], people[9], status="mfj"), saver(able(1_800_001), year=2024), saver(able(9_000_000, ableToWorkEarnedIncomeCents=9_000_000), year=2024)]


def adoption_rows():
    child = {"id": "c1", "specialNeedsFinalized": False, "qualifiedExpensesCents": 1_000_050, "priorYearExpensesCents": 0}
    others = [
        {**child, "id": "c2", "specialNeedsFinalized": True, "priorYearExpensesCents": 300_050}, {**child, "id": "c3", "maxCreditShareCents": 800_050},
        {**child, "id": "c4", "priorYearExpensesCents": 9_000_000}, {**child, "id": "c5", "qualifiedExpensesCents": 9_000_000},
    ]

    def adoption(children, *, carried=(), apart=False, magi=0, tax_limit=900_000_000, **rest):
        return row("adoption", children=children, carryforwards=list(carried), mfsLivedApartException=apart, magi=magi, taxLimit=tax_limit, **rest)

    rows = [
        adoption([child, *others], year=year, mode=mode, magi=magi)
        for mode in ROUNDING_MODES for year in (2024, 2025, 2026)
        for start, end in [ADOPTION_PARAMS[year][1:3]] for magi in (start, start + 1, start + 1_000_050, (start + end) // 2, end - 1, end)
    ]
    ledger = [
        {"originYear": year, "amountCents": cents, "fromPriorJointReturn": joint}
        for year, cents, joint in ((2024, 40_050, True), (2019, 30_050, True), (2025, 20_050, False), (2020, 10_050, False), (2021, 60_050, True), (2023, 70_050, False), (2022, 0, True), (2026, 90_050, True))
    ]
    pennies = [{"originYear": year, "amountCents": 1, "fromPriorJointReturn": True} for year in (2019, 2020, 2021, 2024, 2025)]
    small = [{**child, "qualifiedExpensesCents": cents} for cents in (0, 1, 50, 500_000, 500_001)]
    finalized = {**small[0], "specialNeedsFinalized": True}
    rows += [
        adoption(children, carried=carried, status=status, apart=apart, mode=mode, tax_limit=limit)
        for status, apart in (("single", False), ("mfj", False), ("mfs", False), ("mfs", True)) for mode in ROUNDING_MODES
        for children in ([], [child]) for carried in (ledger, pennies) for limit in (-50, 0, 45_000, 95_000, 900_000)
    ]
    return rows + [
        adoption([given], status=status, apart=apart, mode=mode, tax_limit=0)
        for status, apart in (("single", False), ("mfs", False), ("mfs", True)) for mode in ROUNDING_MODES for given in (*small, finalized)
    ]


def individual_limits_sync_cases():
    return [*benefit_rows(), *interest_rows(), *add_back_rows(), *educator_rows(), *saver_rows(), *adoption_rows()]
