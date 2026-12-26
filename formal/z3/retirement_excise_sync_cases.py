"""Synthetic Form 5329 rows at the IRC 72(t), 4973 and 4974 boundaries for one owner, couples and separate returns."""

from __future__ import annotations

from common import ROUNDING_MODES

EXCESS_NOTICE = {"code": "IRA_EXCESS_CONTRIBUTION", "message": "Reported excess"}
OTHER_NOTICE = {"code": "IRA_NONDEDUCTIBLE_FORM_8606_REQUIRED", "message": "Reported basis"}
OFFICER = {"retiredPublicSafetyOfficer": True}
DISASTER = {"qualifiedDisasterRecoveryDistribution": True}
SPOUSE = {"owner": "spouse"}


def account(cap, traditional=0, roth=0, *, roth_limit=None, traditional_excess=0, roth_excess=0):
    return {
        "contributionCapCents": cap, "traditionalContributionCents": traditional, "rothContributionCents": roth,
        "rothContributionLimitCents": cap if roth_limit is None else roth_limit,
        "traditionalExcessContributionCents": traditional_excess, "rothExcessContributionCents": roth_excess,
        "compensationCapCents": cap, "statutoryLimitCents": cap, "rothPhaseoutLimitCents": cap,
    }


def ira(primary, spouse=None):
    people = {"primary": primary, **({"spouse": spouse} if spouse else {})}
    kinds = ("traditionalExcessContributionCents", "rothExcessContributionCents")
    return {**people, "excessContributionCents": sum(person[kind] for person in people.values() for kind in kinds)}


def plan(form_id, gross, code="1", **fields):
    return {
        "id": form_id, "owner": "primary", "payer": "Synthetic", "box1GrossDistributionCents": gross, "box2bTaxableAmountNotDetermined": False,
        "box4FedWithheldCents": 0, "box7DistributionCode": code, "iraSepSimple": False, "isRothConversion": False, "earlyDistributionException": False, **fields,
    }


def held(form_id, gross, code="1", **fields):
    return plan(form_id, gross, code, iraSepSimple=True, **fields)


def exempt(form_id, gross, code, maker=held, **fields):
    return maker(form_id, gross, earlyDistributionExceptionCode=code, **fields)


def missed_rmd(required, actual=0, waived=0, timely=False):
    return {
        "requiredMinimumDistributionCents": required, "actualDistributionCents": actual,
        "reasonableCauseWaiverCents": waived, "timelyCorrectedWithinTwoYears": timely,
    }


def row(forms=(), *, kind="retirement", year=2025, mode="cents", joint=False, ages=(40, 40), qcd=(0, 0), **fields):
    options = {"primaryAge": ages[0], "spouseAge": ages[1]}
    options |= {f"{owner}QcdExcludedCents": cents for owner, cents in zip(("primary", "spouse"), qcd, strict=True) if cents}
    return {"kind": kind, "year": year, "mode": mode, "joint": joint, "forms": list(forms), "options": options, **fields}


def settle(forms=(), excess=None, **fields):
    return row(forms, kind="settlement", **({"excess": excess} if excess is not None else {}), **fields)


def excess_rows():
    accounts = (
        None, account(700_000, 200_000, 100_000, traditional_excess=150_050, roth_excess=250_050), account(100, 200, 200),
        account(500, 100, 100, roth_limit=450), account(300, 200, 100, roth_limit=100, traditional_excess=1, roth_excess=1),
    )
    shared = (
        {"priorYearExcessCents": 0}, {"priorYearExcessCents": 1}, {"priorYearExcessCents": 100}, {"priorYearExcessCents": 0, "currentYearExcessOverrideCents": 1},
        {"priorYearExcessCents": 0, "currentYearExcessOverrideCents": 300_050, "timelyWithdrawnExcessCents": 100_049},
        {"priorYearExcessCents": 100_000, "currentYearExcessOverrideCents": 0, "timelyWithdrawnExcessCents": 100_000},
        {"priorYearExcessCents": 50_050, "timelyWithdrawnExcessCents": 900_000},
    )
    rows = []
    for mode in ROUNDING_MODES:
        for kind, value, taken in (
            ("traditional", "yearEndTraditionalIraValueCents", {"taxableDistributionsCents": 100_050, "priorYearExcessDistributionsCents": 50_049}),
            ("roth", "yearEndRothIraValueCents", {"rothDistributionsCents": 100_050}),
        ):
            given = (
                None, *shared, *({**entry, **taken} for entry in shared),
                {"priorYearExcessCents": 1_000_050, "timelyWithdrawnExcessCents": 50_050, **taken, value: 400_050},
                {"priorYearExcessCents": 1_000_050, **taken, value: 90_000_000}, {"priorYearExcessCents": 1, value: 0}, {"priorYearExcessCents": 0, value: 100},
            )
            rows += [
                {"kind": kind, "mode": mode, **({"account": held_in} if held_in else {}), **({"excess": entry} if entry is not None else {})}
                for held_in in accounts for entry in given
            ]
    return rows


