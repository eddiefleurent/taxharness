"""Replay case fixtures for src/tax/carryover-ledger.ts."""

from __future__ import annotations

ALL_CARRY_KINDS = (
    "shortTerm", "longTerm", "qbi", "nol", "sstb", "amt", "ira", "spouseIra",
    "charityCash", "charityNonCash", "charityConservation",
    "ftcPassive", "ftcGeneral", "ftcForeignBranch",
    "passive", "depreciation", "section179", "installment", "wash", "basis", "at_risk",
    "investmentInterest", "mortgageCredit", "adoptionCredit",
    "homeOfficeOperating", "homeOfficeDepreciation",
    "cleanEnergyCredit", "form2555HousingDeduction", "depletion",
)


def _base_result(year: int = 2024, status: str = "single", **fed_overrides) -> dict:
    fed = dict(
        taxYear=year,
        totalTaxCents=500_000,
        agiCents=5_000_000,
        scheduleD=dict(shortTermCapitalLossCarryforwardCents=0, longTermCapitalLossCarryforwardCents=0),
        qbiLossCarryforwardOutCents=0,
        qbiSstbLossCarryforwardOutCents=0,
        amtCreditCarryforwardOutCents=0,
        passiveLossDisallowedCents=0,
    )
    fed.update(fed_overrides)
    return dict(filingStatus=status, federal=fed, invariants=[], warnings=[])


