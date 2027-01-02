"""Form 8606, Form 1099-R, and Form 5329 Part I model, proofs, and certified cases for src/tax/form-8606.ts."""

from __future__ import annotations

from z3 import And, If, Ints, IntVal, Not

from capital_assets_sync_common import bounded
from common import _max0, _min2, concrete_values, expect_counterexample, prove
from form_1099r_facts import parse_box7_codes
from form_8606 import FORM_8606_OUTPUT_KEYS, form_8606_model
from individual_return_sync_common import line, rated
from retirement_distributions_sync_cases import retirement_distributions_sync_cases as retirement_distributions_sync_cases

OUTSIDE_TRADITIONAL_IRA = set("48GHJNPQRT")
NO_PENALTY = set("23478GHNPQR")
NOT_TAXED_BY_DEFAULT = set("GHNQR")
RETURNED_EXCESS = set("8P")
ROTH_IRA = set("JQT")
ROTH_ACCOUNT = set("BJQT")
BLOCKING_RETIREMENT_WARNINGS = frozenset({
    "FORM_8606_PART_III_ROTH_BASIS_REQUIRED",
    "SPOUSE_FORM_1099R_ON_NON_JOINT_RETURN",
    "SPOUSE_FORM_8606_ON_NON_JOINT_RETURN",
})
OFFICER_CAP = 300_000
SPLIT_MUTANTS = ("ignore_taxable_pool", "double_exclusion")


def qcd_split_z3(donated, form_dist, basis, total_ira, separate, mutant: str | None = None) -> tuple:
    """IRC 408(d)(8): a charitable distribution comes first from otherwise taxable Form 8606 money, then from other IRAs."""
    pool = form_dist if mutant == "ignore_taxable_pool" else _min2(form_dist, _max0(total_ira - basis))
    on_form = _min2(donated, pool)
    return pool, on_form, _min2(donated if mutant == "double_exclusion" else _max0(donated - on_form), separate)


def prove_retirement_distributions_sync() -> None:
    donated, form_dist, basis, other_ira, separate = Ints("rd_donated rd_dist rd_basis rd_other rd_separate")
    dom = [bounded(0, 1_000_000_000, donated, form_dist, basis, other_ira, separate)]

    def law(mutant: str | None):
        total = form_dist + other_ira
        pool, on_form, elsewhere = qcd_split_z3(donated, form_dist, basis, total, separate, mutant)
        return And(on_form + elsewhere <= donated, on_form <= form_dist, elsewhere <= separate, on_form <= _max0(total - basis), on_form + elsewhere == If(donated < pool + separate, donated, pool + separate))

    prove("qualified charitable distribution split never exceeds the gift or the taxable IRA pool", [*dom, Not(law(None))])
    for mutant in SPLIT_MUTANTS:
        expect_counterexample(f"qualified charitable distribution split {mutant}", [*dom, Not(law(mutant))])


def _codes(form: dict) -> set[str]:
    return set(parse_box7_codes(form["box7DistributionCode"]))


def _is_roth_ira(form: dict) -> bool:
    return bool(_codes(form) & ROTH_IRA)


def _is_simple_ira(form: dict) -> bool:
    return not _is_roth_ira(form) and "S" in _codes(form)


def _is_ira(form: dict) -> bool:
    return _is_roth_ira(form) or "S" in _codes(form) or form["iraSepSimple"] or form["isRothConversion"]


def _covered(form: dict) -> bool:
    return _is_ira(form) and not form["isRothConversion"] and not _codes(form) & OUTSIDE_TRADITIONAL_IRA


def _net(form: dict) -> int:
    return max(0, form["box1GrossDistributionCents"] - form.get("rolloverCents", 0))


def _returned_excess(form: dict) -> bool:
    return bool(_codes(form) & RETURNED_EXCESS) and (_is_ira(form) or bool(_codes(form) & ROTH_ACCOUNT))


