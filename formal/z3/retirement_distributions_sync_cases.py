"""Certified replay rows for Form 8606 pro-rata, QCD, early-distribution, and public-safety retirement distributions."""

from __future__ import annotations

from common import ROUNDING_MODES

CODES = ("1", "2", "3", "4", "7", "8", "B", "G", "H", "J", "N", "P", "Q", "R", "S", "T", "1P", "8J", "1B")


def _form(gross: int, code: str = "7", **extra) -> dict:
    return {
        "id": f"r{gross}-{code}", "payer": "Synthetic", "box1GrossDistributionCents": gross, "box2bTaxableAmountNotDetermined": False, "box4FedWithheldCents": 0,
        "box7DistributionCode": code, "iraSepSimple": False, "isRothConversion": False, "earlyDistributionException": False, **extra,
    }


def _ira(gross: int, code: str = "7", **extra) -> dict:
    return _form(gross, code, iraSepSimple=True, **extra)


def _conversion(gross: int, **extra) -> dict:
    return _form(gross, "2", isRothConversion=True, **extra)


def _basis(nondeductible: int = 0, prior: int = 0, year_end: int = 0, distributions: int = 0, conversion: int = 0) -> dict:
    return {
        "nondeductibleBasisCents": nondeductible, "priorBasisCents": prior, "yearEndTraditionalIraValueCents": year_end,
        "traditionalIraDistributionsCents": distributions, "rothConversionCents": conversion,
    }


def _direct_rows(mode: str) -> list[dict]:
    entries = [
        (_basis(), 0), (_basis(700_000, 0, 0, 0, 700_000), 0), (_basis(700_000, 100_050, 5_000_050, 400_050, 700_000), 0), (_basis(700_000, 100_000, 5_000_000, 400_000), 650_000),
        (_basis(100_000, 0, 0, 0, 0), 0), (_basis(100_000, 0, 0, 1, 0), 0), (_basis(0, 1, 0, 0, 1), 0), (_basis(0, 0, 100, 100, 100), 0), (_basis(100, 0, 0, 0, 0), 100),
        (_basis(900_000, 0, 0, 300_000, 200_000), 0), (_basis(150, 0, 0, 150, 150), 0), (_basis(50, 0, 50, 50, 50), 0), (_basis(500, 0, 0, 500, 500), 0), (_basis(1, 0, 0, 1, 1), 0),
    ]
    rows = [{"kind": "form8606", "input": entry, "reported": reported, "mode": mode} for entry, reported in entries]
    return rows + [{**rows[2], "donated": donated} for donated in (0, 100, 150_050, 400_050, 900_000)]


