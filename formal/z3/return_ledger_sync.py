"""Synthetic below-deduction and rate-schedule return ledgers."""

from z3 import And, If, Ints, IntVal, Or, is_true, simplify

from common import expect_counterexample, prove
from individual_return_sync_common import STANDARD_DEDUCTION, schedule_tax


def taxable(income, deduction):
    return If(income > deduction, income - deduction, 0)


def before_floor(income, deduction, qbi):
    available = income - deduction
    return available - If(available > 0, If(qbi < available, qbi, available), 0)


def recapture_gain(distribution, unrecaptured):
    return If(distribution < unrecaptured, distribution, unrecaptured)


def proof():
    income, deduction, paid, tax = Ints("income deduction paid tax")
    base = taxable(income, deduction)
    prove("return taxable floor", [income >= 0, deduction >= 0, Or(base < 0, base > income, base < income - deduction)])
    qbi, gain, unrecaptured = Ints("qbi distribution unrecaptured")
    signed = before_floor(income, deduction, qbi)
    prove(
        "QBI cannot deepen a loss or push positive income below zero",
        [
            qbi >= 0,
            Or(
                And(income < deduction, signed != income - deduction),
                And(income >= deduction, Or(signed < 0, signed > income - deduction)),
                taxable(signed, 0) != taxable(income, deduction + qbi),
            ),
        ],
    )
    expect_counterexample(
        "minimum QBI deepens pre-floor loss", [deduction >= 0, income > deduction, qbi > 0, signed != income - deduction - qbi]
    )
    cap = recapture_gain(gain, unrecaptured)
    prove("positive 1250 gain requires both components", [gain >= 0, unrecaptured >= 0, (cap > 0) != And(gain > 0, unrecaptured > 0)])
    expect_counterexample("tax added to payment", [paid >= 0, tax > 0, paid + tax != paid - tax])


def cases():
    rows = []
    for wages in (0, 1, 1575000, 12000000, 15000000):
        for paid in (0, 12345):
            row = dict(
                taxYear=2025,
                filingStatus="single",
                fedEstimatedPaymentsCents=paid,
                primaryAge=19,
                w2s=[dict(id="w", employer="Synthetic", owner="primary", box1WagesCents=wages, box2FedWithheldCents=123)],
            )
            rows.append(dict(input=row))
    for value in (1, 100):
        rows.append(
            dict(
                input=dict(
                    taxYear=2025,
                    filingStatus="single",
                    gamblingWinningsCents=value,
                    alaskaPermanentFundDividendsCents=value,
                    scheduleEOrdinaryIncomeCents=value,
                    form1099Gs=[dict(id="u", box1UnemploymentCents=value)],
                    ssa1099s=[dict(box5NetBenefitsCents=value)],
                )
            )
        )
    rows.extend(settlement_cases())
    rows.extend(attachment_cases())
    return rows


def expected(c):
    if "kind" in c:
        return settlement_expected(c)
    if "attachment" in c:
        return attachment_expected(c)
    r = c["input"]
    v = r.get("gamblingWinningsCents", 0)
    income = 4 * v if v else r["w2s"][0]["box1WagesCents"]
    paid = 0 if v else r["fedEstimatedPaymentsCents"] + 123
    base = simplify(taxable(IntVal(income), STANDARD_DEDUCTION[2025, "single"])).as_long()
    tax = schedule_tax(base, 2025, "single", "cents")
    return dict(
        taxable=base,
        income=income,
        tax=tax,
        paid=paid,
        balance=paid - tax,
        ordinary=tax,
        regular=tax,
        preferred=False,
        multi=[],
        optional=[
            "alaskaPermanentFundDividendsCents",
            "eicScheduleEInvestmentIncomeCents",
            "gamblingWinningsCents",
            "socialSecurityGrossCents",
            "unemploymentCompensationCents",
        ]
        if v
        else [],
    )


