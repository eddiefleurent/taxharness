"""Independent policy-resolution and indexed/frozen transition expectations."""

from itertools import pairwise, product

from form_8962 import FORM_8962_FPL

YEARS = (2022, 2023, 2024, 2025, 2026)
INDEXED = "indexed"
FROZEN = "statutory_frozen"
STATUSES = ("single", "mfj", "mfs", "hoh")
POLICY_PATH_GROUPS = {
    INDEXED: (
        "oasdiWageBaseCents", "agedAdditionalStandardDeductionCents.{status}", "excessBusinessLossThresholdCentsByStatus.{status}",
        "byStatus.{status}.ordinaryBrackets.5.upToCents", "byStatus.{status}.ltcgBrackets.1.upToCents",
        "individualBreaks.studentLoanPhaseout.{status}.startCents", "individualBreaks.saversCredit.{status}.fiftyPercentCents",
        "individualBreaks.form8815Phaseout.{status}.startCents", "individualBreaks.form4562.section179.{status}.dollarLimitCents",
        "healthGiving.ltcAgeCaps.age40OrUnderCents", "healthGiving.ablePovertyLine.alaskaCents", "eic.maxCreditCents.3",
        "form8962.fpl.contiguous.baseCents", "form8962.fpl.alaska.incrementCents", "form8962.fpl.hawaii.baseCents",
        "form8962.repaymentCaps.single.under200Cents", "form8962.repaymentCaps.other.under300Cents",
    ),
    FROZEN: (
        "salt.{status}.capCents", "obbbDeductions.{status}.charityCap", "form2441.{status}.oneLimit", "form2441.{status}.stages.2.at",
        "byStatus.{status}.ordinaryBrackets.6.upToCents", "byStatus.{status}.ordinaryBrackets.06.upToCents",
        "byStatus.{status}.ltcgBrackets.2.upToCents", "byStatus.{status}.ordinaryBrackets.6.rate", "byStatus.{status}.ltcgBrackets.2.rate",
        "individualBreaks.ira.byStatus.mfs.rothPhaseout.startCents", "businessInvestor.pmiPhaseout.{status}.startCents",
        "businessInvestor.section1244CapCents.{status}", "businessInvestor.form982PrincipalResidence.capCents.{status}",
        "eic.creditRateBps.0", "form8962.tiers.0.startBps", "form2210.quarterlyRateBps.0",
    ),
    None: (
        "", "unclassified", "byStatus.invalid.ordinaryBrackets.6.rate", "byStatus.single.ordinaryBrackets.6x.rate",
        "byStatus.single.ordinaryBrackets.6e0.upToCents", "byStatus.single.ltcgBrackets.-2.rate", "agedAdditionalStandardDeductionCents.invalid",
        "excessBusinessLossThresholdCentsByStatus.invalid", "salt.invalid.capCents", "obbbDeductions.invalid.charityCap",
        "form2441.invalid.oneLimit", "form2441.single.stages.a.at", "form2441.single.notStages.1.at",
        "individualBreaks.studentLoanPhaseout.invalid.startCents", "individualBreaks.ira.byStatus.invalid.rothPhaseout.startCents",
        "individualBreaks.ira.badGroup.single.rothPhaseout.startCents", "individualBreaks.form4562.badSection.single.dollarLimitCents",
        "healthGiving.sources.unclassified", "businessInvestor.form982PrincipalResidence.badScope.single",
        "form8962.fpl.invalid.baseCents", "form8962.tiers.+0.startBps", "form8962.repaymentCaps.unknown.under200Cents",
        "form2210.quarterlyRateBps.0x1", "form2210.unclassified.0", "eic.creditRateBps.1x",
        "agedAdditionalStandardDeductionCents", "salt", "form2441", "form2441.single.stages", "byStatus",
        "byStatus.single.ordinaryBrackets", "byStatus.single.ltcgBrackets",
        "individualBreaks.studentLoanPhaseout", "individualBreaks.ira.byStatus",
        "individualBreaks.form4562.section179", "individualBreaks.form4562.section179.invalid.dollarLimitCents",
        "healthGiving.ltcAgeCaps", "businessInvestor.pmiPhaseout", "businessInvestor.pmiPhaseout.invalid.startCents",
        "businessInvestor.form982PrincipalResidence.capCents", "businessInvestor.form982PrincipalResidence.capCents.invalid",
        "eic.creditRateBps", "form8962.fpl", "form8962.tiers", "form8962.repaymentCaps", "form2210.quarterlyRateBps",
    ),
}
POLICY_OUTCOMES = {
    path.format(status=status): kind
    for kind, paths in POLICY_PATH_GROUPS.items()
    for path in paths
    for status in (STATUSES if "{status}" in path else ("",))
}
POLICY_OUTCOMES.update({f"individualBreaks.ira.byStatus.{status}.rothPhaseout.startCents": INDEXED for status in ("single", "mfj", "hoh")})