def conversion_rows():
    forms = [
        held("own", 300_050, "2", isRothConversion=True), held("own-part", 200_050, "2", isRothConversion=True, box2aTaxableAmountCents=70_010),
        held("own-cash", 90_000, "7"), held("their", 170_050, "2", isRothConversion=True, **SPOUSE), held("their-cash", 40_000, "7", **SPOUSE),
    ]
    entries = [{}, {"form8606": {"taxableConversionCents": 120_000}}, {"spouseForm8606": {"taxableConversionCents": 80_000}}]
    entries.append({**entries[1], **entries[2]})
    return [
        {"kind": "conversion", "mode": mode, "joint": joint, "forms": chosen, **entry}
        for mode in ROUNDING_MODES for joint in (True, False) for chosen in (forms, forms[2:], []) for entry in entries
    ]


def penalty_rows():
    couple = [held("own", 400_050), plan("own-simple", 200_050, "S", iraSepSimple=True), held("their", 300_050, **SPOUSE), held("their-simple", 100_050, "S", **SPOUSE)]
    rows = [row(), row(joint=True), row([held("ten", 10)]), row([held("four", 4)])]
    for mode in ROUNDING_MODES:
        rows += [row(couple, joint=joint, mode=mode) for joint in (True, False)]
        rows += [row(couple[2:], joint=joint, mode=mode) for joint in (True, False)]
        rows += [row([exempt("sepp", 500_000, "02"), exempt("their-sepp", 90_000, "02", **SPOUSE)], joint=True, mode=mode)]
    rows += [row(couple[2:3], joint=True, ages=(40, 65)), row([held("late", 100_000, "7")])]
    for joint in (True, False):
        for theirs in (missed_rmd(0), missed_rmd(1), missed_rmd(500_000, 100_000, 50_000, True)):
            rows.append(row(joint=joint, ages=(75, 75), missed={"spouseRmd": theirs}))
        rows.append(row(couple, joint=joint, missed={"primaryRmd": missed_rmd(800_000, 200_000), "spouseRmd": missed_rmd(0)}))
    return rows