def attachment_cases():
    wage = dict(id="w", employer="Synthetic", owner="primary", box1WagesCents=1000000, box2FedWithheldCents=0)
    lot = dict(
        id="l",
        source="1099-b",
        broker="Synthetic",
        description="Fund",
        term="long",
        proceedsCents=2,
        costBasisCents=1,
        isQsbs=True,
        dateAcquired="2015-01-01",
        dateSold="2025-01-01",
    )
    cases = [
        dict(form4562=dict(assets=[dict(costBasisCents=100, placedInServiceDate="2025-01-02", recoveryPeriodYears=5)])),
        dict(form4684=dict(sectionAEvents=[dict(properties=[dict(costOrAdjustedBasisCents=10)])])),
        dict(involuntaryConversion=dict(adjustedBasisCents=100)),
        dict(form8815={}, form6252={}, form8824={}),
        dict(filingStatus="mfj", form8606=dict(priorBasisCents=100), spouseForm8606=dict(priorBasisCents=100)),
        dict(hsa=dict(coverage="self"), form8863=dict(students=[]), form8962=dict(familySize=1)),
        dict(scheduleA=dict(investmentInterest=dict(expensesCents=1))),
        dict(oilGasBreaks=dict(properties=[dict(propertyName="Synthetic")])),
        dict(form8615={}, passiveActivities=[dict(currentIncomeOrLossCents=1)]),
        dict(dependentCareExpensesCents=100, dependentCareQualifyingPersons=1),
        dict(w2s=[dict(wage, box12=[dict(code="D", amountCents=100)])]),
        dict(scheduleCNetProfitCents=30000000, qbiTrades=[dict(qbiCents=100)]),
        dict(capitalLots=[lot]),
        dict(earnedIncomeCredit=dict(qualifyingChildrenCount=0), w2s=[wage]),
        dict(
            form1099Gs=[dict(id="g", box2StateLocalRefundCents=1)],
            priorYearItemizedDeductions=True,
            priorYearItemizedExcessOverStandardCents=10,
            priorYearSaltPaidCents=100,
        ),
        dict(filingStatus="mfs", mfsLivedApartAllYear=True, ssa1099s=[dict(box5NetBenefitsCents=1)]),
        dict(
            form1099Rs=[dict(id="r", payer="Synthetic", box1GrossDistributionCents=100, box2aTaxableAmountCents=100, box7DistributionCode="1")]
        ),
        dict(isoBargainElementCents=1, qualifiedDisasterLossCents=100),
        dict(isoBargainElementCents=1),
        dict(filingStatus="mfj", qualifyingSurvivingSpouse=True, w2s=[dict(wage, owner="spouse")]),
        dict(
            form1099Divs=[
                dict(id="d", payer="Synthetic", box1aOrdinaryDividendsCents=0, box2aCapitalGainDistCents=1, box2bUnrecap1250GainCents=1)
            ],
            w2s=[dict(wage, box1WagesCents=2000000)],
        ),
    ]
    for wages in (0, 12000000):
        cases.append(dict(primaryAge=68, scheduleR={}, ssa1099s=[dict(box5NetBenefitsCents=100)], w2s=[dict(wage, box1WagesCents=wages)]))
    return [dict(input={"taxYear": 2025, "filingStatus": "single", **r}, attachment=True) for r in cases]


