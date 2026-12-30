"""Schedule A availability, fallback worksheets and debt limits in both line modes."""

from fractions import Fraction

from z3 import And, IntVal, Or

from common import ROUNDING_MODES, concrete_values
from state_ostc_model import floor0, least, line, printed_share, times


def _boat(**fields):
    return dict(hasSleepingSpace=True, hasCookingFacilities=True, hasToiletFacilities=True,
                averageBalanceCents=32_000_000, interestCents=222_250) | fields


def _loan(**fields):
    return dict(kind="loan", interest=431_250, mcc=12_050, status="single") | fields


def _loans():
    for changes in (dict(), dict(hasSleepingSpace=False), dict(hasCookingFacilities=False), dict(hasToiletFacilities=False),
                    dict(rentalDays=1), dict(rentedDuringYear=True), dict(rentalDays=100, personalUseDays=14),
                    dict(rentalDays=149, personalUseDays=15), dict(rentalDays=150, personalUseDays=15),
                    dict(preDec2017Grandfathered=True), dict(interestCents=0), dict(interestCents=1)):
        yield _loan(average=90_000_000, boat=_boat(**changes))
    for changes in (
        dict(), dict(legacy=True), dict(average=100_000_000), dict(average=100_000_001, interest=1),
        dict(average=1, post=120_000_000), dict(post=123_456_789), dict(average=120_000_000, interest=0),
        dict(average=120_000_000, legacy=True), dict(pre=110_000_000), dict(pre=90_000_000, post=40_000_000),
        dict(pre=20_000_000, post=10_000_000), dict(pre=50_000_000, post=90_000_000),
        dict(pre=130_000_000, post=20_000_000), dict(pre=1, post=100_000_000),
        dict(status="mfs", average=90_000_000, boat=_boat(), mcc=999_999),
        dict(post=80_000_000, boat=_boat(preDec2017Grandfathered=True)),
        dict(post=80_000_000, boat=_boat()), dict(average=140_000_000, boat=_boat(hasSleepingSpace=False)),
        dict(average=200_000_000, interest=1), dict(average=200_000_001, interest=1),
        dict(pre=80_049_999, post=19_950_001),
        dict(post=50_000_000, boat=_boat(averageBalanceCents=85_000_000, preDec2017Grandfathered=True)),
        dict(average=104_707_000, boat=_boat(), mcc=0),
    ):
        yield _loan(**changes)


def _premium(owner, **fields):
    return dict(owner=owner, premiumsPaidCents=750_000, qualifiedContract=True, **fields)


def cases():
    premiums = [_premium(owner) for owner in ("primary", "primary", "spouse", "spouse", "dependent", "dependent")]
    premiums += [_premium("dependent", insuredAge=45, insuredId=key) for key in ("A", "B", "A")]
    improvements = [dict(costCents=30_049, homeValueIncreaseCents=20_000, disabilityAccessibility=access)
                    for access in (True, False)] + [dict(costCents=100, homeValueIncreaseCents=200)]
    scenarios = [
        *list(_loans()),
        *(dict(kind="availability", source=source, itemized=amount)
          for source in ("investmentInterestCents", "casualtyAndTheftLossCents", "casualtyLossBeforeFloorCents", None)
          for amount in (0, 1)),
        dict(kind="fallback", year=2026, premiums=premiums, improvements=improvements, agi=1_230_040, cash=40_000,
             gambling=50_000, winnings=80_000, property=2_349, disaster=50_600, investment=500, other=120),
        dict(kind="fallback", year=2025, agi=1_230_040, medical=300_000, cash=40_000, gambling=50_000, winnings=80_000),
        dict(kind="fallback", year=2026, agi=0, premiums=[_premium("spouse")]),
        dict(kind="fallback", year=2026, agi=0, gambling=40_000, premiums=[_premium("dependent", insuredAge=45)]),
        dict(kind="fallback", year=2026, agi=1_000_000, medical=50_000, cash=500, floor=0),
        dict(kind="fallback", year=2026, agi=1_000_000, floor=1, medical=500_000),
        dict(kind="fallback", year=2026, agi=0, premiums=[_premium("primary")], excludeLtc=True),
        dict(kind="fallback", year=2026, agi=-1_000_000, cash=200, winnings=40_000),
        dict(kind="extra", agi=500_000, cash=25_000), dict(kind="extra", agi=1_000_000, cash=0),
    ]
    return [dict(mode=mode, **row) for mode in ROUNDING_MODES for row in scenarios]


def _qualified(boat):
    days = IntVal(boat.get("rentalDays", 0))
    private = IntVal(boat.get("personalUseDays", 0))
    eligible = And(boat.get("hasSleepingSpace", False), boat.get("hasCookingFacilities", False),
                   boat.get("hasToiletFacilities", False),
                   Or(And(days == 0, not boat.get("rentedDuringYear")), And(private >= 15, private > days / 10)))
    return concrete_values({"eligible": eligible})["eligible"]