def income_rows():
    """Distributions partly or fully outside income: disaster spreads, officer premiums and charitable gifts."""
    rows = []
    for mode in ROUNDING_MODES:
        disaster = [held("flood", 900_050, disasterId="a", **DISASTER), plan("flood-plan", 600_050, disasterId="b", **DISASTER)]
        rows += [
            row([*disaster, held("their-flood", 500_050, **DISASTER, **SPOUSE)], joint=joint, mode=mode, ages=ages) for joint in (True, False) for ages in ((40, 40), (65, 65))
        ]
        for paid in (0, 100_049, 250_050, 300_000, 900_000):
            premiums = {**OFFICER, "publicSafetyHealthInsurancePremiumsCents": paid}
            rows += [
                row([held("ira", 250_050, **premiums, **extra), plan("officer", 250_050, **premiums, **extra), plan("their-officer", 400_050, **premiums, **extra, **SPOUSE)], joint=joint, mode=mode)
                for joint in (True, False) for extra in ({}, DISASTER, {"earlyDistributionExceptionCode": "02"})
            ]
            same = [plan("same", 400_000, **premiums), plan("same", 500_000), plan("same", 200_050, **premiums), plan("same", 350_000, **SPOUSE)]
            rows += [row([{**form, **extra} for form in same], joint=joint, mode=mode) for joint in (True, False) for extra in ({}, {**DISASTER, "disasterId": "s"})]
        for given in ((300_000, 0), (0, 300_000), (1, 1), (800_000, 2_000_000), (3_000_000, 3_000_000)):
            gifts = [
                held("first", 500_000, "7", **DISASTER), held("second", 2_500_000, "7", **DISASTER, disasterId="z"), held("cash", 200_000, "7"),
                plan("work", 100_000, "7", **DISASTER), held("their-first", 700_000, "7", **DISASTER, **SPOUSE), held("their-cash", 100_000, "7", **SPOUSE),
            ]
            rows += [row(gifts, joint=joint, mode=mode, ages=(75, 75), qcd=given) for joint in (True, False)]
        for paid, taxed in ((3_000_050, 2_000_050), (2_200_000, 1_000_000), (2_200_100, 1_000_000), (2_199_950, 1), (5_000_000, 2_800_000), (5_000_000, 2_799_900), (5_000_000, 5_000_000), (400_000, 0)):
            payment = {"box1GrossDistributionCents": paid, "box2aTaxableAmountCents": taxed, "disasterId": "p", **DISASTER}
            again = held("again", 700_000, disasterId="p", **DISASTER)
            rows += [row([{**maker("paid", paid), **payment}, again], mode=mode, ages=(40, 40)) for maker in (plan, held)]
            officer = {**OFFICER, "publicSafetyHealthInsurancePremiumsCents": 250_050}
            rows += [row([{**plan("paid", paid), **payment, **officer}, again], mode=mode, ages=(40, 40))]
            for basis_cents in (0, 1_000_050):
                entry = {"nondeductibleBasisCents": basis_cents, "priorBasisCents": 0, "yearEndTraditionalIraValueCents": 0, "traditionalIraDistributionsCents": 0, "rothConversionCents": 0}
                covered = [held("covered", paid, disasterId="p", **DISASTER), again, held("rolled", paid, disasterId="p", rolloverCents=paid, **DISASTER)]
                rows += [row(covered, form8606=entry, mode=mode, ages=(40, 40)), row(covered[2:] + covered[1:2], form8606=entry, mode=mode, ages=(40, 40))]
        for code, other in (("1", "S"), ("S", "1"), ("1", "7"), ("7", "1")):
            pair = [plan("one", 2_000_000, code, **DISASTER), plan("two", 2_000_000, other, **DISASTER)]
            mixed = [
                plan("costly", 3_000_000, code, box2aTaxableAmountCents=1_000_000, **DISASTER), plan("small", 500_000, other, **DISASTER),
                plan("large", 900_000, code, box2aTaxableAmountCents=899_900, **DISASTER), plan("other", 900_000, other, box2aTaxableAmountCents=800_000, disasterId="o", **DISASTER),
            ]
            rows += [row(forms, mode=mode, ages=ages) for forms in (pair, mixed, mixed[::-1], mixed[:2], mixed[1:3]) for ages in ((40, 40), (60, 60))]
        spent = {"box2aTaxableAmountCents": 800_000, "disasterId": "s", **DISASTER}
        rows += [
            row([plan("spent", 3_000_000, **spent), *more], mode=mode, ages=(40, 40))
            for more in ([], [held("more", 400_000, **DISASTER)], [plan("late", 400_000, disasterId="s", **DISASTER)], [held("prior", 500_000, disasterId="q", priorDisasterExclusionUsedCents=2_200_000, **DISASTER)])
        ]
    small = held("small", 1, **DISASTER, electOutOfThreeYearDisasterSpread=True)
    basis = {"nondeductibleBasisCents": 200_000, "priorBasisCents": 0, "yearEndTraditionalIraValueCents": 1_000_000, "traditionalIraDistributionsCents": 0, "rothConversionCents": 0}
    return [
        *rows, row([small]), row([small], form8606={**basis, "nondeductibleBasisCents": 0}), row([{**small, **SPOUSE}], joint=True), row([{**small, **SPOUSE}]), row([held("two", 2, **DISASTER)]),
        *(row([held("basis", 600_000, code, **extra)], form8606=basis, ages=(40, 40)) for code in ("1", "S") for extra in ({}, DISASTER)),
    ]


