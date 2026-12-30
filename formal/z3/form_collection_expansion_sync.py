"""Certified Bun-sync cases and single-AST evaluator for src/tax/form-collection-expansion.ts."""

from __future__ import annotations

from z3 import BoolVal, IntVal

from common import concrete_values
from form_collection_expansion import (
    _ILLNESS_CODES,
    _ILLNESS_NAMES,
    _fold_1098_model,
    _fold_1099c_model,
    _fold_1099ltc_model,
    _fold_iso_model,
)


def _rec1098(b1=0, b6=0, b2=None, b5=None, b10=0):
    r = {"box1MortgageInterestCents": b1, "box6PointsPaidCents": b6, "box10PropertyTaxesCents": b10}
    if b2 is not None:
        r["box2OutstandingPrincipalCents"] = b2
    if b5 is not None:
        r["box5MortgageInsurancePremiumsCents"] = b5
    return r


def _rec_iso(be, incomplete=None):
    r = {"bargainElementCents": be}
    if incomplete is not None:
        r["pricesIncomplete"] = incomplete
    return r


def _rec_1099c(amt, code=None, b3=0, liable=False, fmv=0):
    r = {
        "box2AmountOfDebtDischargedCents": amt,
        "box3InterestIncludedCents": b3,
        "box5PersonallyLiable": liable,
        "box7FairMarketValueOfPropertyCents": fmv,
    }
    if code is not None:
        r["box6IdentifiableEventCode"] = code
    return r


def _rec_ltc(b1=0, b2=0, qual=False, term=False, chron=False, pd=False, re=False):
    return {
        "box1GrossLtcBenefitsCents": b1, "box2AcceleratedDeathBenefitsCents": b2,
        "box4QualifiedContract": qual, "box5TerminallyIll": term, "box5ChronicallyIll": chron,
        "box3PerDiem": pd, "box3ReimbursedAmount": re,
    }