POLICY_FIXTURES = (
    ("individualBreaks.ira.byStatus.mfs.syntheticCents", "individualBreaks.ira.byStatus.indexed.syntheticCents", None),
    ("individualBreaks.ira.byStatus.single.mfs", "individualBreaks.ira.byStatus.indexed.mfs", INDEXED),
    ("individualBreaks.otherForm.section179.single.cents", "individualBreaks.otherForm.section179.*.cents", None),
    ("healthGiving.otherBenefit.single", "healthGiving.otherBenefit.*", None),
    ("businessInvestor.otherDeduction.capCents.single", "businessInvestor.otherDeduction.capCents.*", None),
)
POLICY_FIXTURE_OUTCOMES = {path: kind for path, _, kind in POLICY_FIXTURES}

QUARTER_RATES = ((300, 400, 500, 600), (700, 700, 700, 800), (800, 800, 800, 800), (700, 700, 700, 700), (700, 600, 700, 700))
SCHEDULE_H = (240000, 260000, 270000, 280000, 300000)
FORM_8615 = (115000, 125000, 130000, 135000, 135000)
MFS_STD = (1295000, 1385000, 1460000, 1575000, 1610000)
FORM_8962_END_BPS = (850, 850, 850, 850, 996)
ABSENT_PATHS = (
    "", "unknown.parameter", "form8962.has400Cliff", "form8962.tiers", "form8962.tiers.0",
    "healthGiving.sources.revenueProcedure", "businessInvestor.meals.rateNum",
)


def _extract_expected(year: int) -> dict:
    index = YEARS.index(year)
    fpl, _ = FORM_8962_FPL[year]["alaska"]
    return {
        "byStatus.mfs.standardDeductionCents": MFS_STD[index],
        "individualBreaks.studentLoanInterestMaxCents": 250000,
        "healthGiving.volunteerMileageRateCentsPerMile": 14,
        "healthGiving.sources.hhsPovertyYear": year - 1,
        "businessInvestor.section195.amortizationMonths": 180,
        "eic.creditRateBps.3": 4500,
        "form8962.fpl.alaska.baseCents": fpl,
        f"form8962.tiers.{5 if year == 2026 else 4}.endBps": FORM_8962_END_BPS[index],
        "form8615.baseAmountCents": FORM_8615[index],
        "scheduleH.ssMedicareThresholdCents": SCHEDULE_H[index],
        **{f"form2210.quarterlyRateBps.{q}": bps for q, bps in enumerate(QUARTER_RATES[index])},
    }


def _policy(kind, switch=None, amendment=None, year=2025) -> dict:
    policy = dict(kind=kind, statute="Synthetic tax parameter")
    if switch is not None:
        policy["indexedAfterYear"] = switch
    if amendment is not None:
        policy["amendedYears"] = {str(year): dict(citation="Synthetic amendment", expect=amendment)}
    return policy


def _series_cases() -> list[dict]:
    cases = []
    for kind, amendment, before, after in product((INDEXED, FROZEN), (None, 5, "added", "removed", "unchanged", "callback"),
                                                 (None, 0, 2, 5), (None, 0, 2, 5)):
        source = {
            "2024": {"zFrozen": 0, "missingPolicy": 7} | ({} if before is None else {"subject": before}),
            "2025": {"zFrozen": 1, "aIndexed": 51} | ({} if after is None else {"subject": after}),
        }
        policies = dict(subject=_policy(kind, amendment=amendment), zFrozen=_policy(FROZEN), aIndexed=_policy(INDEXED))
        cases.append(dict(kind="series", source=source, policies=policies, years=[2024, 2025]))
    values = {str(year): {"subject": number, "future": number} for year, number in zip(YEARS, (0, 0, 0, 0, 1), strict=True)}
    policies = {"subject": _policy(FROZEN, 2024), "future": _policy(FROZEN, amendment=0)}
    cases.extend(dict(kind="series", source=values, policies=policies, **year_arg) for year_arg in (
        {}, {"years": []}, {"years": [2024]}, {"years": [2022, 2024, 2026]}, {"years": [2026, 2024, 2025]},
        {"years": [2025, 2025]}, {"years": [2025, 2026]},
    ))
    return cases