def exception_rows():
    """Part I caps must ignore forms that cannot use the exception, whoever holds them."""
    used, children = {"priorHomebuyerExclusionUsedCents": 1_000_000}, {"birthOrAdoptionChildCount": 5}
    homes = [
        exempt("home-converted", 800_000, "09", isRothConversion=True, **used), exempt("home-flood", 300_000, "09", **DISASTER, **used),
        exempt("birth", 100_000, "19", **used), exempt("a-plan", 300_000, "09", plan, **used), {**exempt("home-old", 100_000, "09", **used), "box7DistributionCode": "7"},
        exempt("home", 800_000, "09"),
    ]
    births = [
        {**exempt("birth-old", 100_000, "19", **children), "box7DistributionCode": "7"}, exempt("birth-converted", 100_000, "19", isRothConversion=True, **children),
        exempt("birth-flood", 100_000, "19", **DISASTER, **children), exempt("home-other", 400_000, "09", **children), exempt("birth-plan", 700_000, "19", plan),
        exempt("abuse", 300_000, "22", plan),
    ]
    rows = []
    for forms in (homes, births):
        rows += [row(forms), row([{**form, **SPOUSE} for form in forms], joint=True)]
        rows += [row([form, forms[-1]]) for form in forms[:-1]] + [row([form, forms[-2]]) for form in forms[:-2]]
    officer = {"isPublicSafetyEmployee": True}
    rows += [row([exempt("served", 100_000, "01", plan, publicSafetyYearsOfService=years, **officer)], ages=(age, 40)) for years in (0, 24, 25) for age in (49, 50)]
    rows += [row([exempt("separated", 100_000, "01", plan)], ages=(age, 40)) for age in (54, 55)]
    rows += [
        row([held("unnamed", 1_500_000, **DISASTER), held("named", 1_500_000, disasterId=name, **DISASTER)], ages=(65, 40)) for name in ("default", "other")
    ]
    return rows


def settlement_rows():
    own, theirs = account(700_000, 200_000, 100_000, traditional_excess=150_050), account(600_000, 100_000, 50_000, roth_excess=90_050)
    accounts = ira(own, theirs)
    notices = {"iraWarnings": [OTHER_NOTICE, EXCESS_NOTICE]}
    names = [f"{owner}{kind}IraExcess" for owner in ("primary", "spouse") for kind in ("Traditional", "Roth")]
    early = [held("own", 400_000), held("flood", 300_000, **DISASTER), held("their", 500_000, "S", **SPOUSE), held("their-flood", 200_000, **DISASTER, **SPOUSE)]
    rows = [settle(), settle(joint=True), settle(**notices), settle(joint=True, ira=accounts, **notices)]
    for joint in (True, False):
        for forms in ((), early, early[:1], early[2:]):
            rows += [settle(forms, joint=joint), settle(forms, ira=accounts, joint=joint, **notices)]
            for name in names:
                rows += [settle(forms, {name: {"priorYearExcessCents": 100_050}}, joint=joint, mode=mode) for mode in ROUNDING_MODES]
        for name in names:
            rows += [settle((), {name: given}, joint=joint) for given in (
                {"priorYearExcessCents": 0}, {"priorYearExcessCents": 1}, {"priorYearExcessCents": 0, "currentYearExcessOverrideCents": 0},
                {"priorYearExcessCents": 0, "currentYearExcessOverrideCents": 1},
            )]
        everything = {name: {"priorYearExcessCents": 10_000 * (index + 9)} for index, name in enumerate(names)}
        missed = {"primaryRmd": missed_rmd(800_000, 200_000), "spouseRmd": missed_rmd(700_000)}
        rows += [settle(early, everything, joint=joint, mode=mode, ira=accounts, missed=missed, **notices) for mode in ROUNDING_MODES]
        rows += [settle((), {}, joint=joint, missed={key: missed[key]}) for key in missed]
        rows += [settle([{**early[1], **owner, "electOutOfThreeYearDisasterSpread": True}], {}, joint=joint, ages=(65, 65)) for owner in ({}, SPOUSE)]
    withdrawn = {"primaryTraditionalIraExcess": {"priorYearExcessCents": 0, "timelyWithdrawnExcessCents": 150_050}}
    return [*rows, settle((), withdrawn, ira=ira(own), **notices), settle((), withdrawn, joint=True, ira=accounts, **notices)]


def retirement_excise_sync_cases():
    return [*excess_rows(), *conversion_rows(), *penalty_rows(), *income_rows(), *exception_rows(), *settlement_rows()]