def _marketplace_cases():
    def row(a, b, c):
        return dict(enrollmentPremiumsCents=a, slcspCents=b, aptcCents=c)

    def policy(*months, annual=None):
        result = {"months": [dict(month=n, **r) for n, r in months]}
        if annual is not None:
            result["annual"] = annual
        return result

    def case(name, policies, family=1, region="contiguous", warnings=0, monthly=None, annual=None, **draft):
        forms = [dict(id=str(i), **p) for i, p in enumerate(policies)]
        expected = dict(family=family, region=region,
                        months=None if monthly is None else [monthly.get(i, [0, 0, 0]) for i in range(1, 13)],
                        annual=annual, warnings=["FORM_1095_A_COVERAGE_REVIEW"] * warnings,
                        overlap=name == "july-overlap" or name.startswith("benchmark-"))
        return dict(name=name, marketplace=dict(form1095As=forms, **draft)), expected

    zero = row(0, 0, 0)
    july = row(30000, 45000, 12000)
    for name, aptc, warned in (("copied-annual", 12000, 1), ("overridden-annual", 12001, 0)):
        stored = row(30000, 45000, aptc)
        yield case(name, [policy(annual=july)], form8962=dict(familySize=1, annual=stored), warnings=warned,
                   annual=list(stored.values()))
    by_month = dict(form1095As=[dict(id="0", months=[], annual=july)], form8962=dict(familySize=1, months=[july]))
    yield dict(name="annual-entered-monthly", marketplace=by_month), dict(
        family=1, region="contiguous", months=[list(july.values())], annual=None, warnings=[], overlap=False)
    copied = [zero] * 6 + [july] + [zero] * 5
    for name, coverage, warned in (("copied-mixed", copied, 1), ("overridden-mixed", copied[::-1], 0)):
        yield case(name, [policy((7, july)), policy(annual=july)], form8962=dict(familySize=1, months=coverage),
                   monthly={i + 1: list(r.values()) for i, r in enumerate(coverage)}, warnings=warned)
    yield case("copied-monthly", [policy((7, july))], form8962=dict(familySize=1, months=copied),
               monthly={7: list(july.values())})
    yield case("manual-over-empty", [policy()], form8962=dict(familySize=1, annual=july), annual=list(july.values()))
    for i, draft in enumerate([dict(form8962={}), dict(form1095As=[{}], form8962=[]),
                               dict(form1095As=[{}], form8962=1), dict(form1095As=[{}], form8962="")]):
        yield dict(name=f"unchanged-draft-{i}", draft=draft), draft
    yield dict(name="omitted-months", rawPolicies=[dict(annual=july)]), dict(coverage=dict(annual=july), warnings=0)
    first = policy((7, july))
    total = policy(annual=july)
    yield case("july-overlap", [first, policy((7, row(30000, 49000, 16000)))],
               monthly={7: [60000, 45000, 28000]}, warnings=1, form8962={"months": []})
    yield case("calendar-edges", [policy((1, zero), (12, july), annual=july)],
               monthly={12: [30000, 45000, 12000]}, state="AK", region="alaska", filingStatus="mfj", family=2)
    yield case("annual-overlap", [total, policy(annual=row(1, 2, 3))], annual=[30001, 45000, 12003],
               state="HI", region="hawaii", filingStatus="hoh", family=2, warnings=2)
    yield case("blank-month", [policy((1, zero)), total], annual=[30000, 45000, 12000], warnings=1, form8962={})
    yield case("missing", [policy()], family=None, region=None, warnings=1)
    yield case("explicit", [first], form8962=dict(familySize=3, annual=zero), family=3, annual=[0, 0, 0])
    yield case("explicit-month", [total], form8962=dict(familySize=1, months=[zero] * 12), monthly={})
    yield case("partial", [first], form8962=dict(familySize=4, months=[]), family=4, monthly={7: [30000, 45000, 12000]})
    for i, amounts in enumerate([(1, 0, 0), (0, 1, 0), (0, 0, 1)]):
        r = row(*amounts)
        yield case(f"mixed-{i}", [policy((2, r), annual=zero), total], monthly={2: list(amounts)}, warnings=2)
        yield case(f"benchmark-{i}", [policy((2, r)), policy((2, july))],
                   monthly={2: [30000 + amounts[0], amounts[1] or 45000, 12000 + amounts[2]]}, warnings=1)
    yield case("mfs", [first], filingStatus="mfs", monthly={7: [30000, 45000, 12000]})
    yield case("surviving", [first], filingStatus="mfj", qualifyingSurvivingSpouse=True, monthly={7: [30000, 45000, 12000]})
    yield case("claimable", [first], filingStatus="mfj", spouseClaimable=True, monthly={7: [30000, 45000, 12000]})
    for count in (19, 20):
        yield case(f"family-{count}", [first], family=20, federalDependentCredits=dict(dependents=[{}] * count),
                   monthly={7: [30000, 45000, 12000]}, warnings=count - 19)
    yield case("one-cent", [dict(annual=row(0, 1, 0))], annual=[0, 1, 0], warnings=1)
    yield case("annual-no-benchmark", [policy(annual=zero)], annual=[0, 0, 0], warnings=1)
    yield case("annual-zero", [policy(annual=zero), total], annual=[30000, 45000, 12000], warnings=1)


def _effective_cases():
    pair = dict(enrollmentPremiumsCents=5, slcspCents=4, aptcCents=3)
    base = dict(taxYear=2025, filingStatus="single", state="none")
    monthly = [dict(id="m", months=[dict(month=2, **pair)])]
    yield dict(name="effective-no-policies", effective=dict(base, form8962=dict(familySize=7))), dict(family=7, months=None, annual=None)
    yield dict(name="effective-empty", effective=base), None
    yield dict(name="effective-derived", effective=dict(base, form1095As=monthly)), dict(family=1, months=12, annual=None)
    yield dict(name="effective-unparsable", effective=dict(base, taxYear=1, form1095As=monthly, form8962=dict(familySize=6))), dict(family=6, months=None, annual=None)