def _return_rows(mode: str) -> list[dict]:
    def row(forms: list[dict], entry: dict | None = None, **options) -> dict:
        return {"kind": "return", "forms": forms, "mode": mode, **({"form8606": entry} if entry else {}), **({"options": options} if options else {})}

    basis = _basis(200_000, 100_050, 3_000_050, 0, 0)
    rows = [row([]), row([], basis)]
    rows += [row([maker(1_000_050, code, **extra)], entry) for code in CODES for maker in (_form, _ira) for extra in ({}, {"box2aTaxableAmountCents": 400_050}) for entry in (None, basis)]
    mixed = [_ira(400_050, "1"), _ira(300_000, "S"), _ira(200_000, "7"), _form(500_050, "1"), _form(90_000, "S"), _ira(60_050, "J"), _ira(70_000, "4"), _conversion(250_050)]
    spouse = [{**form, "owner": "spouse", "id": f"s{index}", "box1GrossDistributionCents": form["box1GrossDistributionCents"] + 30_010, "box4FedWithheldCents": 1_003} for index, form in enumerate(mixed)]
    for entry in (None, basis, _basis(200_000, 0, 0, 800_000), _basis(0, 0, 0, 5_000_000), _basis(9_000_000, 0, 100, 100, 100), _basis(200_000, 0, 1_000_000, 100, 400_000)):
        for options in ({}, {"primaryAge": 60}, {"primaryAge": 61}, {"primaryQcdExcludedCents": 150_050}, {"primaryQcdExcludedCents": 950_000}, {"primaryQcdExcludedCents": 90_000_000}):
            rows.append(row(mixed, entry, **options))
        partner = {"spouseForm8606": entry} if entry else {}
        rows += [row([*mixed, *spouse], basis, includesSpouseWages=joint, spouseQcdExcludedCents=donated, primaryQcdExcludedCents=70_000, spouseAge=age, **partner) for joint in (True, False) for donated, age in ((0, 40), (150_050, 61), (90_000_000, 60))]
    rows += [row(spouse, None, includesSpouseWages=True), row(spouse[:3], None, includesSpouseWages=True), row(spouse[:3], None), row(spouse, None, spouseQcdExcludedCents=100_000)]
    rows += [row([_ira(100_000, "7", rolloverCents=rolled, box2aTaxableAmountCents=taxed, box2bTaxableAmountNotDetermined=unknown)], basis) for rolled in (0, 60_000, 99_999, 100_000, 200_000) for taxed in (0, 1, 39_999, 40_000, 99_999, 100_000) for unknown in (False, True)]
    rows += [row([_ira(100_000, "1", rolloverCents=rolled)], entry) for rolled in (99_999, 99_900, 100_000) for entry in (None, basis)]
    rows += [row([_form(500_000, "B", recipientUnderAge59Half=young, earlyDistributionException=exempt)]) for young in (True, False) for exempt in (True, False)]
    rows += [row([_ira(gross, "7"), _conversion(reported)], _basis(1_000, 0, year_end, entered, converted)) for gross, entered in ((500_000, 500_000), (500_001, 500_000), (500_000, 500_001)) for reported, converted in ((200_000, 200_000), (200_000, 200_100), (200_100, 200_000)) for year_end in (0, 100)]
    rows += [row([_ira(100_000, "7"), _conversion(100_000)], _basis(50_000, 0, 0, 0, converted)) for converted in (0, 1, 2)]
    rows += [row([_ira(gross, "8")], entry) for gross in (0, 1) for entry in (None, basis)]
    officer = {"retiredPublicSafetyOfficer": True, "publicSafetyHealthInsurancePremiumsCents": 250_050}
    officers = [_form(900_000, "7", **officer), _form(100_050, "7", **officer), _form(800_000, "7", owner="spouse", **officer), _form(700_000)]
    rows += [row(officers, None, includesSpouseWages=joint) for joint in (True, False)] + [row([_ira(100_000, "7", **officer)], _basis(50_000, 0, 0))]
    off_plan = [_ira(500_000, "7", **officer), _form(400_000, "S", **officer), _conversion(300_000, **officer), _ira(200_000, "7", owner="spouse", **officer)]
    rows += [row(forms, None, includesSpouseWages=joint) for forms in (off_plan, [*off_plan, *officers]) for joint in (True, False)]
    rows += [row([_form(500_000, "7", owner=owner, **officer) for owner in owners], None, includesSpouseWages=True) for owners in (("primary", "primary"), ("primary", "spouse"))]
    rows += [row([_conversion(1_000)], _basis(basis_cents, 0, year_end)) for basis_cents in (0, 999, 1_000, 5_000) for year_end in (0, 1, 100)]
    rows += [row([_conversion(1_000, owner="spouse")], None, includesSpouseWages=True, spouseForm8606=_basis(basis_cents, 0, year_end)) for basis_cents in (0, 999, 1_000, 5_000) for year_end in (0, 1, 100)]
    rows += [row([_form(gross, code)]) for gross in (1, 4, 5, 6, 100, 499, 500, 1_000) for code in ("1", "S")]
    rows += [row([_ira(gross, code)], _basis()) for gross in (1, 4, 5, 6, 100) for code in ("1", "S")]
    rows += [
        {"kind": "warningReadiness", "forms": [form], "mode": mode, **({"options": {"includesSpouseWages": joint}} if joint else {})}
        for code in ("J", "T", "Q", "8J", "J8", "JP", "JT", "T8")
        for gross in (0, 250_000)
        for extra in ({}, {"box2aTaxableAmountCents": 0}, {"box2aTaxableAmountCents": 50_000})
        for owner, joint in (("primary", False), ("spouse", True), ("spouse", False))
        for form in (_form(gross, code, owner=owner, **extra),)
    ]
    return rows


def retirement_distributions_sync_cases() -> list[dict]:
    forms = [maker(100, code) for code in CODES for maker in (_form, _ira)] + [_conversion(100), _ira(100, "7", isRothConversion=True)]
    rows = [{"kind": "covered", "forms": forms}]
    for mode in ROUNDING_MODES:
        rows += [*_direct_rows(mode), *_return_rows(mode)]
    return rows
