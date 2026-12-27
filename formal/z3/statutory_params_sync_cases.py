"""Every year, filing status and surviving-spouse row of the federal limits, plus synthetic document-owner mixes."""

from __future__ import annotations

from itertools import product

YEARS = (2022, 2023, 2024, 2025, 2026)
STATUSES = ("single", "mfj", "mfs", "hoh")
RETURN_KEYS = ["taxYear", "filingStatus", "isQualifyingSurvivingSpouse", "includesSpouseWages", "allowsSpouseHsaCoverage"]
STATUS_KEYS = [
    "capitalLossDeductionLimitCents", "niitThresholdCents", "additionalMedicareThresholdCents", "directForeignTaxCreditCapCents",
    "dependentCreditsPhaseoutThresholdCents", "form2210HighIncomeAgiThresholdCents", "mortgageDebtLimitCents", "mortgageGrandfatheredDebtLimitCents",
    "homeSaleExclusionMaxCents", "homeSaleExclusionSingleCapCents", "homeSaleExclusionJointCapCents", "homeSaleExclusionSurvivingSpouseEligible",
    "form8396HighRateCapCents", "passiveRentalAllowance", "scheduleR",
]
FLAG_KEYS = ["spouseItemizingForcesItemized", "spouseClaimableLimitsStandard", "amtSeparateReturnAdjustment"]
SHARED_KEYS = [
    "niitRate", "employeeOasdiRate", "employeeMedicareRate", "additionalMedicareRate", "additionalMedicareWithholdingThresholdCents",
    "dependentStandardDeduction", "dependentCredits",
]
YEAR_KEYS = ["excessBusinessLossThresholdCents", "qbiThresholdCents", "qbiPhaseInRangeCents", "form2441", "obbbDeductions"]
OWNED_LISTS = ("w2s", "form1099Ints", "form1099Divs", "form1099Gs", "form1099Ks", "form1099Qs", "formW2Gs", "form1098Es", "capitalLots", "k1s")


def params_rows():
    federal = [*STATUS_KEYS, *FLAG_KEYS, *SHARED_KEYS, *YEAR_KEYS]
    shared = {"kind": "returnParams", "returnKeys": RETURN_KEYS, "federalKeys": federal}
    rows = [{**shared, "year": year, "status": status} for year in YEARS for status in STATUSES]
    rows += [{**shared, "year": year, "status": status, "surviving": surviving} for year in YEARS for status in STATUSES for surviving in (True, False)]
    rows += [{"kind": "statusTable", "status": status, "keys": STATUS_KEYS} for status in ("single", "mfj", "hoh", "mfs")]
    rows += [{"kind": "yearTable", "year": year, "keys": SHARED_KEYS, "statuses": list(STATUSES)} for year in YEARS]
    rows += [{"kind": "childTax", "year": year} for year in YEARS] + [{"kind": "years", "scale": scale} for scale in (1, 7)]
    return rows + [{"kind": "nonJoint", "status": status, "surviving": surviving} for status in STATUSES for surviving in (status == "mfj", False)]


def misc_forms():
    boxes = [
        {}, {"subjectToSeTax": True}, {"subjectToSeTax": False}, {"box5FishingBoatProceedsCents": 1}, {"box5FishingBoatProceedsCents": 0},
        {"box6MedicalHealthCarePaymentsCents": 1}, {"box6MedicalHealthCarePaymentsCents": 0, "box6SubjectToSeTax": True},
        {"box6MedicalHealthCarePaymentsCents": 1, "box6SubjectToSeTax": True}, {"box6MedicalHealthCarePaymentsCents": 900, "box6SubjectToSeTax": False},
        {"subjectToSeTax": True, "box6MedicalHealthCarePaymentsCents": 900, "box6SubjectToSeTax": False},
        {"subjectToSeTax": False, "box5FishingBoatProceedsCents": 5, "box6SubjectToSeTax": False},
    ]
    return [{**box, **owner} for box, owner in product(boxes, ({}, {"owner": "primary"}, {"owner": "spouse"}))]


def household(schedule_c_owner, *, loan=None, k1s=True):
    owners = ({"owner": "primary"}, {"owner": "spouse"}, {})
    lists = {name: [{"id": f"{name}-{index}", **owner} for index, owner in enumerate(owners)] for name in OWNED_LISTS if k1s or name != "k1s"}
    given = {
        "scheduleCOwner": schedule_c_owner, "agiCents": 1_234, **lists,
        "form1099Miscs": [{"id": f"misc-{index}", **form} for index, form in enumerate(misc_forms())],
    }
    return given if loan is None else {**given, "studentLoanInterest": loan}


def owner_rows():
    loans = [
        None, {"interestPaidCents": 900, "spouseInterestPaidCents": 700, "disqualified": False},
        *[{"owner": owner, "interestPaidCents": 900, "spouseInterestPaidCents": 700, "disqualified": True} for owner in ("primary", "spouse")],
    ]
    rows = [{"kind": "miscOwner", "form": form, "scheduleCOwner": owner} for form in misc_forms() for owner in ("primary", "spouse")]
    return rows + [
        {"kind": "primaryOnly", "input": household(owner, loan=loan, k1s=k1s)} for owner in ("primary", "spouse") for loan in loans for k1s in (True, False)
    ]


def statutory_params_sync_cases() -> list[dict]:
    warnings = [
        dict(kind="w2Warning", year=2025, status="mfs", mode="cents", owners=[*prefix, "primary", "spouse"], offender=len(prefix))
        for prefix in ([], ["spouse"], ["primary"], ["spouse", "primary", "spouse"])
    ]
    return [*params_rows(), *owner_rows(), *warnings]
