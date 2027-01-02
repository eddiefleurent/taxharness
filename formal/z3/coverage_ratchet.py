"""Coverage ratchet ensuring every computational federal and shared state src/tax/ file is anchored or tracked as shrink-only debt."""

from __future__ import annotations

import ast
import re
from pathlib import Path

from coverage_ratchet_map import (
    ANCHORED_FILE_VERIFICATION,
    ENGINE_FACADE_FILES,
    ENGINE_FACADE_INDIRECT_ALLOWLIST,
    NON_COMPUTATIONAL_ALLOWLIST,
    STATE_NON_COMPUTATIONAL_ALLOWLIST,
    STATE_UNANCHORED_SHARED_BACKLOG,
)
from coverage_ratchet_direct import (
    MAX_ENGINE_FACADE_INDIRECT_ALLOWLIST,
    TRANSITIVE_IMPORT_ALLOWLIST,
    check_runner_reachability,
    self_test_direct_runner_imports,
)
from coverage_ratchet_tasks import discover_task_runners as _discover_task_runners, list_z3_files, merge_shared
from allowlist_audit import STRUCTURAL_ALLOWLIST_EXCEPTIONS, audit_non_computational_allowlist, self_test_allowlist_audit

ROOT = Path(__file__).resolve().parents[2]


class CoverageRatchetError(Exception):
    pass


# Ratchet debt: computational src/tax/ calculators that still lack ordered anchors. This set may
# only shrink. Anchoring one of these files without removing it here fails the ratchet.
UNANCHORED_CALCULATOR_BACKLOG: frozenset[str] = frozenset()

_ES_FROM_IMPORT_RE = re.compile(
    r"""(?m)(?:^|;)\s*(?:import|export)\s+(?!type\b)(?:[^;\n]*?\bfrom\s+|\{[^;]*?\}\s*from\s+)["']([^"']+)["']""",
)
_ES_SIDE_EFFECT_IMPORT_RE = re.compile(r"""(?m)^\s*import\s+["']([^"']+)["']""")


def _resolve_es_import(from_file: Path, spec: str, root: Path, z3_dir: Path) -> Path | None:
    if not spec.startswith("."):
        return None
    candidates: list[Path] = []
    if from_file.parent == z3_dir and (spec.startswith("./src/") or spec.startswith("./formal/")):
        candidates.append(root / spec[2:])
    candidates.append(from_file.parent / spec)
    for raw in candidates:
        base = raw.resolve()
        probes = [base]
        if base.suffix == ".js":
            probes.append(base.with_suffix(".ts"))
        elif base.suffix == "":
            probes.extend([base.with_suffix(".ts"), base.with_suffix(".js"), base / "index.ts", base / "index.js"])
        for cand in probes:
            if cand.is_file():
                return cand
    return None


def _direct_es_imports(path: Path, root: Path, z3_dir: Path, cache: dict[Path, tuple[Path, ...]]) -> tuple[Path, ...]:
    cached = cache.get(path)
    if cached is not None:
        return cached
    text = path.read_text(encoding="utf-8", errors="ignore")
    targets: list[Path] = []
    seen: set[Path] = set()
    for regex in (_ES_FROM_IMPORT_RE, _ES_SIDE_EFFECT_IMPORT_RE):
        for match in regex.finditer(text):
            resolved = _resolve_es_import(path, match.group(1), root, z3_dir)
            if resolved is not None and resolved not in seen:
                seen.add(resolved)
                targets.append(resolved)
    result = tuple(targets)
    cache[path] = result
    return result


def discover_runner_imports(
    runner: str,
    root: Path = ROOT,
    import_cache: dict[Path, tuple[Path, ...]] | None = None,
    *,
    block_facades: bool = True,
    direct_only: bool = True,
) -> frozenset[str]:
    """Return repo-relative POSIX paths imported by formal/z3/<runner> (direct formal/z3/*.js traversal by default)."""
    root_abs = root.resolve()
    z3_dir = (root_abs / "formal" / "z3").resolve()
    start = (z3_dir / runner).resolve()
    if not start.is_file():
        return frozenset()
    cache = {} if import_cache is None else import_cache
    visited: set[Path] = set()
    stack = [start]
    while stack:
        cur = stack.pop()
        if cur in visited:
            continue
        visited.add(cur)
        if direct_only:
            if not (cur.parent == z3_dir and cur.suffix == ".js"):
                continue
        elif block_facades and cur.is_relative_to(root_abs) and cur.relative_to(root_abs).as_posix() in ENGINE_FACADE_FILES:
            continue
        for target in _direct_es_imports(cur, root_abs, z3_dir, cache):
            if target not in visited:
                stack.append(target)
    return frozenset(p.relative_to(root_abs).as_posix() for p in visited if p.is_relative_to(root_abs))