def form_collection_expansion_sync_cases() -> list[dict]:
    return [
        *(c for c, _ in _marketplace_cases()),
        *(c for c, _ in _effective_cases()),
        {"name": "empty-passthrough"},
        {"name": "empty-arrays-passthrough", "form1098s": [], "isoExercises": [], "form1099Cs": [], "form1099Ltcs": []},
        {"name": "1098-all-zero", "form1098s": [_rec1098()]},
        {"name": "1098-only-box1-one-cent", "form1098s": [_rec1098(b1=1)]},
        {"name": "1098-only-box6", "form1098s": [_rec1098(b6=125_000)]},
        {"name": "1098-only-box2-one-cent", "form1098s": [_rec1098(b2=1)]},
        {"name": "1098-only-box5-one-cent", "form1098s": [_rec1098(b5=1)]},
        {"name": "1098-only-box10-one-cent", "form1098s": [_rec1098(b10=1)]},
        {"name": "1098-single-at-limit", "filingStatus": "single", "form1098s": [_rec1098(b1=100_000, b2=75_000_000)]},
        {"name": "1098-single-over-limit", "filingStatus": "single", "form1098s": [_rec1098(b1=100_000, b2=75_000_001)]},
        {"name": "1098-mfj-2026-at-limit", "taxYear": 2026, "filingStatus": "mfj", "form1098s": [_rec1098(b1=100_000, b2=75_000_000)]},
        {"name": "1098-hoh-2026-over-limit", "taxYear": 2026, "filingStatus": "hoh", "form1098s": [_rec1098(b1=100_000, b2=75_000_001)]},
        {"name": "1098-mfs-at-limit", "filingStatus": "mfs", "form1098s": [_rec1098(b1=100_000, b2=37_500_000)]},
        {"name": "1098-mfs-over-limit", "filingStatus": "mfs", "form1098s": [_rec1098(b1=100_000, b2=37_500_001)]},
        {"name": "1098-two-records-sum", "form1098s": [_rec1098(b1=300_000, b6=50_000, b2=20_000_000, b5=10_000, b10=150_000), _rec1098(b1=200_000, b6=25_000, b2=15_000_000, b5=5_000, b10=100_000)]},
        {"name": "1098-lump-sum-one-cent-preserved", "itemizedDeductionsCents": 1, "form1098s": [_rec1098(b1=400_000, b10=200_000)]},
        {"name": "1098-lump-sum-with-schA", "itemizedDeductionsCents": 2_000_000, "scheduleA": {}, "form1098s": [_rec1098(b1=400_000)]},
        {"name": "1098-schA-all-match", "scheduleA": {"mortgageInterestCents": 550_000, "mortgageAverageBalanceCents": 30_000_000, "mortgageInsurancePremiumsCents": 20_000, "realEstateTaxesCents": 250_000}, "form1098s": [_rec1098(b1=500_000, b6=50_000, b2=30_000_000, b5=20_000, b10=250_000)]},
        {"name": "1098-schA-interest-mismatch", "scheduleA": {"mortgageInterestCents": 1}, "form1098s": [_rec1098(b1=500_000, b10=200_000)]},
        {"name": "1098-schA-tax-mismatch", "scheduleA": {"realEstateTaxesCents": 1}, "form1098s": [_rec1098(b10=200_000)]},
        {"name": "1098-schA-tax-zero-box10", "scheduleA": {"realEstateTaxesCents": 500_000}, "form1098s": [_rec1098(b1=500_000)]},
        {"name": "1098-schA-tax-one-cent-box10", "scheduleA": {"realEstateTaxesCents": 2}, "form1098s": [_rec1098(b10=1)]},
        {"name": "1098-schA-pmi-mismatch", "scheduleA": {"mortgageInsurancePremiumsCents": 1}, "form1098s": [_rec1098(b5=25_000)]},
        {"name": "1098-schA-balance-mismatch", "scheduleA": {"mortgageAverageBalanceCents": 1}, "form1098s": [_rec1098(b2=30_000_000)]},
        {"name": "1098-split-pre-zero-blocks-fill", "scheduleA": {"mortgagePreDec2017AverageBalanceCents": 0}, "form1098s": [_rec1098(b2=30_000_000)]},
        {"name": "1098-split-post-matches", "scheduleA": {"mortgagePostDec2017AverageBalanceCents": 30_000_000}, "form1098s": [_rec1098(b2=30_000_000)]},
        {"name": "1098-split-both-mismatch", "scheduleA": {"mortgagePreDec2017AverageBalanceCents": 10_000_000, "mortgagePostDec2017AverageBalanceCents": 15_000_000}, "form1098s": [_rec1098(b2=30_000_000)]},
        {"name": "iso-fill-sum", "isoExercises": [_rec_iso(300_000), _rec_iso(200_000, False)]},
        {"name": "iso-incomplete-warn", "isoExercises": [_rec_iso(100_000, True)]},
        {"name": "iso-explicit-match", "isoBargainElementCents": 500_000, "isoExercises": [_rec_iso(300_000), _rec_iso(200_000)]},
        {"name": "iso-explicit-mismatch", "isoBargainElementCents": 400_000, "isoExercises": [_rec_iso(300_000), _rec_iso(200_000)]},
        {"name": "1099c-zero-debt", "form1099Cs": [_rec_1099c(0, "B")]},
        {"name": "1099c-zero-debt-existing-form982", "form982": {}, "form1099Cs": [_rec_1099c(0, "B")]},
        {"name": "1099c-all-bankruptcy", "form1099Cs": [_rec_1099c(400_000, "A"), _rec_1099c(100_000, "A")]},
        {"name": "1099c-mixed-bankruptcy", "form1099Cs": [_rec_1099c(400_000, "A"), _rec_1099c(100_000, "B")]},
        {"name": "1099c-non-bankruptcy-one-cent", "form1099Cs": [_rec_1099c(1, "G")]},
        {"name": "1099c-base-title11-preserved", "form982": {"title11Bankruptcy": True}, "form1099Cs": [_rec_1099c(500_000, "B")]},
        {"name": "1099c-base-insolvency-blocks-t11", "form982": {"insolvency": True}, "form1099Cs": [_rec_1099c(500_000, "A")]},
        {"name": "1099c-base-farm-blocks-t11", "form982": {"qualifiedFarmIndebtedness": True}, "form1099Cs": [_rec_1099c(500_000, "A")]},
        {"name": "1099c-base-realprop-blocks-t11", "form982": {"qualifiedRealPropertyBusiness": True}, "form1099Cs": [_rec_1099c(500_000, "A")]},
        {"name": "1099c-base-residence-blocks-t11", "form982": {"qualifiedPrincipalResidence": True}, "form1099Cs": [_rec_1099c(500_000, "A")]},
        {"name": "1099c-base-student-blocks-t11", "form982": {"studentLoanDeathOrDisability": True}, "form1099Cs": [_rec_1099c(500_000, "A")]},
        {"name": "1099c-explicit-match-no-excl", "form982": {"canceledDebtCents": 500_000}, "form1099Cs": [_rec_1099c(500_000, "B")]},
        {"name": "1099c-explicit-mismatch", "form982": {"canceledDebtCents": 300_000, "insolvency": True}, "form1099Cs": [_rec_1099c(500_000, "B")]},
        {"name": "1099c-box3-one-cent-no-override", "form1099Cs": [_rec_1099c(500_000, "G", b3=1, liable=True)]},
        {"name": "1099c-box3-explicit-one-cent-override", "form982": {"canceledDebtCents": 1}, "form1099Cs": [_rec_1099c(500_000, "G", b3=100_000, liable=True)]},
        {"name": "1099c-box3-form982-equals-box2-total", "form982": {"canceledDebtCents": 500_000}, "form1099Cs": [_rec_1099c(500_000, "G", b3=100_000, liable=True)]},
        {"name": "1099c-box3-existing-zero-form982", "form982": {"canceledDebtCents": 0}, "form1099Cs": [_rec_1099c(500_000, "G", b3=1, liable=True)]},
        {"name": "1099c-nonrecourse-property-one-cent-fmv", "form1099Cs": [_rec_1099c(500_000, "D", b3=1, liable=False, fmv=1)]},
        {"name": "1099c-recourse-property-one-cent-fmv", "form1099Cs": [_rec_1099c(500_000, "D", b3=0, liable=True, fmv=1)]},
        {"name": "1099c-mixed-recourse-box3-and-unsecured", "form1099Cs": [_rec_1099c(500_000, "D", b3=1, liable=True, fmv=1), _rec_1099c(200_000, "G", b3=0, liable=False, fmv=0)]},
        {"name": "1099c-mixed-nonrecourse-and-unsecured", "form1099Cs": [_rec_1099c(500_000, "D", liable=False, fmv=400_000), _rec_1099c(200_000, "G", liable=False, fmv=0)]},
        {"name": "1099c-mixed-nonrecourse-and-mixed-bk", "form1099Cs": [_rec_1099c(500_000, "D", liable=False, fmv=400_000), _rec_1099c(300_000, "A", liable=True), _rec_1099c(100_000, "G", liable=True)]},
        {"name": "ltc-zero-benefits", "form1099Ltcs": [_rec_ltc(b1=0, b2=0, qual=False)]},
        {"name": "ltc-qualified-terminal-perdiem", "form1099Ltcs": [_rec_ltc(b1=600_000, b2=200_000, qual=True, term=True, pd=True)]},
        {"name": "ltc-nonqualified-one-cent-chronic", "form1099Ltcs": [_rec_ltc(b1=1, b2=0, qual=False, chron=True, re=True)]},
        {"name": "ltc-mixed-illness-and-pay", "form1099Ltcs": [_rec_ltc(b1=200_000, qual=True, term=True, pd=True), _rec_ltc(b1=300_000, qual=False, chron=True, re=True)]},
        {"name": "ltc-both-illness-flags-one-rec", "form1099Ltcs": [_rec_ltc(b1=200_000, qual=True, term=True, chron=True)]},
        {"name": "ltc-partial-illness-mixed", "form1099Ltcs": [_rec_ltc(b1=200_000, qual=True, term=True), _rec_ltc(b1=100_000, qual=True)]},
        {"name": "ltc-base-illness-and-perdiem-preserved", "acceleratedDeathBenefits": {"illnessStatus": "chronically_ill", "isPerDiem": True}, "form1099Ltcs": [_rec_ltc(b1=500_000, qual=True, term=True, re=True)]},
        {"name": "ltc-base-received-zero-benefits-fills", "acceleratedDeathBenefits": {"form1099LtcReceived": True}, "form1099Ltcs": [_rec_ltc(b1=500_000, qual=True)]},
        {"name": "ltc-adb-explicit-match", "acceleratedDeathBenefits": {"grossBenefitsReceivedCents": 500_000, "grossLtcPaymentsCents": 300_000, "qualifiedLtcPaymentsCents": 300_000, "acceleratedDeathBenefitsCents": 200_000}, "form1099Ltcs": [_rec_ltc(b1=300_000, b2=200_000, qual=True)]},
        {"name": "ltc-adb-gross-one-cent-mismatch", "acceleratedDeathBenefits": {"grossBenefitsReceivedCents": 1}, "form1099Ltcs": [_rec_ltc(b1=300_000, b2=200_000, qual=True)]},
        {"name": "ltc-adb-gltc-one-cent-mismatch", "acceleratedDeathBenefits": {"grossLtcPaymentsCents": 1}, "form1099Ltcs": [_rec_ltc(b1=300_000, qual=True)]},
        {"name": "ltc-adb-qltc-one-cent-mismatch", "acceleratedDeathBenefits": {"qualifiedLtcPaymentsCents": 1}, "form1099Ltcs": [_rec_ltc(b1=300_000, qual=True)]},
        {"name": "ltc-adb-adb-one-cent-mismatch", "acceleratedDeathBenefits": {"acceleratedDeathBenefitsCents": 1}, "form1099Ltcs": [_rec_ltc(b2=200_000)]},
        {"name": "ltc-adb-breakdown-gltc-mismatch", "acceleratedDeathBenefits": {"grossBenefitsReceivedCents": 500_000, "grossLtcPaymentsCents": 200_000}, "form1099Ltcs": [_rec_ltc(b1=300_000, b2=200_000, qual=True)]},
        {"name": "ltc-adb-breakdown-qltc-mismatch", "acceleratedDeathBenefits": {"grossBenefitsReceivedCents": 500_000, "qualifiedLtcPaymentsCents": 100_000}, "form1099Ltcs": [_rec_ltc(b1=300_000, b2=200_000, qual=True)]},
        {"name": "ltc-adb-breakdown-adb-mismatch", "acceleratedDeathBenefits": {"grossBenefitsReceivedCents": 500_000, "acceleratedDeathBenefitsCents": 100_000}, "form1099Ltcs": [_rec_ltc(b1=300_000, b2=200_000, qual=True)]},
        {"name": "ltc-nonqual-complete-override-full", "acceleratedDeathBenefits": {"grossBenefitsReceivedCents": 300_000, "grossLtcPaymentsCents": 300_000, "qualifiedLtcPaymentsCents": 300_000, "acceleratedDeathBenefitsCents": 0}, "form1099Ltcs": [_rec_ltc(b1=300_000, qual=False, chron=True)]},
        {"name": "ltc-nonqual-complete-override-partial", "acceleratedDeathBenefits": {"grossBenefitsReceivedCents": 300_000, "grossLtcPaymentsCents": 300_000, "qualifiedLtcPaymentsCents": 200_000, "acceleratedDeathBenefitsCents": 100_000}, "form1099Ltcs": [_rec_ltc(b1=300_000, b2=100_000, qual=False, chron=True)]},
        {"name": "ltc-nonqual-override-zero-gross", "acceleratedDeathBenefits": {"grossBenefitsReceivedCents": 0, "grossLtcPaymentsCents": 300_000, "qualifiedLtcPaymentsCents": 0, "acceleratedDeathBenefitsCents": 0}, "form1099Ltcs": [_rec_ltc(b1=300_000, qual=False, chron=True)]},
        {"name": "ltc-nonqual-override-missing-gltc", "acceleratedDeathBenefits": {"grossBenefitsReceivedCents": 300_000, "qualifiedLtcPaymentsCents": 300_000, "acceleratedDeathBenefitsCents": 0}, "form1099Ltcs": [_rec_ltc(b1=300_000, qual=False, chron=True)]},
        {"name": "ltc-nonqual-override-missing-qltc", "acceleratedDeathBenefits": {"grossBenefitsReceivedCents": 300_000, "grossLtcPaymentsCents": 300_000, "acceleratedDeathBenefitsCents": 0}, "form1099Ltcs": [_rec_ltc(b1=300_000, qual=False, chron=True)]},
        {"name": "ltc-nonqual-override-missing-adb", "acceleratedDeathBenefits": {"grossBenefitsReceivedCents": 300_000, "grossLtcPaymentsCents": 300_000, "qualifiedLtcPaymentsCents": 300_000}, "form1099Ltcs": [_rec_ltc(b1=300_000, qual=False, chron=True)]},
        {"name": "ltc-nonqual-override-qltc-exceeds-gltc", "acceleratedDeathBenefits": {"grossBenefitsReceivedCents": 300_000, "grossLtcPaymentsCents": 200_000, "qualifiedLtcPaymentsCents": 300_000, "acceleratedDeathBenefitsCents": 0}, "form1099Ltcs": [_rec_ltc(b1=300_000, qual=False, chron=True)]},
        {"name": "ltc-nonqual-override-sum-mismatch", "acceleratedDeathBenefits": {"grossBenefitsReceivedCents": 300_000, "grossLtcPaymentsCents": 300_000, "qualifiedLtcPaymentsCents": 0, "acceleratedDeathBenefitsCents": 0}, "form1099Ltcs": [_rec_ltc(b1=300_000, qual=False, chron=True)]},
        {"name": "all-four-combined", "form1098s": [_rec1098(b1=400_000, b10=100_000)], "isoExercises": [_rec_iso(250_000)], "form1099Cs": [_rec_1099c(300_000, "A")], "form1099Ltcs": [_rec_ltc(b1=150_000, b2=50_000, qual=True, chron=True, pd=True)]},
    ]


