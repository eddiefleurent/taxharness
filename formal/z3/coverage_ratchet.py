"""Coverage ratchet ensuring every computational federal and shared state src/tax/ file is anchored or tracked as shrink-only debt."""

from __future__ import annotations

import ast
import re
from pathlib import Path

from coverage_ratchet_map import ANCHORED_FILE_VERIFICATION

ROOT = Path(__file__).resolve().parents[2]


class CoverageRatchetError(Exception):
    pass

# Non-state src/tax/ files that are schemas, parameter tables, warning/readiness helpers,
# provenance formatters, orchestrators, or support utilities rather than standalone federal
# calculators. New computational src/tax/ files must add anchors or be justified here.
NON_COMPUTATIONAL_ALLOWLIST: frozenset[str] = frozenset({
    # Barrel / orchestrator / engine plumbing
    "src/tax/attached-irs-forms.ts",
    "src/tax/business-investor-breaks.ts",
    "src/tax/carryover-hydration.ts",
    "src/tax/carryover-ledger.ts",
    "src/tax/carryover-pass-through.ts",
    "src/tax/pass-through-basis.ts",
    "src/tax/credits.ts",
    "src/tax/cross-check-1040.ts",
    "src/tax/form-1040-balance.ts",
    # Form 1116 line 3e: sums amounts from anchored modules; oracle in properties-form-1116-line-3e-gross-income.test.ts
    "src/tax/form-1116-gross-income.ts",
    "src/tax/form-8962-merge.ts",
    "src/tax/engine.ts",
    "src/tax/form-461.ts",
    "src/tax/federal-adjusted-income-fixed-point.ts",
    "src/tax/federal-adjusted-income.ts",
    # Rev. Proc. 2014-41 fixed-point orchestrator over federal-adjusted-income.ts and the anchored form-8962.ts
    "src/tax/se-health-ptc-iteration.ts",
    "src/tax/federal-deductions.ts",
    "src/tax/federal-state-context.ts",
    "src/tax/filed-1040-text.ts",
    "src/tax/guards.ts",
    "src/tax/holding-period.ts",
    "src/tax/household-credits.ts",
    "src/tax/index.ts",
    "src/tax/individual-break-steps.ts",
    "src/tax/pass-through-filing-steps.ts",
    "src/tax/pass-through-transfer-lines.ts",
    "src/tax/international-filing-steps.ts",
    "src/tax/international-transfer-lines.ts",
    "src/tax/individual-break-warnings.ts",
    "src/tax/individual-breaks.ts",
    "src/tax/invariants.ts",
    "src/tax/investment-income.ts",
    "src/tax/investor-workflows.ts",
    "src/tax/prior-return-summary.ts",
    "src/tax/qbi-inputs.ts",
    "src/tax/qbi-shared-deductions.ts",
    "src/tax/receipts.ts",
    "src/tax/results.ts",
    "src/tax/schedule-8812-worksheet-b.ts",
    "src/tax/schedule-a-seed.ts",
    "src/tax/supporting-forms.ts",
    "src/tax/core/form-2555-magi.ts",  # MAGI helper feeding form-2555.ts
    # Readiness / warnings / scope fences / citations / second-opinion / quick-check
    "src/tax/capital-warnings.ts",
    "src/tax/credit-readiness.ts",
    "src/tax/earned-income-credit-review.ts",
    "src/tax/family-filing-readiness.ts",
    "src/tax/filing-readiness.ts",
    "src/tax/quick-check-helpers.ts",
    "src/tax/quick-check-schedule-c.ts",
    "src/tax/quick-check-sections.ts",
    "src/tax/quick-check-types.ts",
    "src/tax/quick-check.ts",
    "src/tax/scope-fences.ts",
    "src/tax/filed-packet-evidence.ts",
    "src/tax/second-opinion-lines.ts",
    "src/tax/second-opinion.ts",
    "src/tax/state-citations.ts",
    "src/tax/state-receipt.ts",
    "src/tax/state-scope-fences.ts",
    # Line provenance & interview metadata
    "src/tax/interview/checklist.ts",
    "src/tax/interview/inventory.ts",
    "src/tax/interview/plan.ts",
    "src/tax/interview/schema.ts",
    "src/tax/provenance/line-provenance-1040-extra.ts",
    "src/tax/provenance/line-provenance-capital.ts",
    "src/tax/provenance/line-provenance-federal.ts",
    "src/tax/provenance/line-provenance-pass-through.ts",
    "src/tax/provenance/line-provenance-forms-extra.ts",
    "src/tax/provenance/line-provenance-forms.ts",
    "src/tax/provenance/line-provenance-income.ts",
    "src/tax/provenance/line-provenance-payments.ts",
    "src/tax/provenance/line-provenance-schedule1.ts",
    "src/tax/provenance/line-provenance-schedules.ts",
    "src/tax/provenance/line-provenance-state-lines.ts",
    "src/tax/provenance/line-provenance-state.ts",
    "src/tax/provenance/line-provenance-support.ts",
    "src/tax/provenance/line-provenance-tax.ts",
    "src/tax/provenance/line-provenance-trace.ts",
    "src/tax/provenance/line-provenance-types.ts",
    "src/tax/provenance/line-provenance.ts",
    # Types, schemas, parameter tables, and core utilities
    "src/tax/core/schemas-safe-harbors.ts",
    "src/tax/core/box14-ny.ts",
    "src/tax/core/business-investor-params.ts",
    "src/tax/core/community-property-domicile.ts",
    "src/tax/core/continuity.ts",
    "src/tax/core/engine-warning.ts",
    "src/tax/core/filing-status-labels.ts",
    "src/tax/core/form-1040-lines.ts",
    "src/tax/core/form-1099r-helpers.ts",
    "src/tax/core/form-8962-params.ts",
    "src/tax/core/guards.ts",
    "src/tax/core/health-giving-params.ts",
    "src/tax/core/index.ts",
    "src/tax/core/info-return-totals.ts",
    "src/tax/core/jurisdictions.ts",
    "src/tax/core/param-indexing.ts",
    "src/tax/core/param-policies.ts",
    "src/tax/core/param-policies-secondary.ts",
    "src/tax/core/form-8958-types.ts",
    "src/tax/core/param-policy-types.ts",
    "src/tax/core/params-year-shape.ts",
    "src/tax/core/params-years.ts",
    "src/tax/schedule-j-brackets.ts",
    "src/tax/core/return-tax-params.ts",
    "src/tax/core/schemas-business-investor.ts",
    "src/tax/core/schemas-business.ts",
    "src/tax/core/schemas-capital-lot.ts",
    "src/tax/core/schemas-equity-comp.ts",
    "src/tax/core/schemas-form-4684.ts",
    "src/tax/core/schemas-form-5329.ts",
    "src/tax/core/schemas-form-8615.ts",
    "src/tax/core/schemas-form-8958.ts",
    "src/tax/core/schemas-forms.ts",
    "src/tax/core/schemas-health-giving.ts",
    "src/tax/core/schemas-individual-breaks.ts",
    "src/tax/core/schemas-primitives.ts",
    "src/tax/core/schemas-pass-through.ts",
    "src/tax/core/schemas-k1.ts",
    "src/tax/core/schemas-international.ts",
    "src/tax/core/schemas-ptet.ts",
    "src/tax/core/schemas-schedule-r.ts",
    "src/tax/core/schemas-special-cases.ts",
    "src/tax/core/schemas-state-inputs.ts",
    "src/tax/core/schemas-state-payments.ts",
    "src/tax/core/schemas-state-refund.ts",
    "src/tax/core/schemas.ts",
    "src/tax/core/standard-deduction.ts",
    "src/tax/core/state-counties.ts",
    "src/tax/core/state-types.ts",
    "src/tax/core/tax-year.ts",
    "src/tax/core/validate-vintages.ts",
    "src/tax/core/w2-box12-evidence.ts",
    "src/tax/core/zip.ts",
    "src/tax/core/warning-readiness-policy-state.ts",
    "src/tax/core/warning-readiness-policy-federal-breaks.ts",
    "src/tax/core/warning-readiness-policy-federal.ts",
    "src/tax/core/warning-readiness-policy-pass-through.ts",
    "src/tax/core/warning-readiness-policy-international.ts",
    "src/tax/core/warning-readiness-policy-amt.ts",
    "src/tax/core/warning-readiness-policy.ts",
    # Pure type declarations for form modules
    "src/tax/form-1116-vintage-ledger.ts",
    "src/tax/form-4562-types.ts",
    "src/tax/form-5329-types.ts",
})