def discover_task_runners(
    root: Path = ROOT,
    import_cache: dict[Path, tuple[Path, ...]] | None = None,
    z3_files: frozenset[str] | None = None,
) -> dict[str, frozenset[str]]:
    """Map each registered proof task in check-tax.py to the .js runner(s) it invokes."""
    return _discover_task_runners(root, _direct_es_imports, import_cache, z3_files)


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
    from state_anchor_definitions import STATE_APPORTIONMENT_ANCHORS, STATE_APPORTIONMENT_INPUT_CONFLICT_ANCHORS, STATE_APPORTIONMENT_SUMMARY_ANCHORS
||||||| 9fcaec44
    from state_anchor_definitions import STATE_NORTHEAST_HELPERS_ANCHORS, STATE_RECIPROCITY_ANCHORS, STATE_SCHEDULE_HELPERS_ANCHORS
    from state_anchor_definitions import STATE_APPORTIONMENT_RATIO_ANCHORS, STATE_BRACKETS_ANCHORS, STATE_CASUALTY_LOSS_ANCHORS, STATE_COMMUNITY_PROPERTY_ANCHORS, STATE_DEPENDENT_CARE_BENEFITS_ANCHORS, STATE_ITEMIZED_DEDUCTIONS_ANCHORS, STATE_MOVE_DATES_ANCHORS, STATE_MUNI_INTEREST_ANCHORS, STATE_OSTC_ANCHORS, STATE_OSTC_ELIGIBILITY_ANCHORS, STATE_OWN_REFUND_ANCHORS, STATE_PART_YEAR_METHODS_ANCHORS, STATE_PTET_ANCHORS, STATE_TREASURY_DIVIDENDS_ANCHORS

    return {**STATE_OSTC_ANCHORS, **STATE_OSTC_ELIGIBILITY_ANCHORS, **STATE_PTET_ANCHORS, **STATE_COMMUNITY_PROPERTY_ANCHORS, **STATE_MUNI_INTEREST_ANCHORS, **STATE_OWN_REFUND_ANCHORS, **STATE_CASUALTY_LOSS_ANCHORS, **STATE_TREASURY_DIVIDENDS_ANCHORS, **STATE_BRACKETS_ANCHORS, **STATE_APPORTIONMENT_INPUT_CONFLICT_ANCHORS, **STATE_APPORTIONMENT_ANCHORS, **STATE_APPORTIONMENT_SUMMARY_ANCHORS, **STATE_APPORTIONMENT_RATIO_ANCHORS, **STATE_PART_YEAR_METHODS_ANCHORS, **STATE_MOVE_DATES_ANCHORS, **STATE_DEPENDENT_CARE_BENEFITS_ANCHORS, **STATE_ITEMIZED_DEDUCTIONS_ANCHORS, **STATE_RECIPROCITY_ANCHORS, **STATE_NORTHEAST_HELPERS_ANCHORS, **STATE_SCHEDULE_HELPERS_ANCHORS}
||||||| 9fcaec44
    return {**STATE_OSTC_ANCHORS, **STATE_OSTC_ELIGIBILITY_ANCHORS, **STATE_PTET_ANCHORS, **STATE_COMMUNITY_PROPERTY_ANCHORS, **STATE_MUNI_INTEREST_ANCHORS, **STATE_OWN_REFUND_ANCHORS, **STATE_CASUALTY_LOSS_ANCHORS, **STATE_TREASURY_DIVIDENDS_ANCHORS, **STATE_BRACKETS_ANCHORS, **STATE_APPORTIONMENT_RATIO_ANCHORS, **STATE_PART_YEAR_METHODS_ANCHORS, **STATE_MOVE_DATES_ANCHORS, **STATE_DEPENDENT_CARE_BENEFITS_ANCHORS, **STATE_ITEMIZED_DEDUCTIONS_ANCHORS}


def _discover_federal_tax_files(root: Path = ROOT) -> list[str]:
    return [p.relative_to(root).as_posix() for p in sorted((root / "src" / "tax").rglob("*.ts")) if not p.relative_to(root).as_posix().startswith("src/tax/states/")]