def _taxable(form: dict) -> int:
    if "box2aTaxableAmountCents" in form:
        return min(form["box2aTaxableAmountCents"], _net(form))
    return 0 if _codes(form) & NOT_TAXED_BY_DEFAULT or _returned_excess(form) else _net(form)


def _penalized(form: dict, age: int | None) -> bool:
    exempt = form["earlyDistributionException"] or form["isRothConversion"] or (age is not None and age >= 61) or bool(_codes(form) & NO_PENALTY)
    return not exempt and (bool(_codes(form) & {"1", "J", "S"}) or form.get("recipientUnderAge59Half", False))


def _form_8606(entry: dict, distributions: int, reported: int, mode: str) -> dict:
    model = form_8606_model(
        *(IntVal(cents) for cents in (entry["nondeductibleBasisCents"], entry["priorBasisCents"], entry["yearEndTraditionalIraValueCents"], distributions, entry["rothConversionCents"])),
        mode, reported_conv=IntVal(reported),
    )
    result = concrete_values({key: model[key] for key in FORM_8606_OUTPUT_KEYS})
    total = result["totalIraValueCents"]
    return {**result, "proRataNontaxableRatio": min(1, result["totalBasisCents"] / total) if total else 0}


def _owner(forms: list[dict], entry: dict | None, donated: int, age: int | None, mode: str) -> dict:
    warnings, excess_prior, early, simple, pool, on_form, result = [], [], 0, 0, 0, 0, None
    reported = line(sum(form["box1GrossDistributionCents"] for form in forms if form["isRothConversion"]), mode)
    covered = [form for form in forms if entry and _covered(form)]
    if entry:
        gross = sum(map(_net, covered))
        entered, converted = entry["traditionalIraDistributionsCents"], line(entry["rothConversionCents"], mode)
        distributed = line(max(entered, gross), mode)
        before = _form_8606(entry, distributed, reported, mode)
        split = qcd_split_z3(*(IntVal(cents) for cents in (line(donated, mode), distributed, before["totalBasisCents"], before["totalIraValueCents"], 0)))
        pool, on_form = concrete_values({"pool": split[0], "on_form": split[1]}).values()
        result = _form_8606(entry, distributed - on_form, reported, mode)
        if any(0 <= form.get("box2aTaxableAmountCents", _net(form)) < _net(form) and not form["box2bTaxableAmountNotDetermined"] for form in covered):
            warnings.append(("FORM_8606_OVERRIDES_1099R_BOX2A", [gross]))
        if gross > entered and converted > reported:
            warnings.append(("FORM_8606_POTENTIAL_CONVERSION_DOUBLE_COUNT", [gross, entered, converted, reported]))
        line_7 = result["traditionalIraDistributionsCents"]
        if line_7:
            sums = {flag: sum(_net(form) for form in covered if _penalized(form, age) and _is_simple_ira(form) == flag) for flag in (True, False)}
            taxed = result["taxableTraditionalIraDistributionsCents"]
            simple = rated(taxed, min(line_7, sums[True]), line_7, mode)
            early = rated(taxed, min(line_7, sums[True] + sums[False]), line_7, mode) - simple
    separate = [form for form in forms if form not in covered and not (entry and form["isRothConversion"])]
    for form in separate:
        if form["box1GrossDistributionCents"] and "box2aTaxableAmountCents" not in form:
            if _returned_excess(form):
                warnings.append(("FORM_1099R_EXCESS_RETURN_MISSING_BOX2A", [form["box1GrossDistributionCents"]]))
                excess_prior.append("P" in _codes(form))
            elif _codes(form) & {"J", "T"}:
                warnings.append(("FORM_8606_PART_III_ROTH_BASIS_REQUIRED", [form["box1GrossDistributionCents"]]))
    for form in separate:
        if _penalized(form, age):
            simple, early = (simple + _taxable(form), early) if _is_simple_ira(form) else (simple, early + _taxable(form))
    other_ira = line(sum(_taxable(form) for form in separate if _is_ira(form) and not form["isRothConversion"]), mode)
    other_qcd_ira = line(sum(_taxable(form) for form in separate if _is_ira(form) and not form["isRothConversion"] and not _is_roth_ira(form)), mode)
    return {
        "form8606": result, "iraRaw": sum(_taxable(form) for form in separate if _is_ira(form)), "pension": sum(_taxable(form) for form in separate if not _is_ira(form)),
        "otherIra": other_ira, "otherQcd": min(line(donated, mode) - on_form, other_qcd_ira), "eligible": pool + other_qcd_ira, "early": early, "simple": simple, "warnings": warnings, "excessPrior": excess_prior,
    }