# Ratchet debt: computational src/tax/ calculators that still lack ordered anchors. This set may
# only shrink. Anchoring one of these files without removing it here fails the ratchet.
UNANCHORED_CALCULATOR_BACKLOG: frozenset[str] = frozenset()


def discover_registered_proof_tasks(root: Path = ROOT) -> frozenset[str]:
    """Extract registered Z3 proof task names from formal/z3/check-tax.py."""
    rtree = ast.parse((root / "formal" / "z3" / "reconciler_tasks.py").read_text())
    reconciler = {k.value for n in ast.walk(rtree) if isinstance(n, ast.Assign) and isinstance(n.value, ast.Dict) and any(isinstance(t, ast.Name) and t.id == "RECONCILER_PROOFS" for t in n.targets) for k in n.value.keys if isinstance(k, ast.Constant)}
    tree = ast.parse((root / "formal" / "z3" / "check-tax.py").read_text())
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign):
            if any(isinstance(t, ast.Name) and t.id == "task_specs" for t in node.targets) and isinstance(node.value, ast.List):
                for elt in node.value.elts:
                    if isinstance(elt, ast.Tuple) and elt.elts and isinstance(elt.elts[0], ast.Constant) and isinstance(elt.elts[0].value, str):
                        names.add(elt.elts[0].value)
                    elif isinstance(elt, ast.Starred):
                        names.update(reconciler)
    return frozenset(names)