def _debt(row):
    mode = row["mode"]
    boat = row.get("boat", {})
    qualified = _qualified(boat)
    balance = line(boat["averageBalanceCents"], mode) if qualified else 0
    interest = line(boat["interestCents"], mode) if qualified else 0
    primary = line(row["interest"], mode)
    combined = line(row.get("average", 0), mode)
    legacy = "pre" in row or row.get("legacy", False)
    old = line(row.get("pre", combined), mode) if legacy else 0
    recent = line(row.get("post", 0), mode) + (0 if legacy else combined)
    original = old + recent
    total = original + balance
    old_boat = qualified and boat.get("preDec2017Grandfathered", False)
    cap, modern = (50_000_000, 37_500_000) if row["status"] == "mfs" else (100_000_000, 75_000_000)
    gross = primary + interest

    def federal(amount, debt, protected):
        if not debt:
            return amount
        allowed = least(debt, cap, modern + floor0(protected - modern))
        return times(amount, printed_share(Fraction(allowed, debt), 1000), mode)

    limited = times(gross, Fraction(cap, total), mode) if total > cap else gross
    before_credit = federal(gross, total, old + (balance if old_boat else 0))
    only = floor0(federal(primary, original, old) - line(row["mcc"], mode)) if interest else before_credit
    detail = dict(totalDebtCents=total, limitCents=cap,
                  hasUnverifiedPre1987Debt=total > cap and gross > 0 and (legacy or combined > 0 or old_boat))
    return dict(qualified=qualified, boatInterest=interest, boatBalance=balance, federal=before_credit, only=only,
                net=dict(**detail, allowedCents=floor0(limited-row["mcc"]), uncappedCents=floor0(gross-row["mcc"])),
                gross=dict(**detail, allowedCents=limited, uncappedCents=gross), preTotal=floor0(limited-row["mcc"]))


def _fallback(row):
    mode = row["mode"]
    def value(key):
        return line(row.get(key, 0), mode)
    def rate(base, n, d):
        return times(base, Fraction(n, d), mode)
    agi = floor0(row["agi"])
    insured = {}
    entered = 0
    for item in row.get("premiums", []):
        owner = item["owner"]
        age = item.get("insuredAge", {"primary": 72, "spouse": 55}.get(owner, 0))
        key = (owner, item.get("insuredId", age))
        premium = line(item["premiumsPaidCents"], mode)
        entered += premium
        insured[key] = least(insured.get(key, 0) + premium, {0: 50_000, 45: 93_000, 55: 186_000, 72: 620_000}[age])
    ltc = sum(insured.values())
    improvements = sum(floor0(line(it["costCents"], mode) - (0 if it.get("disabilityAccessibility")
                       else line(it["homeValueIncreaseCents"], mode))) for it in row.get("improvements", []))
    gross = value("medical") + ltc + improvements
    floor = rate(agi, 1, 200) if row["year"] == 2026 else 0
    charity = least(floor0(value("cash") - floor), rate(agi, 3, 5))
    winnings = line(row.get("winnings", 0) + 1000, mode)
    uncapped = least(value("gambling"), winnings)
    losses = least(uncapped, rate(value("gambling"), 9, 10)) if row["year"] == 2026 else uncapped
    medical = floor0(gross - (ltc if row.get("excludeLtc") else 0) - rate(agi, row.get("floor", 750), 10_000))
    return dict(ltcAllowedCents=ltc, ltcQualifiedEnteredCents=entered, homeImprovementsAllowedCents=improvements,
                grossMedicalCents=gross, medicalDeductibleCents=floor0(gross-rate(agi, 3, 40)),
                gamblingLossesCents=losses, gamblingLossesUncappedBy90PctCents=uncapped,
                investmentInterestCents=value("investment"), otherTaxesCents=value("other"),
                qualifiedDisasterLossCents=value("disaster"), casualtyAndTheftLossCents=value("disaster"),
                mortgageInterestCreditReductionCents=0, charitableDeductibleCents=charity,
                total=medical + charity + losses + value("property") + value("investment") + value("other"))


def expected(row):
    if row["kind"] == "loan":
        return _debt(row)
    if row["kind"] == "fallback":
        return _fallback(row)
    if row["kind"] == "extra":
        return dict(charitableCashCents=row["cash"], charitableNonCashCents=0, charitableVolunteerMileageCents=0,
                    charitableDeductibleCents=least(row["cash"], times(row["agi"], Fraction(3, 5), row["mode"])))
    has = row["source"] is not None
    return dict(available=has, itemizable=has and not row["itemized"], resolved=has,
                total=int(row["source"] in ("investmentInterestCents", "casualtyAndTheftLossCents")), primary=0,
                detail=dict(allowedCents=0, uncappedCents=0, totalDebtCents=0, limitCents=0, hasUnverifiedPre1987Debt=False))