def param_indexing_sync_cases() -> list[dict]:
    state_values = {str(year): number for year, number in zip(YEARS, (0, 0, 3, 4, 4), strict=True)}
    state_specs = [
        dict(id="zIndexed", policy=_policy(INDEXED, amendment="unchanged", year=2023), values=state_values),
        dict(id="aFrozen", policy=_policy(FROZEN, 2025, 4), values=state_values),
    ]
    return [
        *(dict(kind="policy", path=path) for path in POLICY_OUTCOMES),
        *(dict(kind="policyFixture", path=path, registeredPath=registered) for path, registered, _ in POLICY_FIXTURES),
        *(dict(kind="effective", policy=_policy(kind, switch), toYear=year)
          for kind, switch, year in product((INDEXED, FROZEN), (None, 0, 2024), (0, 1, *YEARS))),
        *(dict(kind="extract", year=year, paths=[*_extract_expected(year), *ABSENT_PATHS]) for year in YEARS),
        dict(kind="extractFixture", year=2025, paths=["x.cents", "x.values.0", "x.values.1", "cents"], federal={"x": {"cents": 7, "values": [2, 3]}}),
        *(dict(kind="federal", paths=list(_extract_expected(2025)), **year_args)
          for year_args in ({}, {"years": []}, {"years": [2025]}, {"years": [2024, 2025, 2026]})),
        *_series_cases(),
        *(dict(kind="state", specs=list(specs), **year_arg)
          for specs, year_arg in product(([], state_specs), ({}, {"years": []}, {"years": [2024]}, {"years": [2024, 2025, 2026]}))),
    ]


def _effective_kind(policy: dict, to_year: int) -> str:
    switch = policy.get("indexedAfterYear")
    return INDEXED if switch is not None and switch < to_year else policy["kind"]


def _reason(path: str, pair: tuple, kind: str, amendment: dict | None) -> str | None:
    before, after = pair
    if pair == (None, None):
        return None
    if amendment is not None:
        expectation = amendment["expect"]
        matching = {
            "added": before is None and after is not None,
            "removed": before is not None and after is None,
            "unchanged": before == after and before is not None,
            "callback": path == "subject" and pair == (2, 5),
        }
        valid = matching[expectation] if isinstance(expectation, str) else after == expectation
        return None if valid else "amendment_mismatch"
    if before is None:
        return "unannotated_addition"
    if after is None:
        return "unannotated_removal"
    return {(INDEXED, True): "stale_indexed", (FROZEN, False): "unannotated_frozen_change"}.get((kind, before == after))


def _audit_expected(source: dict, policies: dict, years: list[int]) -> dict:
    paths = {path for year in years for path in source[str(year)]}
    covered = sorted(paths & policies.keys())
    unclassified = sorted(paths - policies.keys())
    violations = []
    for path, (old_year, new_year) in product(covered, pairwise(years)):
        old, new = (source[str(y)].get(path) for y in (old_year, new_year))
        policy = policies[path]
        kind = _effective_kind(policy, new_year)
        amendment = policy.get("amendedYears", {}).get(str(new_year))
        reason = _reason(path, (old, new), kind, amendment)
        if reason is None:
            continue
        shown_old, shown_new = ("undefined" if n is None else str(n) for n in (old, new))
        messages = {
            "amendment_mismatch": f"{path} in {new_year} ({shown_old} -> {shown_new}) did not match expected amendment (Synthetic amendment)",
            "unannotated_addition": f"{kind} {path} introduced in {new_year} ({shown_new}) without amendedYears citation",
            "unannotated_removal": f"{kind} {path} removed in {new_year} without amendedYears citation",
            "stale_indexed": f"indexed {path} unchanged from {old_year} to {new_year} ({shown_new}) without amendedYears note",
            "unannotated_frozen_change": f"statutory_frozen {path} changed {shown_old} -> {shown_new} in {new_year} without amendedYears citation",
        }
        violations.append(dict(path=path, kind=kind, fromYear=old_year, toYear=new_year, reason=reason, message=messages[reason]) |
                          ({"fromValue": old} if old is not None else {}) | ({"toValue": new} if new is not None else {}))
    return dict(ok=not unclassified and not violations, coveredPaths=covered, unclassifiedPaths=unclassified,
                violations=violations, checkedTransitions=max(0, len(years) - 1))


def param_indexing_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    years = case.get("years", YEARS)
    if kind == "policy":
        return dict(kind=POLICY_OUTCOMES[case["path"]])
    if kind == "policyFixture":
        return dict(kind=POLICY_FIXTURE_OUTCOMES[case["path"]])
    if kind == "effective":
        return dict(kind=_effective_kind(case["policy"], case["toYear"]))
    if kind == "extract":
        return dict(selected=_extract_expected(case["year"]))
    if kind == "extractFixture":
        return dict(selected={"x.cents": 7, "x.values.0": 2, "x.values.1": 3})
    if kind == "federal":
        return dict(ok=True, covered=case["paths"] if years else [], unclassifiedPaths=[], violations=[], checkedTransitions=max(0, len(years) - 1))
    if kind == "state":
        specs = case["specs"]
        source = {str(year): {spec["id"]: spec["values"][str(year)] for spec in specs} for year in years}
        policies = {spec["id"]: spec["policy"] for spec in specs}
        return _audit_expected(source, policies, years)
    return _audit_expected(case["source"], case["policies"], years)