def carryover_ledger_sync_cases() -> list[dict]:
    cases: list[dict] = []
    cases.append(dict(kind="totals", entries=[]))
    cases.append(dict(
        kind="totals",
        entries=[
            dict(kind=k, amountCents=(i + 1) * 100, provenance="calculated")
            for i, k in enumerate(ALL_CARRY_KINDS)
        ] + [dict(kind="shortTerm", amountCents=55, provenance="calculated")],
    ))

    # Guard errors
    cases.append(dict(kind="rollForward", input=dict(taxYear=2024, filingStatus="single"), result=_base_result(year=2023)))
    cases.append(dict(kind="rollForward", input=dict(taxYear=2024, filingStatus="single"), result=_base_result(status="mfj")))
    cases.append(dict(kind="rollForward", input=dict(taxYear=2024, filingStatus="single"), result={**_base_result(), "invariants": ["bad"]}))

    # Clean calculated roll-forward with prior calculated ledger, NOL, Form 8606, Form 8801, negative totalTax
    cases.append(dict(
        kind="rollForward",
        input=dict(
            taxYear=2024,
            filingStatus="mfj",
            carryoverLedger=dict(version=1, sourceYear=2023, provenance="calculated", entries=[], expectedDocuments=[], warnings=[]),
        ),
        result={
            **_base_result(
                year=2024,
                status="mfj",
                totalTaxCents=-50_000,
                scheduleD=dict(shortTermCapitalLossCarryforwardCents=10_000, longTermCapitalLossCarryforwardCents=20_000),
                qbiLossCarryforwardOutCents=30_000,
                qbiSstbLossCarryforwardOutCents=40_000,
                form8801=dict(nextYearCreditAvailableCents=50_000),
                nolCarryforward=dict(carryforwardOutCents=60_000, pre2018CarryforwardOutCents=25_000, post2017CarryforwardOutCents=35_000),
                form8606=dict(remainingBasisCarryforwardCents=70_000),
                spouseForm8606=dict(remainingBasisCarryforwardCents=80_000),
            ),
            "warnings": [dict(code="TEST", message="warn")],
        },
    ))

    # Activities (Form 8582) + aggregate passive fallback
    cases.append(dict(
        kind="rollForward",
        input=dict(
            taxYear=2024,
            filingStatus="single",
            passiveActivities=[dict(id="pa1", name="PA1", activityKind="rental", currentIncomeOrLossCents=0, priorSuspendedLossCents=0, activeRentalParticipation=False)],
            scheduleEProperties=[dict(id="se1", name="Rental 1", address="1 Main", propertyType="1", isRoyalty=False, activeRentalParticipation=True)],
            k1s=[dict(id="k1a", entityName="K1 A", entityType="P")],
            scheduleK1s=[dict(id="sk1", entityName="SK1", form="1065", ein="12-3456789", materialParticipation=False)],
        ),
        result=_base_result(
            form8582=dict(
                activities=[
                    dict(disallowedCarryforwardOutCents=11_000),
                    dict(sourceKind="schedule_e_property", sourceIndex=0, disallowedCarryforwardOutCents=22_000),
                    dict(sourceKind="k1", sourceIndex=0, disallowedCarryforwardOutCents=33_000),
                    dict(sourceKind="k1", sourceIndex=1, disallowedCarryforwardOutCents=0),
                ],
            ),
        ),
    ))
    cases.append(dict(
        kind="rollForward",
        input=dict(taxYear=2024, filingStatus="single", priorForeignBranchTaxCreditCarryforwardCents=4_000),
        result=_base_result(passiveLossDisallowedCents=99_000),
    ))

    # Foreign tax credit vintages: expiry (10 vs 11 yrs), carryback, undated, prior fallback
    cases.append(dict(
        kind="rollForward",
        input=dict(
            taxYear=2024,
            filingStatus="single",
            priorForeignTaxCreditCarryforwardCents=5_000,
            foreignTaxCreditVintages=[dict(basket="foreign_branch", taxYear=2022, amountCents=3_000)],
        ),
        result=_base_result(
            form1116=dict(
                carryforwardOutCents=8_000,
                foreignTaxPaidCents=6_000,
                allowedCreditCents=4_000,
                generalCarryback=dict(carrybackCents=500),
            ),
            form1116General=dict(
                carryforwardOutCents=9_000,
                foreignTaxPaidCents=9_000,
                allowedCreditCents=0,
                generalCarryback=dict(carrybackCents=1_000),
                vintages=dict(
                    remainingVintages=[
                        dict(basket="general", taxYear=2014, amountCents=1_000),
                        dict(basket="general", taxYear=2015, amountCents=2_000),
                        dict(basket="general", taxYear=2024, amountCents=3_000),
                        dict(basket="general", taxYear=2024, amountCents=500),
                    ],
                ),
            ),
        ),
    ))

    # Prior charitable carryovers (5yr / 15yr boundaries), prior wash/undated FTC, current Schedule A, wash rollover + chains
    cases.append(dict(
        kind="rollForward",
        input=dict(
            taxYear=2024,
            filingStatus="single",
            carryoverLedger=dict(
                version=1,
                sourceYear=2023,
                provenance="user_attested",
                entries=[
                    dict(kind="charityCash", originYear=2019, amountCents=100, provenance="calculated"),
                    dict(kind="charityNonCash", originYear=2020, amountCents=200, provenance="calculated"),
                    dict(kind="charityConservation", originYear=2009, amountCents=300, provenance="calculated"),
                    dict(kind="charityConservation", originYear=2010, amountCents=400, provenance="calculated"),
                    dict(
                        kind="wash",
                        amountCents=500,
                        wash=dict(acquisitionId="pa1", lossLotId="pl1", securityKey="AAPL", microShares=1_000_000, tackedAcquiredDate="2023-01-02"),
                        provenance="calculated",
                    ),
                    dict(kind="ftcPassive", amountCents=600, provenance="user_attested"),
                ],
                expectedDocuments=[],
                warnings=["Prior warning"],
            ),
        ),
        result=_base_result(
            scheduleA=dict(
                charitableCashCarryoverOutCents=1_000,
                charitableNonCashCarryoverOutCents=2_000,
                charitableConservationCarryoverOutCents=3_000,
            ),
        ),
    ))
    cases.append(dict(
        kind="rollForward",
        input=dict(taxYear=2024, filingStatus="single"),
        result=_base_result(
            scheduleD=dict(
                shortTermCapitalLossCarryforwardCents=0,
                longTermCapitalLossCarryforwardCents=0,
                washSaleRollover=dict(
                    remaining=[
                        dict(acquisitionId="a1", lossLotId="l1", securityKey="MSFT", microShares=1_000_000, tackedAcquiredDate="2023-02-01", basisAdjustmentCents=1_500, originYear=2023),
                        dict(acquisitionId="a2", lossLotId="l2", securityKey="GOOG", microShares=2_000_000, tackedAcquiredDate="2024-03-01", basisAdjustmentCents=2_500),
                    ],
                    held=[dict(reason="broker_adjusted")],
                ),
            ),
        ),
    ))

    # Form 4562 (with input assets, asset mismatch error, and section179-only) + Form 6252 (open vs paid off)
    asset_in = dict(
        id="as1",
        description="Laptop",
        owner="primary",
        placedInServiceYear=2024,
        costBasisCents=100_000,
        businessUsePercent=100,
        recoveryPeriodYears=5,
        method="200DB",
        convention="HY",
        section179ElectedCents=20_000,
        bonusEligible=True,
    )
    cases.append(dict(
        kind="rollForward",
        input=dict(
            taxYear=2024,
            filingStatus="single",
            form4562=dict(assets=[asset_in], includeW2WagesInSection179Limit=True),
            form6252=dict(
                description="Land",
                dateSold="2024-06-01",
                isYearOfSale=True,
                sellingPriceCents=1_000_000,
                adjustedBasisCents=400_000,
                paymentsReceivedCurrentYearCents=200_000,
                priorYearPaymentsReceivedCents=0,
            ),
        ),
        result=_base_result(
            form4562=dict(
                section179CarryforwardOutCents=5_000,
                assets=[dict(
                    owner="primary",
                    placedInServiceYear=2024,
                    method="200DB",
                    convention="HY",
                    depreciableBasisCents=100_000,
                    macrsBasisCents=80_000,
                    remainingBasisCents=64_000,
                )],
            ),
            form6252=dict(
                remainingDeferredGainCents=480_000,
                priorYearPaymentsReceivedCents=0,
                currentYearTotalPaymentsCents=200_000,
                contractPriceCents=1_000_000,
            ),
        ),
    ))
    cases.append(dict(
        kind="rollForward",
        input=dict(taxYear=2024, filingStatus="single", form4562=dict(assets=[], includeW2WagesInSection179Limit=True)),
        result=_base_result(form4562=dict(section179CarryforwardOutCents=0, assets=[dict(owner="primary", placedInServiceYear=2024, method="200DB", convention="HY", depreciableBasisCents=100, macrsBasisCents=100, remainingBasisCents=100)])),
    ))
    cases.append(dict(
        kind="rollForward",
        input=dict(
            taxYear=2024,
            filingStatus="single",
            form6252=dict(
                description="Paid Land",
                dateSold="2023-06-01",
                isYearOfSale=False,
                sellingPriceCents=100_000,
                adjustedBasisCents=40_000,
                paymentsReceivedCurrentYearCents=50_000,
                priorYearPaymentsReceivedCents=50_000,
            ),
        ),
        result=_base_result(
            form4562=dict(section179CarryforwardOutCents=7_500, assets=[]),
            form6252=dict(
                remainingDeferredGainCents=0,
                priorYearPaymentsReceivedCents=50_000,
                currentYearTotalPaymentsCents=50_000,
                contractPriceCents=100_000,
            ),
        ),
    ))
    # Boundary & branch-kill cases: 0/1-cent amounts, k1Offset+i with i=1, rentalUseNextYear, wash with rollover, dated FTC prior, form6252 remainingDeferredGain=0 & paid<contract, engine_computed prior + user_attested entry
    cases.append(dict(
        kind="rollForward",
        input=dict(
            taxYear=2024,
            filingStatus="single",
            passiveActivities=[dict(id="pa0", name="Zero PA", activityKind="rental", currentIncomeOrLossCents=0, priorSuspendedLossCents=0, activeRentalParticipation=False)],
            scheduleEProperties=[
                dict(
                    id="se0",
                    name="Zero Prop",
                    address="2 Main",
                    propertyType="1",
                    isRoyalty=False,
                    activeRentalParticipation=True,
                    personalUseDays=20,
                    fairRentalDays=100,
                ),
            ],
            k1s=[
                dict(id="k1-0", entityName="K1-0", entityType="P"),
                dict(id="k1-1", entityName="K1-1", entityType="P"),
            ],
            scheduleK1s=[
                dict(id="sk-0", entityName="SK-0", form="1065", ein="12-3456789", materialParticipation=False),
                dict(id="sk-1", entityName="SK-1", form="1065", ein="12-3456780", materialParticipation=False),
            ],
            priorForeignTaxCreditCarryforwardCents=1,
            carryoverLedger=dict(
                version=1,
                sourceYear=2023,
                provenance="calculated",
                entries=[
                    dict(kind="wash", amountCents=50, wash=dict(acquisitionId="pa1", lossLotId="pl1", securityKey="AAPL", microShares=1_000_000, tackedAcquiredDate="2023-01-02"), provenance="calculated"),
                    dict(kind="ftcPassive", originYear=2023, amountCents=100, provenance="calculated"),
                    dict(kind="ftcGeneral", amountCents=25, provenance="user_attested"),
                ],
                expectedDocuments=[],
                warnings=["attested"],
            ),
            form6252=dict(
                description="Partial Land",
                dateSold="2023-06-01",
                isYearOfSale=False,
                sellingPriceCents=100_000,
                adjustedBasisCents=100_000,
                paymentsReceivedCurrentYearCents=20_000,
                priorYearPaymentsReceivedCents=20_000,
            ),
        ),
        result=_base_result(
            scheduleD=dict(
                shortTermCapitalLossCarryforwardCents=1,
                longTermCapitalLossCarryforwardCents=0,
                washSaleRollover=dict(remaining=[], held=[], warnings=[]),
            ),
            nolCarryforward=dict(carryforwardOutCents=1, pre2018CarryforwardOutCents=0, post2017CarryforwardOutCents=1),
            form4562=dict(section179CarryforwardOutCents=1, assets=[]),
            form6252=dict(
                remainingDeferredGainCents=0,
                priorYearPaymentsReceivedCents=20_000,
                currentYearTotalPaymentsCents=20_000,
                contractPriceCents=100_000,
            ),
            form8582=dict(
                activities=[
                    dict(sourceKind="k1", sourceIndex=3, disallowedCarryforwardOutCents=777),
                ],
            ),
            form1116=dict(
                carryforwardOutCents=1,
                foreignTaxPaidCents=1,
                allowedCreditCents=0,
                generalCarryback=dict(carrybackCents=1),
            ),
        ),
    ))
    cases.append(dict(
        kind="rollForward",
        input=dict(
            taxYear=2024,
            filingStatus="single",
            scheduleK1s=[
                dict(id="sk-only", entityName="OnlySK", form="1065", ein="12-3456781", materialParticipation=False),
            ],
        ),
        result=_base_result(
            nolCarryforward=dict(carryforwardOutCents=0, pre2018CarryforwardOutCents=0, post2017CarryforwardOutCents=0),
            form4562=dict(section179CarryforwardOutCents=0, assets=[]),
            form6252=dict(
                remainingDeferredGainCents=100,
                priorYearPaymentsReceivedCents=0,
                currentYearTotalPaymentsCents=0,
                contractPriceCents=100,
            ),
            form8582=dict(
                activities=[dict(sourceKind="k1", sourceIndex=0, disallowedCarryforwardOutCents=333)],
            ),
            form1116=dict(carryforwardOutCents=2, foreignTaxPaidCents=1, allowedCreditCents=0),
        ),
    ))
    cases.append(dict(
        kind="rollForward",
        input=dict(
            taxYear=2023,
            filingStatus="single",
            scheduleEProperties=[dict(id="se-leap", name="Leap Prop", address="3 Main", propertyType="1", isRoyalty=False, activeRentalParticipation=True, fairRentalDays=365, personalUseDays=1)],
        ),
        result=dict(
            filingStatus="single",
            federal=dict(
                taxYear=2023, totalTaxCents=0, agiCents=0,
                scheduleD=dict(shortTermCapitalLossCarryforwardCents=0, longTermCapitalLossCarryforwardCents=0),
                qbiLossCarryforwardOutCents=0, qbiSstbLossCarryforwardOutCents=0, amtCreditCarryforwardOutCents=0, passiveLossDisallowedCents=0,
                form8582=dict(activities=[]),
                form1116=dict(carryforwardOutCents=0, foreignTaxPaidCents=100, allowedCreditCents=100),
            ),
            invariants=[], warnings=[],
        ),
    ))
    return cases