def _public_safety(forms: list[dict], mode: str) -> dict | None:
    """IRC 402(l): up to $3,000 per retired officer, limited to premiums and to the taxable distribution.

    IRC 402(l)(4)(A) covers governmental plans, so an IRA never qualifies.
    """
    used, by_form = {"primary": 0, "spouse": 0}, {}
    for form in forms:
        owner = form.get("owner", "primary")
        premiums = line(form.get("publicSafetyHealthInsurancePremiumsCents", 0), mode) if form.get("retiredPublicSafetyOfficer") and not _is_ira(form) else 0
        excluded = min(OFFICER_CAP - used[owner], premiums, line(_taxable(form), mode))
        if excluded > 0:
            used[owner] += excluded
            by_form[form["id"]] = by_form.get(form["id"], 0) + excluded
    if not by_form:
        return None
    return {"primaryExcludedCents": used["primary"], "spouseExcludedCents": used["spouse"], "totalExcludedCents": sum(used.values()), "excludedByFormId": by_form}


def _ira_premiums(forms: list[dict], mode: str) -> int:
    return sum(line(form.get("publicSafetyHealthInsurancePremiumsCents", 0), mode) for form in forms if form.get("retiredPublicSafetyOfficer") and _is_ira(form))


def _pro_rata(prefix: str, result: dict | None) -> list[tuple]:
    if not result or not result["taxableConversionCents"] or not result["yearEndTraditionalIraValueCents"]:
        return []
    return [(f"{prefix}FORM_8606_PRO_RATA_TAXABLE_CONVERSION", [result[key] for key in ("taxableConversionCents", "yearEndTraditionalIraValueCents", "remainingBasisCarryforwardCents")])]


