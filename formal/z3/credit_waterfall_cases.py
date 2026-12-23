"""Additional ten-stage credit waterfall replay fixtures and witness assertions."""

from __future__ import annotations

from common import CheckError


def extra_credit_waterfall_cases(row: dict, year: int, status: str) -> list[dict]:
    """Build Schedule R and Form 5695 Parts I/II waterfall replay fixtures."""
    out: list[dict] = []

    # Form 5695 Part II (active 2023-2025, zero in 2022 & 2026) and Part I
    # (new property active 2022-2025, prior-year carryforward active across
    # all years including 2026) competing inside the ten-stage waterfall.
    out.append({
        **row,
        "primaryWages": 10_000_000,
        "spouseWages": 2_000_000 if status == "mfj" else 0,
        "isoBargainElementCents": 0,
        "priorYearAmtCreditCents": 200_000,
        "dependentCareExpensesCents": 100_000,
        "educationStudents": [
            {"id": "cw-5695-s1", "creditType": "llc", "qualifiedExpensesCents": 500_000, "meetsAotcEligibility": True},
        ],
        "saversContributionsCents": 0,
        "dependentOthers": 1,
        "mortgageInterestPaidCents": 200_000,
        "certificateCreditRatePercent": 20,
        "adoptionCarryforwards": [
            {"originYear": year - 1, "amountCents": 100_000, "fromPriorJointReturn": True},
        ],
        "form5695": {
            "insulationAndAirSealingCostCents": 300_000,
            "heatPumpCostCents": 400_000,
            "solarElectricCostCents": 500_000,
            "priorYearCarryforwardCents": 120_000,
        },
        "form5695WaterfallWitness": True,
    })

    # Dedicated low-AGI elderly Schedule R fixture (age >= 65, MFS livedApartAllYear)
    # with ISO AMT providing tax liability so Schedule R is strictly positive ahead
    # of Saver's Credit.
    low_wages = 800_000 if status == "mfs" else 1_200_000
    out.append({
        **row,
        "primaryAge": 67,
        "primaryWages": low_wages,
        "spouseWages": 0,
        "isoBargainElementCents": 20_000_000,
        "priorYearAmtCreditCents": 0,
        "dependentCareExpensesCents": 0,
        "educationStudents": [],
        "scheduleR": {"livedApartAllYear": status == "mfs"},
        "saversContributionsCents": 200_000,
        "dependentOthers": 0,
        "adoptionCarryforwards": [],
        "scheduleRWaterfallWitness": True,
    })
    return out


def assert_credit_waterfall_witnesses(cases: list[dict], actual: list[dict], expected: list[dict]) -> None:
    """Assert nonzero Schedule R, Form 5695 Part II year bounds, and Part I carryforward."""
    sched_r_rows = 0
    f5695_part2_active = 0
    f5695_part2_inactive = 0
    f5695_part1_active = 0
    f5695_part1_2026_cf = 0

    for case, got, want in zip(cases, actual, expected, strict=True):
        if case.get("scheduleRWaterfallWitness"):
            sched_r_rows += 1
            if got != want or got["scheduleRCreditCents"] <= 0 or got["saversCreditCents"] <= 0:
                raise CheckError(
                    5,
                    f"creditWaterfall Schedule R witness mismatch {case}: engine {got} model {want}",
                )
        if case.get("form5695WaterfallWitness"):
            if got != want:
                raise CheckError(
                    5,
                    f"creditWaterfall Form 5695 witness mismatch {case}: engine {got} model {want}",
                )
            year = case["year"]
            if 2023 <= year <= 2025:
                f5695_part2_active += 1
                if got["form5695PartIICreditCents"] <= 0:
                    raise CheckError(5, f"creditWaterfall Form 5695 Part II should be > 0 in {year}: {got}")
            else:
                f5695_part2_inactive += 1
                if got["form5695PartIICreditCents"] != 0:
                    raise CheckError(5, f"creditWaterfall Form 5695 Part II should be 0 in {year}: {got}")
            if year <= 2025:
                f5695_part1_active += 1
                if got["form5695PartICreditCents"] <= 120_000:
                    raise CheckError(5, f"creditWaterfall Form 5695 Part I should include new property + carryforward in {year}: {got}")
            else:
                f5695_part1_2026_cf += 1
                if got["form5695PartICreditCents"] != 120_000:
                    raise CheckError(5, f"creditWaterfall Form 5695 Part I 2026 carryforward witness failed: {got}")

    if not all((sched_r_rows, f5695_part2_active, f5695_part2_inactive, f5695_part1_active, f5695_part1_2026_cf)):
        raise CheckError(
            5,
            "creditWaterfall ten-stage witness fixtures missing: "
            f"sched_r={sched_r_rows} p2_active={f5695_part2_active} p2_inactive={f5695_part2_inactive} "
            f"p1_active={f5695_part1_active} p1_2026_cf={f5695_part1_2026_cf}",
        )