def attachment_expected(c):
    r = c["input"]
    forms = set(r).intersection(
        (
            "form4562",
            "form4684",
            "involuntaryConversion",
            "form8815",
            "form6252",
            "form8824",
            "form8606",
            "hsa",
            "form8863",
            "form8962",
            "form8615",
            "oilGasBreaks",
            "earnedIncomeCredit",
            "scheduleR",
            "scheduleA",
            "qbiTrades",
        )
    )
    if "spouseForm8606" in r and r["filingStatus"] == "mfj":
        forms.add("spouseForm8606")
    if "investmentInterest" in r.get("scheduleA", {}):
        forms.update(("stateScheduleA", "form4952"))
    if r.get("qualifiedDisasterLossCents"):
        forms.update(("scheduleA", "stateScheduleA"))
    if r.get("isoBargainElementCents"):
        forms.add("form6251")
    if r.get("passiveActivities"):
        forms.add("form8582")
    if r.get("dependentCareExpensesCents"):
        forms.add("form2441")
    if any(w.get("box12") for w in r.get("w2s", [])):
        forms.add("electiveDeferrals")
    if r.get("scheduleCNetProfitCents") or "oilGasBreaks" in r:
        forms.add("hasScheduleCActivity")
    if r.get("scheduleCNetProfitCents", 0) > 19730000:
        forms.add("qbiAboveThreshold")
    if any(lot.get("isQsbs") for lot in r.get("capitalLots", [])):
        forms.add("qsbs")
    if r.get("priorYearItemizedDeductions") and r.get("priorYearItemizedExcessOverStandardCents") and r.get("form1099Gs"):
        forms.add("taxableStateTaxRefundCents")
    if r.get("mfsLivedApartAllYear") and r.get("ssa1099s"):
        forms.add("socialSecurityMfsLivedApart")
    if any(d["box7DistributionCode"] == "1" for d in r.get("form1099Rs", [])):
        forms.add("form5329")
    if r.get("primaryAge", 0) >= 65:
        forms.add("obbbDeductions")
    div = r.get("form1099Divs", [{}])[0]
    gain = IntVal(div.get("box2aCapitalGainDistCents", 0))
    cap = recapture_gain(gain, IntVal(div.get("box2bUnrecap1250GainCents", 0)))
    wages = r.get("w2s", [{}])[0].get("box1WagesCents", 0)
    high = r.get("w2s", [{}])[0].get("box1WagesCents", 0) > 10000000
    return dict(
        forms=sorted(forms),
        penalty=r.get("form1099Rs", [{}])[0].get("box1GrossDistributionCents", 0) // 10,
        amtIncome=r["isoBargainElementCents"] - r.get("qualifiedDisasterLossCents", 0) if "isoBargainElementCents" in r else None,
        carry=0,
        ss=(15 if high else 100) if "scheduleR" in r else None,
        recapture=simplify(cap).as_long() or None,
        preferential=is_true(simplify(And(gain > 0, wages + gain > STANDARD_DEDUCTION[2025, "single"]))),
        spouseWages=0 if r.get("qualifyingSurvivingSpouse") else None,
        above=True if "qbiTrades" in r else None,
        activity=True if "hasScheduleCActivity" in forms else None,
        apart=True if r.get("mfsLivedApartAllYear") else None,
    )


def settlement_cases():
    wage = dict(id="w", employer="Synthetic", owner="primary", box2FedWithheldCents=0)
    interest = dict(id="i", payer="Synthetic", box1InterestCents=14)
    return [
        dict(kind=kind, input={"taxYear": 2025, "filingStatus": "single", **r})
        for kind, r in [
            (
                "floor",
                dict(
                    taxYear=2026,
                    w2s=[dict(wage, box1WagesCents=1610100)],
                    qbiTrades=[dict(qbiCents=200000, materialParticipation=True)],
                    isoBargainElementCents=1,
                ),
            ),
            (
                "section68",
                dict(
                    taxYear=2026,
                    w2s=[dict(wage, box1WagesCents=90000000)],
                    scheduleA=dict(mortgageInterestCents=2000000),
                    isoBargainElementCents=1,
                ),
            ),
            (
                "foreign",
                dict(
                    foreignPassiveIncomeCents=1000000,
                    form1099Ints=[dict(interest, box1InterestCents=1000000, box6ForeignTaxPaidCents=50000)],
                    investmentInterestExpenseCents=500000,
                    scheduleA=dict(mortgageInterestCents=2000000),
                ),
            ),
            (
                "foreignAmt",
                dict(
                    w2s=[dict(wage, box1WagesCents=9000000)],
                    foreignPassiveIncomeCents=1000000,
                    form1099Ints=[dict(interest, box1InterestCents=1000000, box6ForeignTaxPaidCents=200000)],
                    scheduleA=dict(mortgageInterestCents=2000000),
                    isoBargainElementCents=5000000,
                ),
            ),
            (
                "averaging",
                dict(w2s=[dict(wage, box1WagesCents=12000000)], scheduleJ=dict(electedFarmIncomeCents=6000000), isoBargainElementCents=10000000),
            ),
            (
                "elderly",
                dict(taxYear=2024, w2s=[dict(wage, box1WagesCents=1700000)], primaryAge=68, scheduleR={}, priorYearAmtCreditCents=100000),
            ),
            ("pass", dict(scheduleK1s=[dict(id="k", entityName="Synthetic", form="1065", owner="primary", ordinaryBusinessCents=0)])),
            (
                "child",
                dict(
                    isoBargainElementCents=1,
                    form8615=dict(childSubjectToKiddieTax=True),
                    form1099Ints=[dict(interest, box1InterestCents=3000000)],
                ),
            ),
            ("lump", dict(isoBargainElementCents=1, itemizedDeductionsCents=2000000)),
            ("drilling", dict(oilGasBreaks=dict(properties=[dict(propertyName="Synthetic", intangibleDrillingCostsCents=1000000)]))),
            ("emptyWell", dict(oilGasBreaks=dict(properties=[dict(propertyName="Synthetic")]))),
            ("standard", dict(w2s=[dict(wage, box1WagesCents=24000000)], form1099Ints=[interest])),
            ("itemized", dict(w2s=[dict(wage, box1WagesCents=24000000)], form1099Ints=[interest], itemizedDeductionsCents=2000000)),
            (
                "moForeignTax",
                dict(
                    state="MO",
                    w2s=[dict(wage, box1WagesCents=4400000)],
                    form1099Divs=[
                        dict(id="d", payer="Synthetic", box1aOrdinaryDividendsCents=100000, box7ForeignTaxPaidCents=30000)
                    ],
                ),
            ),
        ]
    ]