def _discover_shared_state_tax_files(root: Path = ROOT) -> list[str]:
    return [p.relative_to(root).as_posix() for p in sorted((root / "src" / "tax" / "states").rglob("*.ts")) if not is_per_state_module(p.relative_to(root).as_posix())]


def check_coverage_ratchet(
    ordered: dict[str, list[str]],
    *,
    files: list[str] | None = None,
    state_files: list[str] | None = None,
    state_ordered: dict[str, list[str]] | None = None,
    root: Path = ROOT,
    allowlist: frozenset[str] = NON_COMPUTATIONAL_ALLOWLIST,
    state_allowlist: frozenset[str] = STATE_NON_COMPUTATIONAL_ALLOWLIST,
    allowlist_sources: dict[str, str] | None = None,
    allowlist_exceptions: dict[str, frozenset[str]] = STRUCTURAL_ALLOWLIST_EXCEPTIONS,
    backlog: frozenset[str] = UNANCHORED_CALCULATOR_BACKLOG,
    state_backlog: frozenset[str] = STATE_UNANCHORED_SHARED_BACKLOG,
    verification_map: dict[str, tuple[str, str]] | None = None,
    registered_tasks: frozenset[str] | None = None,
    task_runners: dict[str, frozenset[str]] | None = None,
    import_cache: dict[Path, tuple[Path, ...]] | None = None,
    runner_imports: dict[str, frozenset[str]] | None = None,
    non_facade_runner_imports: dict[str, frozenset[str]] | None = None,
    full_runner_imports: dict[str, frozenset[str]] | None = None,
    facade_indirect_allowlist: frozenset[str] = ENGINE_FACADE_INDIRECT_ALLOWLIST,
    facade_indirect_baseline: frozenset[str] = ENGINE_FACADE_INDIRECT_ALLOWLIST,
    transitive_allowlist: frozenset[str] = TRANSITIVE_IMPORT_ALLOWLIST,
    transitive_baseline: frozenset[str] = TRANSITIVE_IMPORT_ALLOWLIST,
    indicator_cache: dict[Path, frozenset[str]] | None = None,
    z3_files: frozenset[str] | None = None,
) -> None:
    """Fail on unanchored calculators, stale/redundant exemptions, or anchored files lacking valid Z3 proof tasks or Bun sync runners."""
    discovered = _discover_federal_tax_files(root) if files is None else list(files)
    present = set(discovered)
    anchored = set(ordered.keys())
    exempt = allowlist | backlog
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
    overlap = sorted(allowlist & backlog)
    if overlap:
        problems.append(f"file(s) both non-computational and backlog: {', '.join(overlap)}")

    discovered_state = _discover_shared_state_tax_files(root) if state_files is None else [rel for rel in state_files if not is_per_state_module(rel)]
    state_present = set(discovered_state)
    resolved_state_ordered = state_anchors() if state_ordered is None else state_ordered
    state_anchored = set(resolved_state_ordered.keys()) | {k for k in anchored if k.startswith("src/tax/states/")}
    state_exempt = state_allowlist | state_backlog
    state_missing = sorted(rel for rel in discovered_state if rel not in state_anchored and rel not in state_exempt)
    if state_missing:
        problems.append(f"unanchored shared src/tax/states/ file(s): {', '.join(state_missing)}")
    state_stale = sorted(state_exempt - state_present)
    if state_stale:
        problems.append(f"state exemption(s) for missing or per-state file(s): {', '.join(state_stale)}")
    state_redundant = sorted(state_exempt & state_anchored)
    if state_redundant:
        problems.append(f"anchored state file(s) still exempted (remove from coverage_ratchet.py): {', '.join(state_redundant)}")
    state_overlap = sorted(state_allowlist & state_backlog)
    if state_overlap:
        problems.append(f"state file(s) both non-computational and backlog: {', '.join(state_overlap)}")

    problems.extend(audit_non_computational_allowlist(allowlist | state_allowlist, root=root, sources=allowlist_sources, exceptions=allowlist_exceptions, indicator_cache=indicator_cache))

    all_anchored = anchored | state_anchored
    vmap = ANCHORED_FILE_VERIFICATION if verification_map is None else verification_map
    tasks = discover_registered_proof_tasks(root) if registered_tasks is None else registered_tasks
    es_cache: dict[Path, tuple[Path, ...]] = {} if import_cache is None else import_cache
    z3_dir = root / "formal" / "z3"
    resolved_z3_files = list_z3_files(z3_dir) if z3_files is None else z3_files
    resolved_task_runners = discover_task_runners(root, es_cache, resolved_z3_files) if task_runners is None else task_runners
    unmapped = sorted(rel for rel in all_anchored if rel not in vmap)
    if unmapped:
        problems.append(f"anchored file(s) missing Z3/Bun verification mapping: {', '.join(unmapped)}")
    stale_vmap = sorted(rel for rel in vmap if rel not in all_anchored)
    if stale_vmap:
        problems.append(f"stale verification mapping(s) for unanchored file(s): {', '.join(stale_vmap)}")
    missing_proof_tasks = sorted(
        f"{rel} -> {task}"
        for rel, (task, _runner) in vmap.items()
        if rel in all_anchored and (not task or task not in tasks)
    )
    if missing_proof_tasks:
        problems.append(f"anchored file(s) mapped to unregistered Z3 proof task(s): {', '.join(missing_proof_tasks)}")
    non_js_runners = sorted(
        f"{rel} -> {runner}"
        for rel, (_task, runner) in vmap.items()
        if rel in all_anchored and runner and not runner.endswith(".js")
    )
    if non_js_runners:
        problems.append(f"anchored file(s) mapped to non-.js runner(s): {', '.join(non_js_runners)}")
    missing_bun_runners = sorted(
        f"{rel} -> {runner}"
        for rel, (_task, runner) in vmap.items()
        if rel in all_anchored and (not runner or (runner.endswith(".js") and runner not in resolved_z3_files))
    )
    if missing_bun_runners:
        problems.append(f"anchored file(s) missing Bun sync runner(s): {', '.join(missing_bun_runners)}")
    unlinked_runners = sorted(
        f"{rel} -> ({task}, {runner})"
        for rel, (task, runner) in vmap.items()
        if rel in all_anchored
        and task in tasks
        and runner.endswith(".js")
        and runner in resolved_z3_files
        and runner not in resolved_task_runners.get(task, frozenset())
    )
    if unlinked_runners:
        problems.append(f"anchored file(s) mapped to runner(s) not invoked by task: {', '.join(unlinked_runners)}")
    runner_reach: dict[str, frozenset[str]] = {} if runner_imports is None else runner_imports
    non_facade_reach: dict[str, frozenset[str]] = {} if non_facade_runner_imports is None else non_facade_runner_imports
    full_reach: dict[str, frozenset[str]] = {} if full_runner_imports is None else full_runner_imports
    problems.extend(
        check_runner_reachability(
            all_anchored,
            vmap,
            resolved_z3_files,
            root,
            es_cache,
            discover_runner_imports,
            runner_reach,
            non_facade_reach,
            full_reach,
            facade_indirect_allowlist,
            facade_indirect_baseline,
            transitive_allowlist,
            transitive_baseline,
        )
    )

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
    """Verify the ratchet passes today and rejects new, stale, redundant, and miswired mappings."""
    es_cache: dict[Path, tuple[Path, ...]] = {}
    full_reach: dict[str, frozenset[str]] = {}
    z3_files = list_z3_files(ROOT / "formal" / "z3")
    files, s_files, s_ordered = _discover_federal_tax_files(), _discover_shared_state_tax_files(), state_anchors()
    allow_sources = {rel: (ROOT / rel).read_text() for rel in (NON_COMPUTATIONAL_ALLOWLIST | STATE_NON_COMPUTATIONAL_ALLOWLIST) if (ROOT / rel).is_file()}
    tasks = discover_registered_proof_tasks()
    task_runners = discover_task_runners(import_cache=es_cache, z3_files=z3_files)
    shared = dict(files=files, state_files=s_files, state_ordered=s_ordered, allowlist_sources=allow_sources, z3_files=z3_files, registered_tasks=tasks, task_runners=task_runners, import_cache=es_cache, runner_imports={}, non_facade_runner_imports={}, full_runner_imports=full_reach, indicator_cache={})
    check_coverage_ratchet(ordered, **shared)
    dummy = "src/tax/dummy-unanchored-calculator.ts"
    _expect_ratchet_failure("unanchored", dummy, ordered, **merge_shared(shared, files=[*files, dummy]))
    allow_file = sorted(NON_COMPUTATIONAL_ALLOWLIST)[0]
    exempt_file = sorted(UNANCHORED_CALCULATOR_BACKLOG)[0] if UNANCHORED_CALCULATOR_BACKLOG else allow_file
    _expect_ratchet_failure("stale", exempt_file, ordered, **merge_shared(shared, files=[f for f in files if f != exempt_file]))
    _expect_ratchet_failure("redundant", exempt_file, {**ordered, exempt_file: ["anchor"]}, **shared)
    _expect_ratchet_failure("overlap", allow_file, ordered, backlog=UNANCHORED_CALCULATOR_BACKLOG | {allow_file}, **shared)

    sample_anchored = "src/tax/form-4684.ts"
    _expect_ratchet_failure("missing-verification-entry", sample_anchored, ordered, verification_map={k: v for k, v in ANCHORED_FILE_VERIFICATION.items() if k != sample_anchored}, **shared)
    _expect_ratchet_failure("unregistered-proof-task", "nonexistent_proof_task", ordered, verification_map={**ANCHORED_FILE_VERIFICATION, sample_anchored: ("nonexistent_proof_task", "bun_sync_specialty_income.js")}, **shared)
    _expect_ratchet_failure("non-js-runner", "continuity_credits.py", ordered, verification_map={**ANCHORED_FILE_VERIFICATION, sample_anchored: ("specialty_income_calculators", "continuity_credits.py")}, **shared)
    _expect_ratchet_failure("missing-bun-runner", "bun_sync_nonexistent.js", ordered, verification_map={**ANCHORED_FILE_VERIFICATION, sample_anchored: ("specialty_income_calculators", "bun_sync_nonexistent.js")}, **shared)
    _expect_ratchet_failure("mismatched-task-runner", "bun_sync_deduction_elections.js", ordered, verification_map={**ANCHORED_FILE_VERIFICATION, sample_anchored: ("specialty_income_calculators", "bun_sync_deduction_elections.js")}, **shared)
    _expect_ratchet_failure("unlaunched-runner", "src/tax/oil-gas-fixed-point.ts", ordered, verification_map={**ANCHORED_FILE_VERIFICATION, "src/tax/oil-gas-fixed-point.ts": ("federal_worksheet_gaps", "bun_sync_oil_gas_fixed_point.js")}, **shared)
    _expect_ratchet_failure("unimported-module", sample_anchored, ordered, verification_map={**ANCHORED_FILE_VERIFICATION, sample_anchored: ("deduction_election_calculators", "bun_sync_deduction_elections.js")}, **shared)
    synthetic_facade = "src/tax/dummy-facade-bypass.ts"
    _expect_ratchet_failure("facade-bypass-synthetic", synthetic_facade, {**ordered, synthetic_facade: ["anchor"]}, **merge_shared(shared, files=[*files, synthetic_facade], verification_map={**ANCHORED_FILE_VERIFICATION, synthetic_facade: ("composed_federal", "bun_sync_composed.js")}))
    _expect_ratchet_failure("facade-bypass-real", "src/tax/form-collection-expansion.ts", ordered, verification_map={**ANCHORED_FILE_VERIFICATION, "src/tax/form-collection-expansion.ts": ("composed_federal", "bun_sync_composed.js")}, **shared)
    _expect_ratchet_failure("facade-allowlist-growth", sample_anchored, ordered, facade_indirect_allowlist=ENGINE_FACADE_INDIRECT_ALLOWLIST | {sample_anchored}, **shared)
    grown_facade = ENGINE_FACADE_INDIRECT_ALLOWLIST | {"src/tax/form-collection-expansion.ts"}
    _expect_ratchet_failure("facade-allowlist-ceiling", f"exceeds shrink-only ceiling {MAX_ENGINE_FACADE_INDIRECT_ALLOWLIST}", ordered, verification_map={**ANCHORED_FILE_VERIFICATION, "src/tax/form-collection-expansion.ts": ("composed_federal", "bun_sync_composed.js")}, facade_indirect_allowlist=grown_facade, facade_indirect_baseline=grown_facade, **shared)
    synthetic_facade_entry = frozenset({"src/tax/core-engine.ts"})
    _expect_ratchet_failure("facade-allowlist-stale", "stale engine-facade indirect allowlist entry(ies): src/tax/core-engine.ts", {k: v for k, v in ordered.items() if k != "src/tax/core-engine.ts"}, **merge_shared(shared, files=[f for f in files if f != "src/tax/core-engine.ts"], verification_map={k: v for k, v in ANCHORED_FILE_VERIFICATION.items() if k != "src/tax/core-engine.ts"}, facade_indirect_allowlist=synthetic_facade_entry, facade_indirect_baseline=synthetic_facade_entry))
    _expect_ratchet_failure("facade-allowlist-direct", "now directly imported (remove from ENGINE_FACADE_INDIRECT_ALLOWLIST): src/tax/core-engine.ts", ordered, verification_map={**ANCHORED_FILE_VERIFICATION, "src/tax/core-engine.ts": ("minimal_drop_and_bun_check", "bun_sync_runner_federal.js")}, facade_indirect_allowlist=synthetic_facade_entry, facade_indirect_baseline=synthetic_facade_entry, **shared)
    _expect_ratchet_failure("facade-allowlist-unreached", "not transitively imported by Bun sync runner(s): src/tax/core-engine.ts", ordered, **merge_shared(shared, verification_map={**ANCHORED_FILE_VERIFICATION, "src/tax/core-engine.ts": ("composed_federal", "bun_sync_composed.js")}, facade_indirect_allowlist=synthetic_facade_entry, facade_indirect_baseline=synthetic_facade_entry, full_runner_imports={**full_reach, "bun_sync_composed.js": frozenset({"src/tax/engine.ts"})}))
    _expect_ratchet_failure("separate-bun-task", "bun_sync_runner_loss_amendment.js", ordered, verification_map={**ANCHORED_FILE_VERIFICATION, "src/tax/form-1040x.ts": ("loss_amendment_federal", "bun_sync_runner_loss_amendment.js")}, **shared)

    check_coverage_ratchet(ordered, **merge_shared(shared, state_files=[*s_files, "src/tax/states/jurisdictions/ca-synthetic.ts"]))
    dummy_state = "src/tax/states/dummy-shared-engine.ts"
    _expect_ratchet_failure("state-unanchored", dummy_state, ordered, **merge_shared(shared, state_files=[*s_files, dummy_state]))
    s_backlog = sorted(STATE_UNANCHORED_SHARED_BACKLOG)[0]
    _expect_ratchet_failure("state-stale", s_backlog, ordered, **merge_shared(shared, state_files=[f for f in s_files if f != s_backlog]))
    _expect_ratchet_failure("state-redundant", s_backlog, ordered, **merge_shared(shared, state_ordered={**s_ordered, s_backlog: ["anchor"]}))
    s_allow = sorted(STATE_NON_COMPUTATIONAL_ALLOWLIST)[0]
    _expect_ratchet_failure("state-overlap", s_allow, ordered, state_backlog=STATE_UNANCHORED_SHARED_BACKLOG | {s_allow}, **shared)
    sample_state = "src/tax/states/muni-interest.ts"
    _expect_ratchet_failure("state-missing-verification-entry", sample_state, ordered, verification_map={k: v for k, v in ANCHORED_FILE_VERIFICATION.items() if k != sample_state}, **shared)
    _expect_ratchet_failure("state-unregistered-proof-task", "nonexistent_state_task", ordered, verification_map={**ANCHORED_FILE_VERIFICATION, sample_state: ("nonexistent_state_task", "bun_sync_state_muni_interest.js")}, **shared)
    _expect_ratchet_failure("state-unlinked-runner", "bun_sync_state_brackets.js", ordered, verification_map={**ANCHORED_FILE_VERIFICATION, sample_state: ("state_muni_interest", "bun_sync_state_brackets.js")}, **shared)
    _expect_ratchet_failure("state-unimported-module", sample_state, ordered, verification_map={**ANCHORED_FILE_VERIFICATION, sample_state: ("state_brackets", "bun_sync_state_brackets.js")}, **shared)
    self_test_direct_runner_imports(_expect_ratchet_failure, discover_runner_imports, ordered, files, shared, CoverageRatchetError)
    self_test_allowlist_audit(check_coverage_ratchet, _expect_ratchet_failure, ordered, files, NON_COMPUTATIONAL_ALLOWLIST, s_files, STATE_NON_COMPUTATIONAL_ALLOWLIST, shared)


if __name__ == "__main__":
    import sys
    from anchor_definitions import _ordered

    if sys.argv[1:] == ["--self-test"]:
        self_test_coverage_ratchet(_ordered())
        print("coverage ratchet self-test: ok")
    elif not sys.argv[1:]:
        check_coverage_ratchet(_ordered(), state_ordered=state_anchors())
        print("coverage ratchet: ok")
    else:
        raise SystemExit("usage: coverage_ratchet.py [--self-test]")
