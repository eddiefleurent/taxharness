"""Direct runner import enforcement and shrink-only transitive allowlist for coverage_ratchet."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

from coverage_ratchet_map import ANCHORED_FILE_VERIFICATION, ENGINE_FACADE_FILES
from coverage_ratchet_tasks import merge_shared

# Frozen, shrink-only allowlist of pre-existing anchored modules reached only
# through non-facade src/-to-src/ helper imports rather than a direct formal/z3/*.js import.
# Drained to zero and locked; every anchored module must be directly imported by its Bun sync runner.
TRANSITIVE_IMPORT_ALLOWLIST: frozenset[str] = frozenset()
MAX_TRANSITIVE_IMPORT_ALLOWLIST = 0
MAX_ENGINE_FACADE_INDIRECT_ALLOWLIST = 0


def check_runner_reachability(
    all_anchored: set[str],
    vmap: dict[str, tuple[str, str]],
    resolved_z3_files: frozenset[str],
    root: Path,
    es_cache: dict[Path, tuple[Path, ...]],
    discover_imports: Callable[..., frozenset[str]],
    runner_reach: dict[str, frozenset[str]],
    non_facade_reach: dict[str, frozenset[str]],
    full_reach: dict[str, frozenset[str]],
    facade_indirect_allowlist: frozenset[str],
    facade_indirect_baseline: frozenset[str],
    transitive_allowlist: frozenset[str],
    transitive_baseline: frozenset[str],
) -> list[str]:
    problems: list[str] = []
    if len(facade_indirect_allowlist) > MAX_ENGINE_FACADE_INDIRECT_ALLOWLIST:
        problems.append(
            f"engine-facade indirect allowlist size {len(facade_indirect_allowlist)} "
            f"exceeds shrink-only ceiling {MAX_ENGINE_FACADE_INDIRECT_ALLOWLIST}"
        )
    disallowed_facade = sorted(facade_indirect_allowlist - facade_indirect_baseline)
    if disallowed_facade:
        problems.append(f"disallowed engine-facade indirect allowlist addition(s): {', '.join(disallowed_facade)}")
    stale_facade = sorted(rel for rel in facade_indirect_allowlist if rel not in all_anchored or rel not in vmap)
    if stale_facade:
        problems.append(f"stale engine-facade indirect allowlist entry(ies): {', '.join(stale_facade)}")

    if len(transitive_allowlist) > MAX_TRANSITIVE_IMPORT_ALLOWLIST:
        problems.append(
            f"transitive-import allowlist size {len(transitive_allowlist)} "
            f"exceeds shrink-only ceiling {MAX_TRANSITIVE_IMPORT_ALLOWLIST}"
        )
    disallowed_trans = sorted(transitive_allowlist - transitive_baseline)
    if disallowed_trans:
        problems.append(f"disallowed transitive-import allowlist addition(s): {', '.join(disallowed_trans)}")
    stale_trans = sorted(rel for rel in transitive_allowlist if rel not in all_anchored or rel not in vmap)
    if stale_trans:
        problems.append(f"stale transitive-import allowlist entry(ies): {', '.join(stale_trans)}")
    overlap_allowlists = sorted(facade_indirect_allowlist & transitive_allowlist)
    if overlap_allowlists:
        problems.append(f"file(s) in both engine-facade and transitive-import allowlists: {', '.join(overlap_allowlists)}")

    unimported: list[str] = []
    facade_blocked: list[str] = []
    facade_direct: list[str] = []
    transitive_blocked: list[str] = []
    transitive_direct: list[str] = []

    for rel, (_task, runner) in sorted(vmap.items()):
        if rel not in all_anchored or not runner.endswith(".js") or runner not in resolved_z3_files:
            continue
        direct = runner_reach.get(runner)
        if direct is None:
            direct = discover_imports(runner, root, es_cache, direct_only=True)
            runner_reach[runner] = direct
        if rel in direct:
            if rel in facade_indirect_allowlist:
                facade_direct.append(f"{rel} -> {runner}")
            if rel in transitive_allowlist:
                transitive_direct.append(f"{rel} -> {runner}")
            continue
        if rel in facade_indirect_allowlist and (direct & ENGINE_FACADE_FILES):
            full = full_reach.get(runner)
            if full is None:
                full = discover_imports(runner, root, es_cache, block_facades=False, direct_only=False)
                full_reach[runner] = full
            if rel not in full:
                unimported.append(f"{rel} -> {runner}")
            continue
        non_facade = non_facade_reach.get(runner)
        if non_facade is None:
            non_facade = discover_imports(runner, root, es_cache, block_facades=True, direct_only=False)
            non_facade_reach[runner] = non_facade
        if rel in transitive_allowlist:
            if rel not in non_facade:
                unimported.append(f"{rel} -> {runner}")
        elif rel in non_facade:
            transitive_blocked.append(f"{rel} -> {runner}")
        elif (direct & ENGINE_FACADE_FILES) or (non_facade & ENGINE_FACADE_FILES):
            facade_blocked.append(f"{rel} -> {runner}")
        else:
            unimported.append(f"{rel} -> {runner}")

    if facade_direct:
        problems.append(
            "engine-facade indirect allowlist entry(ies) now directly imported "
            f"(remove from ENGINE_FACADE_INDIRECT_ALLOWLIST): {', '.join(facade_direct)}"
        )
    if transitive_direct:
        problems.append(
            "transitive-import allowlist entry(ies) now directly imported "
            f"(remove from TRANSITIVE_IMPORT_ALLOWLIST): {', '.join(transitive_direct)}"
        )
    if transitive_blocked:
        problems.append(
            "anchored file(s) only reachable via transitive src/ import "
            f"(add a direct Bun sync runner import): {', '.join(transitive_blocked)}"
        )
    if facade_blocked:
        problems.append(
            "anchored file(s) only reachable via engine facade "
            f"(add a direct Bun sync runner import): {', '.join(facade_blocked)}"
        )
    if unimported:
        problems.append(f"anchored file(s) not transitively imported by Bun sync runner(s): {', '.join(unimported)}")
    return problems


def self_test_direct_runner_imports(
    expect_failure: Callable[..., None],
    discover_imports: Callable[..., frozenset[str]],
    ordered: dict[str, list[str]],
    files: list[str],
    shared: dict[str, object],
    error_cls: type[Exception],
) -> None:
    for label, mod, runner in (
        ("ptet-oos", "src/tax/states/ptet-out-of-state.ts", "bun_sync_state_ptet.js"),
        ("native-pdf-statement", "src/ai/native-pdf/native-pdf-statement.ts", "broker_statement_sync.js"),
        ("form-1116-vintages", "src/tax/form-1116-vintages.ts", "foreign_tax_vintages_sync.js"),
    ):
        if mod in TRANSITIVE_IMPORT_ALLOWLIST:
            raise error_cls(f"self-test {label}-allowlist: {mod} must not be in TRANSITIVE_IMPORT_ALLOWLIST")
        if mod not in discover_imports(runner, direct_only=True):
            raise error_cls(f"self-test {label}-direct: {mod} is not directly imported by {runner}")

    synthetic_trans = "src/tax/dummy-transitive-bypass.ts"
    expect_failure(
        "transitive-bypass-synthetic",
        "only reachable via transitive src/ import",
        {**ordered, synthetic_trans: ["anchor"]},
        **merge_shared(
            shared,
            files=[*files, synthetic_trans],
            verification_map={**ANCHORED_FILE_VERIFICATION, synthetic_trans: ("state_ptet", "bun_sync_state_ptet.js")},
            non_facade_runner_imports={"bun_sync_state_ptet.js": frozenset({synthetic_trans})},
        ),
    )

    real_trans = "src/tax/form-1116-vintages.ts"
    real_trans_runner = "bun_sync_federal_worksheet_gaps.js"
    real_trans_vmap = {**ANCHORED_FILE_VERIFICATION, real_trans: ("federal_worksheet_gaps", real_trans_runner)}
    expect_failure(
        "transitive-bypass-real",
        f"only reachable via transitive src/ import (add a direct Bun sync runner import): {real_trans} -> {real_trans_runner}",
        ordered,
        verification_map=real_trans_vmap,
        **shared,
    )

    sample_direct = "src/tax/form-4684.ts"
    expect_failure(
        "transitive-allowlist-growth",
        sample_direct,
        ordered,
        transitive_allowlist=TRANSITIVE_IMPORT_ALLOWLIST | {sample_direct},
        **shared,
    )
    grown_trans = TRANSITIVE_IMPORT_ALLOWLIST | {sample_direct}
    expect_failure(
        "transitive-allowlist-ceiling",
        f"exceeds shrink-only ceiling {MAX_TRANSITIVE_IMPORT_ALLOWLIST}",
        ordered,
        transitive_allowlist=grown_trans,
        transitive_baseline=grown_trans,
        **shared,
    )
    synthetic_trans_entry = frozenset({real_trans})
    expect_failure(
        "transitive-allowlist-stale",
        f"stale transitive-import allowlist entry(ies): {real_trans}",
        {k: v for k, v in ordered.items() if k != real_trans},
        **merge_shared(
            shared,
            files=[f for f in files if f != real_trans],
            verification_map={k: v for k, v in ANCHORED_FILE_VERIFICATION.items() if k != real_trans},
            transitive_allowlist=synthetic_trans_entry,
            transitive_baseline=synthetic_trans_entry,
        ),
    )
    expect_failure(
        "transitive-allowlist-direct",
        "now directly imported (remove from TRANSITIVE_IMPORT_ALLOWLIST)",
        ordered,
        transitive_allowlist=frozenset({sample_direct}),
        transitive_baseline=frozenset({sample_direct}),
        **shared,
    )
    expect_failure(
        "transitive-allowlist-unreached",
        f"not transitively imported by Bun sync runner(s): {real_trans} -> {real_trans_runner}",
        ordered,
        **merge_shared(
            shared,
            verification_map=real_trans_vmap,
            transitive_allowlist=synthetic_trans_entry,
            transitive_baseline=synthetic_trans_entry,
            non_facade_runner_imports={real_trans_runner: frozenset()},
        ),
    )
    expect_failure(
        "allowlist-overlap",
        "in both engine-facade and transitive-import allowlists",
        ordered,
        facade_indirect_allowlist=frozenset({"src/tax/core-engine.ts"}),
        facade_indirect_baseline=frozenset({"src/tax/core-engine.ts"}),
        transitive_allowlist=frozenset({"src/tax/core-engine.ts"}),
        transitive_baseline=frozenset({"src/tax/core-engine.ts"}),
        **shared,
    )