def settlement_expected(c):
    r = c["input"]
    kind = c["kind"]
    if kind == "floor":
        deduction = STANDARD_DEDUCTION[2026, "single"]
        signed = before_floor(IntVal(r["w2s"][0]["box1WagesCents"]), deduction, IntVal(40000))
        value = simplify(signed + deduction + r["isoBargainElementCents"]).as_long()
    elif kind == "section68":
        value = r["w2s"][0]["box1WagesCents"] - r["scheduleA"]["mortgageInterestCents"] + r["isoBargainElementCents"]
    elif kind == "foreign":
        value = True
    elif kind == "foreignAmt":
        gross = r["w2s"][0]["box1WagesCents"] + r["form1099Ints"][0]["box1InterestCents"]
        mortgage = r["scheduleA"]["mortgageInterestCents"]
        amti = gross - mortgage + r["isoBargainElementCents"]
        tmt = (amti - 8810000) * 26 // 100
        amt_gross = gross + r["isoBargainElementCents"]
        line4a = (mortgage * r["foreignPassiveIncomeCents"] + amt_gross // 2) // amt_gross
        net_foreign = r["foreignPassiveIncomeCents"] - line4a
        value = (tmt * net_foreign + amti // 2) // amti
    elif kind == "averaging":
        regular = schedule_tax(12000000 - STANDARD_DEDUCTION[2025, "single"], 2025, "single", "cents")
        value = (22000000 - 8810000) * 26 // 100 - regular
    elif kind == "elderly":
        regular = (1700000 - 1655000) // 10
        credit = (500000 - (1700000 - 750000) // 2) * 15 // 100
        value = regular - credit
    elif kind == "pass":
        value = 0
    elif kind == "child":
        value = 955000
    elif kind == "lump":
        value = r["isoBargainElementCents"] - r["itemizedDeductionsCents"]
    elif kind in ("drilling", "emptyWell"):
        value = r["oilGasBreaks"]["properties"][0].get("intangibleDrillingCostsCents", 0) * 9 // 10
    elif kind == "moForeignTax":
        regular = schedule_tax(4500000 - STANDARD_DEDUCTION[2025, "single"], 2025, "single", "cents")
        value = (regular * 25 + 50) // 100
    else:
        value = (r["form1099Ints"][0]["box1InterestCents"] * 38 + 500) // 1000
    return dict(value=value, stacking=None)