# Shared src/tax/states/ files that are barrels, registries, declarative rule tables,
# loaders, types, metadata, or warning helpers rather than shared computational engines.
STATE_NON_COMPUTATIONAL_ALLOWLIST: frozenset[str] = frozenset({
    "src/tax/states/client.ts",
    "src/tax/states/filing-input.ts",
    "src/tax/states/index.ts",
    "src/tax/states/joint-spouse.ts",
    "src/tax/states/loader.ts",
    "src/tax/states/muni-interest-rules.ts",
    "src/tax/states/ostc-rules.ts",
    "src/tax/states/other-state-credit-warnings.ts",
    "src/tax/states/pdf-tier.ts",
    "src/tax/states/provisional-params.ts",
    "src/tax/states/ptet-rules.ts",
    "src/tax/states/registry.ts",
    "src/tax/states/tier-zero.ts",
    "src/tax/states/types.ts",
    "src/tax/states/verification.ts",
    "src/tax/states/warnings.ts",
})

# Shrink-only debt: 9 remaining shared src/tax/states/ engines lacking Z3 anchors (formal/states/check-state-tax.ts
# tests only finite sampled vectors and lacks direct oracle references for most of these modules).
# Wave 2: apportionment.ts, apportionment-summary.ts, reciprocity.ts, northeast-helpers.ts.
# Wave 3: state-withholding.ts, estimated-payments.ts, schedule-e-structured.ts, mfs-deduction.ts, dispositions.ts.
STATE_UNANCHORED_SHARED_BACKLOG: frozenset[str] = frozenset({
    "src/tax/states/apportionment-summary.ts",
    "src/tax/states/apportionment.ts",
    "src/tax/states/dispositions.ts",
    "src/tax/states/estimated-payments.ts",
    "src/tax/states/mfs-deduction.ts",
    "src/tax/states/northeast-helpers.ts",
    "src/tax/states/reciprocity.ts",
    "src/tax/states/schedule-e-structured.ts",
    "src/tax/states/state-withholding.ts",
})

# Per-state calculator modules (e.g. ca.ts, ny-local.ts) are verified by
# formal/states/check-state-tax.ts and are out of scope for Z3 source anchoring.
_PER_STATE_MODULE_RE = re.compile(
    r"^src/tax/states/(?:jurisdictions/)?(?:al|ak|az|ar|ca|co|ct|de|dc|fl|ga|hi|id|il|in|ia|ks|ky|la|me|"
    r"md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|"
    r"va|wa|wv|wi|wy)(?:-[a-z0-9-]+)?\.ts$"
)


def is_per_state_module(rel: str) -> bool:
    return bool(_PER_STATE_MODULE_RE.match(rel))


def state_anchors() -> dict[str, list[str]]:
    from state_anchor_definitions import STATE_APPORTIONMENT_RATIO_ANCHORS, STATE_BRACKETS_ANCHORS, STATE_COMMUNITY_PROPERTY_ANCHORS, STATE_MOVE_DATES_ANCHORS, STATE_MUNI_INTEREST_ANCHORS, STATE_OSTC_ANCHORS, STATE_PART_YEAR_METHODS_ANCHORS, STATE_PTET_ANCHORS

    return {**STATE_OSTC_ANCHORS, **STATE_PTET_ANCHORS, **STATE_COMMUNITY_PROPERTY_ANCHORS, **STATE_MUNI_INTEREST_ANCHORS, **STATE_BRACKETS_ANCHORS, **STATE_APPORTIONMENT_RATIO_ANCHORS, **STATE_PART_YEAR_METHODS_ANCHORS, **STATE_MOVE_DATES_ANCHORS}