def _retirement(case: dict, include_excess_prior: bool = False) -> dict:
    mode, options = case["mode"], case.get("options") or {}
    joint, spouse_entry = options.get("includesSpouseWages", False), options.get("spouseForm8606")
    active = [form for form in case["forms"] if joint or form.get("owner") != "spouse"]
    spouse_forms = [form for form in active if form.get("owner") == "spouse"]
    if joint and not spouse_entry and any(form["isRothConversion"] for form in spouse_forms):
        spouse_entry = dict.fromkeys(("nondeductibleBasisCents", "priorBasisCents", "yearEndTraditionalIraValueCents", "traditionalIraDistributionsCents", "rothConversionCents"), 0)
    primary = _owner([form for form in active if form.get("owner") != "spouse"], case.get("form8606"), options.get("primaryQcdExcludedCents", 0), options.get("primaryAge"), mode)
    spouse = _owner(spouse_forms, spouse_entry if joint else None, options.get("spouseQcdExcludedCents", 0) if joint else 0, options.get("spouseAge"), mode)
    owners = (primary, spouse)
    safety = _public_safety(active, mode)
    ten, quarter = (line(sum(owner[key] for owner in owners), mode) for key in ("early", "simple"))
    penalty = rated(ten, 1, 10, mode) + rated(quarter, 1, 4, mode)
    on_forms = [owner["form8606"] or dict.fromkeys(("taxableConversionCents", "taxableTraditionalIraDistributionsCents"), 0) for owner in owners]
    ira = [form["taxableTraditionalIraDistributionsCents"] + owner["otherIra"] - owner["otherQcd"] for form, owner in zip(on_forms, owners, strict=True)]
    taxable = sum(form["taxableConversionCents"] + form["taxableTraditionalIraDistributionsCents"] for form in on_forms) - sum(owner["otherQcd"] for owner in owners)
    taxable += sum(line(sum(owner[key] for owner in owners), mode) for key in ("iraRaw", "pension")) - (safety["totalExcludedCents"] if safety else 0)
    warnings = primary["warnings"] + spouse["warnings"] + ([("IRC_402L_PUBLIC_SAFETY_EXCLUDED", [safety["totalExcludedCents"]])] if safety else [])
    ineligible = _ira_premiums(active, mode)
    warnings += [("IRC_402L_IRA_NOT_ELIGIBLE", [ineligible])] if ineligible else []
    warnings += _pro_rata("", primary["form8606"]) + _pro_rata("SPOUSE_", spouse["form8606"])
    warnings += [("SPOUSE_FORM_8606_ON_NON_JOINT_RETURN", [])] if spouse_entry and not joint else []
    warnings += [("SPOUSE_FORM_1099R_ON_NON_JOINT_RETURN", [])] if len(active) < len(case["forms"]) else []
    warnings += [("FORM_1099R_EARLY_DISTRIBUTION_PENALTY", [penalty])] if penalty else []
    excess_prior = iter(primary["excessPrior"] + spouse["excessPrior"])
    warning_rows = [
        {"code": code, "cents": cents, **({"priorYearExcess": next(excess_prior)} if include_excess_prior and code == "FORM_1099R_EXCESS_RETURN_MISSING_BOX2A" else {})}
        for code, cents in warnings
    ]
    return {
        **({"form8606": primary["form8606"]} if primary["form8606"] else {}), **({"spouseForm8606": spouse["form8606"]} if spouse["form8606"] else {}), **({"publicSafety402l": safety} if safety else {}),
        "grossDistributions1099RCents": line(sum(form["box1GrossDistributionCents"] for form in active), mode),
        "grossIraDistributionsCents": line(sum(form["box1GrossDistributionCents"] for form in active if _is_ira(form) and not form["isRothConversion"]), mode),
        "primaryTaxableIraDistributionCents": ira[0], "spouseTaxableIraDistributionCents": ira[1],
        "primaryQcdEligibleIraCents": primary["eligible"], "spouseQcdEligibleIraCents": spouse["eligible"], "taxableIraAndPensionCents": max(0, taxable),
        "earlyDistributionTaxableCents": ten + quarter, "earlyDistributionPenaltyCents": penalty, "earlyDistribution10PctBaseCents": ten, "earlyDistribution25PctBaseCents": quarter,
        "fedWithheld1099RCents": sum(form["box4FedWithheldCents"] for form in active), "warnings": warning_rows,
    }


def retirement_distributions_sync_expected(case: dict) -> dict | list[bool]:
    if case["kind"] == "covered":
        return [_covered(form) for form in case["forms"]]
    if case["kind"] == "form8606":
        mode = case["mode"]
        net = max(0, line(case["input"]["traditionalIraDistributionsCents"], mode) - line(case.get("donated", 0), mode))
        return _form_8606(case["input"], net, case["reported"], mode)
    if case["kind"] == "warningReadiness":
        result = _retirement(case, include_excess_prior=True)
        return {
            "taxableIraAndPensionCents": result["taxableIraAndPensionCents"],
            "earlyDistributionPenaltyCents": result["earlyDistributionPenaltyCents"],
            "warnings": [{**warning, "blocking": warning["code"] in BLOCKING_RETIREMENT_WARNINGS} for warning in result["warnings"]],
        }
    return _retirement(case)