def form_collection_expansion_sync_expected(case: dict) -> dict:
    if any(key in case for key in ("marketplace", "draft", "rawPolicies", "effective")):
        return next(expected for c, expected in (*_marketplace_cases(), *_effective_cases()) if c == case)
    sch_a = case.get("scheduleA")
    r98 = case.get("form1098s") or []
    f98, _ = _fold_1098_model(
        [IntVal(r["box1MortgageInterestCents"]) for r in r98],
        [IntVal(r["box6PointsPaidCents"]) for r in r98],
        [IntVal(r.get("box2OutstandingPrincipalCents", 0)) for r in r98],
        [IntVal(r.get("box5MortgageInsurancePremiumsCents", 0)) for r in r98],
        [IntVal(r["box10PropertyTaxesCents"]) for r in r98],
        case.get("filingStatus", "single") == "mfs",
        BoolVal(sch_a is not None),
        IntVal(case.get("itemizedDeductionsCents", 0)),
        IntVal((sch_a or {}).get("mortgageInterestCents", 0)),
        IntVal((sch_a or {}).get("mortgageAverageBalanceCents", 0)),
        BoolVal(sch_a is not None and "mortgagePreDec2017AverageBalanceCents" in sch_a),
        IntVal((sch_a or {}).get("mortgagePreDec2017AverageBalanceCents", 0)),
        BoolVal(sch_a is not None and "mortgagePostDec2017AverageBalanceCents" in sch_a),
        IntVal((sch_a or {}).get("mortgagePostDec2017AverageBalanceCents", 0)),
        IntVal((sch_a or {}).get("mortgageInsurancePremiumsCents", 0)),
        IntVal((sch_a or {}).get("realEstateTaxesCents", 0)),
    )
    v98 = concrete_values(f98)

    riso = case.get("isoExercises") or []
    fiso, _ = _fold_iso_model(
        [IntVal(r["bargainElementCents"]) for r in riso],
        [BoolVal(r.get("pricesIncomplete") is True) for r in riso],
        IntVal(case.get("isoBargainElementCents", 0)),
    )
    viso = concrete_values(fiso)

    f982 = case.get("form982")
    r1099c = case.get("form1099Cs") or []
    fc, _ = _fold_1099c_model(
        [IntVal(r["box2AmountOfDebtDischargedCents"]) for r in r1099c],
        [IntVal(r.get("box3InterestIncludedCents", 0)) for r in r1099c],
        [BoolVal(bool(r.get("box5PersonallyLiable", False))) for r in r1099c],
        [BoolVal(r.get("box6IdentifiableEventCode") == "A") for r in r1099c],
        [IntVal(r.get("box7FairMarketValueOfPropertyCents", 0)) for r in r1099c],
        BoolVal(f982 is not None),
        IntVal((f982 or {}).get("canceledDebtCents", 0)),
        BoolVal(bool((f982 or {}).get("title11Bankruptcy", False))),
        BoolVal(bool((f982 or {}).get("insolvency", False))),
        BoolVal(bool((f982 or {}).get("qualifiedFarmIndebtedness", False))),
        BoolVal(bool((f982 or {}).get("qualifiedRealPropertyBusiness", False))),
        BoolVal(bool((f982 or {}).get("qualifiedPrincipalResidence", False))),
        BoolVal(bool((f982 or {}).get("studentLoanDeathOrDisability", False))),
    )
    vc = concrete_values(fc)

    adb = case.get("acceleratedDeathBenefits")
    rltc = case.get("form1099Ltcs") or []
    fltc, _ = _fold_1099ltc_model(
        [IntVal(r["box1GrossLtcBenefitsCents"]) for r in rltc],
        [IntVal(r["box2AcceleratedDeathBenefitsCents"]) for r in rltc],
        [BoolVal(r["box4QualifiedContract"]) for r in rltc],
        [BoolVal(r["box5TerminallyIll"]) for r in rltc],
        [BoolVal(r["box5ChronicallyIll"]) for r in rltc],
        [BoolVal(r["box3PerDiem"]) for r in rltc],
        [BoolVal(r["box3ReimbursedAmount"]) for r in rltc],
        BoolVal(adb is not None),
        IntVal((adb or {}).get("grossBenefitsReceivedCents", 0)),
        BoolVal(adb is not None and "grossLtcPaymentsCents" in adb),
        IntVal((adb or {}).get("grossLtcPaymentsCents", 0)),
        BoolVal(adb is not None and "qualifiedLtcPaymentsCents" in adb),
        IntVal((adb or {}).get("qualifiedLtcPaymentsCents", 0)),
        BoolVal(adb is not None and "acceleratedDeathBenefitsCents" in adb),
        IntVal((adb or {}).get("acceleratedDeathBenefitsCents", 0)),
        IntVal(_ILLNESS_CODES[(adb or {}).get("illnessStatus", "none")]),
        BoolVal(bool((adb or {}).get("isPerDiem", False))),
        BoolVal(bool((adb or {}).get("form1099LtcReceived", False))),
    )
    vltc = concrete_values(fltc)

    warnings: list[str] = []
    for cond, code in (
        (v98["warnLimit"], "FORM_1098_MORTGAGE_LIMIT_REVIEW"),
        (v98["warnMismatch"], "FORM_1098_SCHEDULE_A_MISMATCH"),
        (viso["warnIncomplete"], "ISO_EXERCISES_INCOMPLETE_PRICES"),
        (viso["warnMismatch"], "ISO_EXERCISES_BARGAIN_ELEMENT_MISMATCH"),
        (vc["warnNonrecourse"], "FORM_1099C_NONRECOURSE_PROPERTY_DISPOSITION"),
        (vc["warnRecourse"], "FORM_1099C_RECOURSE_PROPERTY_DISPOSITION"),
        (vc["warnMixed"], "FORM_1099C_MIXED_BANKRUPTCY_CODES"),
        (vc["warnBox3"], "FORM_1099C_BOX3_INTEREST_REVIEW"),
        (vc["warnMismatch"], "FORM_1099C_FORM_982_MISMATCH"),
        (vc["warnInsolvency"], "FORM_1099C_INSOLVENCY_REVIEW"),
        (vltc["warnNonqual"], "FORM_1099_LTC_NONQUALIFIED_CONTRACT"),
        (vltc["warnMixedIllness"], "FORM_1099_LTC_MIXED_ILLNESS_STATUS"),
        (vltc["warnMixedPay"], "FORM_1099_LTC_MIXED_PAYMENT_TYPE"),
        (vltc["warnMismatch"], "FORM_1099_LTC_ADB_MISMATCH"),
    ):
        if cond:
            warnings.append(code)

    same_ref = not (v98["filled"] or viso["isoBargainElementCents"] != case.get("isoBargainElementCents", 0) or vc["filled"] or vltc["filled"])
    return {
        "sameInputRef": same_ref,
        "scheduleA": None if not v98["present"] else {
            "mortgageInterestCents": v98["mortgageInterestCents"],
            "mortgageAverageBalanceCents": v98["mortgageAverageBalanceCents"],
            "mortgageInsurancePremiumsCents": v98["mortgageInsurancePremiumsCents"],
            "realEstateTaxesCents": v98["realEstateTaxesCents"],
        },
        "hasBalanceNote": bool(v98["warnBalanceNote"]),
        "isoBargainElementCents": viso["isoBargainElementCents"],
        "form982": None if not vc["present"] else {
            "canceledDebtCents": vc["canceledDebtCents"],
            "title11Bankruptcy": bool(vc["title11Bankruptcy"]),
        },
        "acceleratedDeathBenefits": None if not vltc["present"] else {
            "grossBenefitsReceivedCents": vltc["grossBenefitsReceivedCents"],
            "grossLtcPaymentsCents": vltc["grossLtcPaymentsCents"],
            "qualifiedLtcPaymentsCents": vltc["qualifiedLtcPaymentsCents"],
            "acceleratedDeathBenefitsCents": vltc["acceleratedDeathBenefitsCents"],
            "illnessStatus": _ILLNESS_NAMES[vltc["illnessStatus"]],
            "isPerDiem": bool(vltc["isPerDiem"]),
            "form1099LtcReceived": bool(vltc["form1099LtcReceived"]),
        },
        "warningCodes": warnings,
    }