def _discover_federal_tax_files(root: Path = ROOT) -> list[str]:
    tax_root = root / "src" / "tax"
    files: list[str] = []
    for path in sorted(tax_root.rglob("*.ts")):
        rel = path.relative_to(root).as_posix()
        if rel.startswith("src/tax/states/"):
            continue
        files.append(rel)
    return files


def _discover_shared_state_tax_files(root: Path = ROOT) -> list[str]:
    states_root = root / "src" / "tax" / "states"
    files: list[str] = []
    for path in sorted(states_root.rglob("*.ts")):
        rel = path.relative_to(root).as_posix()
        if is_per_state_module(rel):
            continue
        files.append(rel)
    return files


def check_coverage_ratchet(
    ordered: dict[str, list[str]],
    *,
    files: list[str] | None = None,
    state_files: list[str] | None = None,
    state_ordered: dict[str, list[str]] | None = None,
    root: Path = ROOT,
    backlog: frozenset[str] = UNANCHORED_CALCULATOR_BACKLOG,
    state_backlog: frozenset[str] = STATE_UNANCHORED_SHARED_BACKLOG,
    verification_map: dict[str, tuple[str, str]] | None = None,
    registered_tasks: frozenset[str] | None = None,
) -> None:
    """Fail on unanchored calculators, stale/redundant exemptions, or anchored files lacking Z3 proof tasks or Bun sync tests."""
    discovered = _discover_federal_tax_files(root) if files is None else list(files)
    present = set(discovered)
    anchored = set(ordered.keys())
    exempt = NON_COMPUTATIONAL_ALLOWLIST | backlog
    problems: list[str] = []
    missing = sorted(rel for rel in discovered if rel not in anchored and rel not in exempt)
    if missing:
        problems.append(f"unanchored src/tax/ file(s): {', '.join(missing)}")
    stale = sorted(exempt - present)
    if stale:
        problems.append(f"exemption(s) for missing file(s): {', '.join(stale)}")
    redundant = sorted(exempt & anchored)
    if redundant:
        problems.append(f"anchored file(s) still exempted (remove from coverage_ratchet.py): {', '.join(redundant)}")
    overlap = sorted(NON_COMPUTATIONAL_ALLOWLIST & backlog)
    if overlap:
        problems.append(f"file(s) both non-computational and backlog: {', '.join(overlap)}")

    vmap = ANCHORED_FILE_VERIFICATION if verification_map is None else verification_map
    tasks = discover_registered_proof_tasks(root) if registered_tasks is None else registered_tasks
    z3_dir = root / "formal" / "z3"
    unmapped = sorted(rel for rel in anchored if rel not in vmap)
    if unmapped:
        problems.append(f"anchored file(s) missing Z3/Bun verification mapping: {', '.join(unmapped)}")
    stale_vmap = sorted(rel for rel in vmap if rel not in anchored)
    if stale_vmap:
        problems.append(f"stale verification mapping(s) for unanchored file(s): {', '.join(stale_vmap)}")
    missing_proof_tasks = sorted(
        f"{rel} -> {task}"
        for rel, (task, _runner) in vmap.items()
        if rel in anchored and (not task or task not in tasks)
    )
    if missing_proof_tasks:
        problems.append(f"anchored file(s) mapped to unregistered Z3 proof task(s): {', '.join(missing_proof_tasks)}")
    missing_bun_runners = sorted(
        f"{rel} -> {runner}"
        for rel, (_task, runner) in vmap.items()
        if rel in anchored and (not runner or not (z3_dir / runner).is_file())
    )
    if missing_bun_runners:
        problems.append(f"anchored file(s) missing Bun sync runner(s): {', '.join(missing_bun_runners)}")

    discovered_state = (
        _discover_shared_state_tax_files(root)
        if state_files is None
        else [rel for rel in state_files if not is_per_state_module(rel)]
    )
    state_present = set(discovered_state)
    resolved_state_ordered = state_anchors() if state_ordered is None else state_ordered
    state_anchored = set(resolved_state_ordered.keys()) | {k for k in anchored if k.startswith("src/tax/states/")}
    state_exempt = STATE_NON_COMPUTATIONAL_ALLOWLIST | state_backlog
    state_missing = sorted(rel for rel in discovered_state if rel not in state_anchored and rel not in state_exempt)
    if state_missing:
        problems.append(f"unanchored shared src/tax/states/ file(s): {', '.join(state_missing)}")
    state_stale = sorted(state_exempt - state_present)
    if state_stale:
        problems.append(f"state exemption(s) for missing or per-state file(s): {', '.join(state_stale)}")
    state_redundant = sorted(state_exempt & state_anchored)
    if state_redundant:
        problems.append(f"anchored state file(s) still exempted (remove from coverage_ratchet.py): {', '.join(state_redundant)}")
    state_overlap = sorted(STATE_NON_COMPUTATIONAL_ALLOWLIST & state_backlog)
    if state_overlap:
        problems.append(f"state file(s) both non-computational and backlog: {', '.join(state_overlap)}")

    if problems:
        raise CoverageRatchetError(
            "coverage ratchet: "
            + "; ".join(problems)
            + ". Add ordered anchors in formal/z3/anchor_definitions*.py (or state proof modules) or update formal/z3/coverage_ratchet.py."
        )


def _expect_ratchet_failure(label: str, needle: str, ordered: dict[str, list[str]], **kwargs: object) -> None:
    try:
        check_coverage_ratchet(ordered, **kwargs)
    except CoverageRatchetError as exc:
        if needle not in str(exc):
            raise CoverageRatchetError(f"self-test {label}: error did not name {needle}: {exc}") from None
        return
    raise CoverageRatchetError(f"self-test {label}: coverage ratchet accepted {needle}")


def self_test_coverage_ratchet(ordered: dict[str, list[str]]) -> None:
    """Verify the ratchet passes today and rejects new, stale, and redundant exemptions."""
    check_coverage_ratchet(ordered)
    files = _discover_federal_tax_files()
    dummy = "src/tax/dummy-unanchored-calculator.ts"
    _expect_ratchet_failure("unanchored", dummy, ordered, files=[*files, dummy])
    allow_file = sorted(NON_COMPUTATIONAL_ALLOWLIST)[0]
    exempt_file = sorted(UNANCHORED_CALCULATOR_BACKLOG)[0] if UNANCHORED_CALCULATOR_BACKLOG else allow_file
    _expect_ratchet_failure("stale", exempt_file, ordered, files=[f for f in files if f != exempt_file])
    _expect_ratchet_failure("redundant", exempt_file, {**ordered, exempt_file: ["anchor"]})
    _expect_ratchet_failure("overlap", allow_file, ordered, backlog=UNANCHORED_CALCULATOR_BACKLOG | {allow_file})

    sample_anchored = "src/tax/form-4684.ts"
    _expect_ratchet_failure("missing-verification-entry", sample_anchored, ordered, verification_map={k: v for k, v in ANCHORED_FILE_VERIFICATION.items() if k != sample_anchored})
    _expect_ratchet_failure("unregistered-proof-task", "nonexistent_proof_task", ordered, verification_map={**ANCHORED_FILE_VERIFICATION, sample_anchored: ("nonexistent_proof_task", "bun_sync_specialty_income.js")})
    _expect_ratchet_failure("missing-bun-runner", "bun_sync_nonexistent.js", ordered, verification_map={**ANCHORED_FILE_VERIFICATION, sample_anchored: ("specialty_income_calculators", "bun_sync_nonexistent.js")})

    s_files = _discover_shared_state_tax_files()
    s_ordered = state_anchors()
    # Per-state modules remain out of scope for Z3 anchoring and must be ignored.
    check_coverage_ratchet(ordered, state_files=[*s_files, "src/tax/states/jurisdictions/ca-synthetic.ts"], state_ordered=s_ordered)
    dummy_state = "src/tax/states/dummy-shared-engine.ts"
    _expect_ratchet_failure("state-unanchored", dummy_state, ordered, state_files=[*s_files, dummy_state], state_ordered=s_ordered)
    s_backlog = sorted(STATE_UNANCHORED_SHARED_BACKLOG)[0]
    _expect_ratchet_failure("state-stale", s_backlog, ordered, state_files=[f for f in s_files if f != s_backlog], state_ordered=s_ordered)
    _expect_ratchet_failure("state-redundant", s_backlog, ordered, state_ordered={**s_ordered, s_backlog: ["anchor"]})
    s_allow = sorted(STATE_NON_COMPUTATIONAL_ALLOWLIST)[0]
    _expect_ratchet_failure("state-overlap", s_allow, ordered, state_ordered=s_ordered, state_backlog=STATE_UNANCHORED_SHARED_BACKLOG | {s_allow})
