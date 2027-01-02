"""Diff-scoped proof-sync CI gate mapping changed anchored files to Z3 proofs and Bun sync runners."""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Mapping

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))

from coverage_ratchet_map import ANCHORED_FILE_VERIFICATION, EXTRACTED_BUN_SYNC_RUNNERS  # noqa: E402
from proof_sync_map import (  # noqa: E402
    INFRA_Z3_FILES,
    SOURCE_PROOF_MODULES,
    SOURCE_RUNNERS,
    TASK_PROOF_MODULES,
)

OVERRIDE_MARKER_RE = re.compile(r"^[ \t]*proof-sync[ \t]*:[ \t]*non-semantic[ \t]*$", re.IGNORECASE)
SCOPED_OVERRIDE_RE = re.compile(
    r"^[ \t]*proof-sync[ \t]*:[ \t]*non-semantic[ \t]+([A-Za-z0-9._/@,-]+(?:[ \t,]+[A-Za-z0-9._/@-]+)*)[ \t]*$",
    re.IGNORECASE,
)
FENCE_RE = re.compile(r"^[ \t]{0,3}(`{3,}|~{3,})(.*)$")
RUNNER_IMPORT_RE = re.compile(r"""from\s+["'](\./formal/z3/[^"']+\.js)["']""")

_TASK_COUNTS = Counter(task for task, _runner in ANCHORED_FILE_VERIFICATION.values())


@dataclass(frozen=True)
class MissingProofSync:
    source_file: str
    task_name: str
    runner: str
    accepted: tuple[str, ...] = ()


@dataclass(frozen=True)
class ProofSyncResult:
    ok: bool
    overridden: bool
    checked_sources: tuple[str, ...]
    missing: tuple[MissingProofSync, ...]
    overridden_sources: tuple[str, ...] = ()


def _norm(path: str) -> str:
    p = path.strip().replace("\\", "/")
    while p.startswith("./"):
        p = p[2:]
    return p


def _is_anchor_def(path: str) -> bool:
    name = Path(path).name
    return name.startswith("anchor_definitions") or name.startswith("state_anchor_definitions")


def _is_valid_z3_update(path: str) -> bool:
    if not path.startswith("formal/z3/"):
        return False
    if path in INFRA_Z3_FILES or _is_anchor_def(path):
        return False
    return path.endswith(".py") or path.endswith(".js")


def _accepted_satisfiers(source_file: str, task_name: str, runner: str) -> set[str]:
    accepted = {f"formal/z3/{runner}"}
    accepted.update(SOURCE_RUNNERS.get(source_file, ()))
    if task_name != "minimal_drop_and_bun_check" and _TASK_COUNTS.get(task_name, 0) <= 1:
        accepted.add(f"formal/z3/{task_name}.py")
    accepted.update(TASK_PROOF_MODULES.get(task_name, ()))
    accepted.update(SOURCE_PROOF_MODULES.get(source_file, ()))
    return accepted


def _matches_source_stem(source_file: str, candidate: str) -> bool:
    if not candidate.startswith("formal/z3/") or not candidate.endswith(".py"):
        return False
    stem = Path(source_file).stem.replace("-", "_")
    cand_stem = Path(candidate).stem
    return cand_stem == stem or cand_stem.startswith(f"{stem}_")


def parse_non_semantic_overrides(override_text: str) -> tuple[bool, frozenset[str]]:
    has_unscoped = False
    scoped: set[str] = set()
    active_fence: tuple[str, int] | None = None
    for raw_line in (override_text or "").splitlines():
        fence_match = FENCE_RE.match(raw_line)
        if active_fence is not None:
            if (
                fence_match is not None
                and fence_match.group(1)[0] == active_fence[0]
                and len(fence_match.group(1)) >= active_fence[1]
                and not fence_match.group(2).strip()
            ):
                active_fence = None
            continue
        if fence_match is not None:
            token, rest = fence_match.group(1), fence_match.group(2)
            if token[0] == "~" or "`" not in rest:
                active_fence = (token[0], len(token))
                continue
        if OVERRIDE_MARKER_RE.match(raw_line):
            has_unscoped = True
            continue
        scoped_match = SCOPED_OVERRIDE_RE.match(raw_line)
        if scoped_match is not None:
            tokens = [t for t in re.split(r"[ \t,]+", scoped_match.group(1).strip()) if t]
            if tokens and all("/" in t for t in tokens):
                scoped.update(_norm(t) for t in tokens)
    return has_unscoped, frozenset(scoped)


def has_non_semantic_override(override_text: str) -> bool:
    has_unscoped, _ = parse_non_semantic_overrides(override_text)
    return has_unscoped


def _commit_override_sets(commit_records: Iterable[tuple[str, Iterable[str]]]) -> tuple[set[str], set[str]]:
    marked: set[str] = set()
    unannotated: set[str] = set()
    for message, raw_files in commit_records:
        unscoped, scoped = parse_non_semantic_overrides(message)
        for rel in (_norm(f) for f in raw_files if _norm(f)):
            (marked if (unscoped or rel in scoped) else unannotated).add(rel)
    return marked, unannotated


def check_proof_sync(
    changed_files: Iterable[str],
    override_text: str = "",
    verification_map: Mapping[str, tuple[str, str]] | None = None,
    *,
    commit_records: Iterable[tuple[str, Iterable[str]]] | None = None,
    overridden_files: Iterable[str] | None = None,
) -> ProofSyncResult:
    vmap = ANCHORED_FILE_VERIFICATION if verification_map is None else verification_map
    normalized = tuple(sorted({_norm(f) for f in changed_files if _norm(f)}))
    checked = tuple(f for f in normalized if f in vmap)
    if not checked:
        return ProofSyncResult(ok=True, overridden=False, checked_sources=(), missing=())

    exempt: set[str] = {_norm(f) for f in (overridden_files or ()) if _norm(f)}
    has_unscoped, scoped = parse_non_semantic_overrides(override_text)
    exempt.update(scoped)
    if commit_records is not None:
        marked, unannotated = _commit_override_sets(commit_records)
        exempt.update(marked - unannotated)
        if has_unscoped and not scoped and len(checked) == 1 and checked[0] not in marked:
            exempt.add(checked[0])
    elif has_unscoped and not scoped and len(checked) == 1:
        exempt.add(checked[0])

    overridden_sources = tuple(src for src in checked if src in exempt)
    remaining = tuple(src for src in checked if src not in exempt)
    if not remaining:
        return ProofSyncResult(
            ok=True,
            overridden=True,
            checked_sources=checked,
            missing=(),
            overridden_sources=overridden_sources,
        )

    valid_z3_updates = {f for f in normalized if _is_valid_z3_update(f)}
    missing: list[MissingProofSync] = []
    for src in remaining:
        task_name, runner = vmap[src]
        accepted = _accepted_satisfiers(src, task_name, runner)
        satisfied = bool(valid_z3_updates & accepted) or any(
            _matches_source_stem(src, cand) for cand in valid_z3_updates
        )
        if not satisfied:
            stem_proofs = [
                f"formal/z3/{p.name}"
                for p in (ROOT / "formal" / "z3").glob("*.py")
                if _is_valid_z3_update(f"formal/z3/{p.name}") and _matches_source_stem(src, f"formal/z3/{p.name}")
            ]
            missing.append(
                MissingProofSync(
                    source_file=src,
                    task_name=task_name,
                    runner=runner,
                    accepted=tuple(sorted(accepted | set(stem_proofs))),
                )
            )
    return ProofSyncResult(
        ok=len(missing) == 0,
        overridden=bool(overridden_sources) and len(missing) == 0,
        checked_sources=checked,
        missing=tuple(missing),
        overridden_sources=overridden_sources,
    )


def _git_output(args: list[str], cwd: Path = ROOT) -> str:
    proc = subprocess.run(
        ["git", *args],
        cwd=cwd,
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {proc.stderr.strip()}")
    return proc.stdout


def _collect_git_diff(base_ref: str, cwd: Path = ROOT) -> tuple[list[str], str, list[tuple[str, tuple[str, ...]]]]:
    diff_out = _git_output(["diff", "--name-only", f"{base_ref}...HEAD"], cwd=cwd)
    files = [line.strip() for line in diff_out.splitlines() if line.strip()]
    log_out = _git_output(["log", "--no-merges", "--name-only", "--format=%x1e%B%x1f", f"{base_ref}..HEAD"], cwd=cwd)
    commits: list[tuple[str, tuple[str, ...]]] = []
    for entry in log_out.split("\x1e"):
        if not entry.strip():
            continue
        msg, _, raw_paths = entry.partition("\x1f")
        commit_files = tuple(line.strip() for line in raw_paths.splitlines() if line.strip())
        commits.append((msg, commit_files))
    env_text = "\n".join(
        val for key in ("PR_TITLE", "PR_BODY", "PROOF_SYNC_OVERRIDE") if (val := os.environ.get(key))
    )
    return files, env_text, commits


def _self_test() -> None:
    r_none = check_proof_sync(["README.md", "src/ui/App.tsx"])
    assert r_none.ok and not r_none.checked_sources

    r_miss = check_proof_sync(["src/tax/form-4562.ts"])
    assert not r_miss.ok and len(r_miss.missing) == 1
    assert r_miss.missing[0].source_file == "src/tax/form-4562.ts"
    assert r_miss.missing[0].runner == "bun_sync_federal_worksheets.js"

    assert check_proof_sync(["src/tax/form-4562.ts", "formal/z3/bun_sync_federal_worksheets.js"]).ok
    assert check_proof_sync(["src/tax/form-4562.ts", "formal/z3/federal_worksheet_models.py"]).ok
    assert check_proof_sync(["src/tax/core/form-2441.ts", "formal/z3/form_2441.py"]).ok
    assert check_proof_sync(["src/tax/core/form-2441.ts", "formal/z3/dependent_care_sync.js"]).ok
    assert not check_proof_sync(["src/tax/form-4562.ts", "formal/z3/anchor_definitions_extra.py"]).ok
    assert check_proof_sync(["src/tax/foreign-tax-credit.ts", "formal/z3/form_1116.py"]).ok

    # Cross-module fan-out rejections.
    r_loss_fanout = check_proof_sync(["src/tax/form-5329-part1.ts", "formal/z3/nol_carryforward.py"])
    assert not r_loss_fanout.ok and [m.source_file for m in r_loss_fanout.missing] == ["src/tax/form-5329-part1.ts"]
    r_runner_fanout = check_proof_sync(["src/tax/core/form-2441.ts", "formal/z3/bun_sync_runner.js"])
    assert not r_runner_fanout.ok and [m.source_file for m in r_runner_fanout.missing] == ["src/tax/core/form-2441.ts"]
    r_task_fanout = check_proof_sync(["src/tax/form-6252.ts", "formal/z3/federal_worksheet_models.py"])
    assert not r_task_fanout.ok and [m.source_file for m in r_task_fanout.missing] == ["src/tax/form-6252.ts"]
    r_ded_fanout = check_proof_sync(["src/tax/irc-1341.ts", "formal/z3/deduction_election_calculators.py"])
    assert not r_ded_fanout.ok and [m.source_file for m in r_ded_fanout.missing] == ["src/tax/irc-1341.ts"]

    # Non-src/tax/ anchored modules must be enforced.
    non_tax_anchored = (
        ("src/ai/native-pdf/native-pdf-crossfoot.ts", "formal/z3/pipeline_crossfoot.py"),
        ("src/ai/native-pdf/native-pdf-statement.ts", "formal/z3/broker_statement_sync.py"),
        ("src/pipeline/crossfoot.ts", "formal/z3/pipeline_crossfoot.py"),
        ("src/pipeline/dedupe-info-returns.ts", "formal/z3/pipeline_dedupe.py"),
        ("src/pipeline/dedupe-lots.ts", "formal/z3/pipeline_dedupe_lots.py"),
        ("src/pipeline/dedupe.ts", "formal/z3/pipeline_dedupe.py"),
    )
    for src, proof in non_tax_anchored:
        r_nt_miss = check_proof_sync([src])
        assert not r_nt_miss.ok and [m.source_file for m in r_nt_miss.missing] == [src]
        assert check_proof_sync([src, proof]).ok

    for src, proof in (
        ("src/tax/core/form-8962.ts", "premium_credit_months_sync"),
        ("src/tax/deduction-selection.ts", "itemize_or_standard_sync_cases"),
        ("src/tax/federal-income-sources.ts", "income_routing_sync"),
        ("src/tax/form-4562.ts", "macrs_section179_sync"),
        ("src/tax/form-8615.ts", "kiddie_tax_sync"),
        ("src/tax/schedule-r.ts", "filer_facts_sync"),
        ("src/tax/states/ptet-out-of-state.ts", "state_ptet_out_of_state"),
        ("src/tax/states/ostc-eligibility.ts", "state_ostc_eligibility"),
        ("src/tax/states/muni-interest.ts", "state_muni_interest"),
    ):
        assert check_proof_sync([src, f"formal/z3/{proof}.py"]).ok and not check_proof_sync([src]).ok

    for table in (TASK_PROOF_MODULES, SOURCE_PROOF_MODULES, SOURCE_RUNNERS):
        for paths in table.values():
            for rel in paths:
                assert (ROOT / rel).is_file(), f"missing mapped satisfier: {rel}"

    py_modules = sorted(
        f"formal/z3/{p.name}"
        for p in (ROOT / "formal" / "z3").glob("*.py")
        if _is_valid_z3_update(f"formal/z3/{p.name}")
    )
    all_accepted: set[str] = set()
    for src, (task_name, runner) in sorted(ANCHORED_FILE_VERIFICATION.items()):
        accepted = _accepted_satisfiers(src, task_name, runner)
        all_accepted.update(accepted)
        has_py = any(p in accepted or _matches_source_stem(src, p) for p in py_modules)
        assert has_py, f"anchored source has no mapped Z3 .py proof module: {src}"

    # Every Bun sync runner imported by bun_sync_runner.js must appear in coverage_ratchet_map and proof_sync_gate.
    runner_text = (ROOT / "formal" / "z3" / "bun_sync_runner.js").read_text(encoding="utf-8")
    imported_runners = sorted({Path(m).name for m in RUNNER_IMPORT_RE.findall(runner_text)})
    mapped_in_ratchet = {r for _t, r in ANCHORED_FILE_VERIFICATION.values()} | set(EXTRACTED_BUN_SYNC_RUNNERS.keys())
    for runner_name in imported_runners:
        assert runner_name in mapped_in_ratchet, f"unmapped bun_sync_runner.js import in coverage_ratchet_map: {runner_name}"
        assert f"formal/z3/{runner_name}" in all_accepted, f"unmapped bun_sync_runner.js import in proof_sync_map: {runner_name}"

    # Scoped override isolation checks.
    assert not check_proof_sync(["src/tax/form-4562.ts"], override_text="Require `Proof-Sync: non-semantic` in PRs.").ok
    assert not check_proof_sync(["src/tax/form-4562.ts"], override_text="Example:\n```\nProof-Sync: non-semantic\n```\n").ok
    r_override = check_proof_sync(["src/tax/form-4562.ts"], override_text="Refactor naming\n\nProof-Sync: non-semantic")
    assert r_override.ok and r_override.overridden

    r_multi_unscoped = check_proof_sync(
        ["src/tax/form-6251.ts", "src/tax/form-4562.ts"],
        override_text="Refactor\n\nProof-Sync: non-semantic",
    )
    assert not r_multi_unscoped.ok and len(r_multi_unscoped.missing) == 2

    r_scoped_pr = check_proof_sync(
        ["src/tax/form-6251.ts", "src/tax/form-4562.ts"],
        override_text="Proof-Sync: non-semantic src/tax/form-6251.ts",
    )
    assert not r_scoped_pr.ok and [m.source_file for m in r_scoped_pr.missing] == ["src/tax/form-4562.ts"]

    r_commit_scoped = check_proof_sync(
        ["src/tax/form-6251.ts", "src/tax/form-4562.ts"],
        override_text="",
        commit_records=[
            ("Rename helper\n\nProof-Sync: non-semantic", ("src/tax/form-6251.ts",)),
            ("Update depreciation formula", ("src/tax/form-4562.ts",)),
        ],
    )
    assert not r_commit_scoped.ok and [m.source_file for m in r_commit_scoped.missing] == ["src/tax/form-4562.ts"]
    assert r_commit_scoped.overridden_sources == ("src/tax/form-6251.ts",)

    r_mixed_file = check_proof_sync(
        ["src/tax/form-6251.ts"],
        override_text="Proof-Sync: non-semantic",
        commit_records=[
            ("Rename\n\nProof-Sync: non-semantic", ("src/tax/form-6251.ts",)),
            ("Formula tweak", ("src/tax/form-6251.ts",)),
        ],
    )
    assert not r_mixed_file.ok and [m.source_file for m in r_mixed_file.missing] == ["src/tax/form-6251.ts"]
    r_single_base = check_proof_sync(["src/tax/form-4562.ts"], override_text="Proof-Sync: non-semantic", commit_records=[("Rename helper", ("src/tax/form-4562.ts",))])
    assert r_single_base.ok and r_single_base.overridden
    print("proof_sync_gate self-test: ok")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Diff-scoped proof-sync gate for anchored source changes.")
    parser.add_argument("--self-test", action="store_true", help="Run built-in unit checks.")
    parser.add_argument("--base", help="Git base ref to diff against HEAD (e.g. origin/main).")
    parser.add_argument("--files", help="Comma-separated changed file paths (overrides --base).")
    parser.add_argument("--override-text", default="", help="Optional commit/PR text to scan for override marker.")
    parser.add_argument("--cwd", help="Optional git repository working directory for --base.")
    args = parser.parse_args(argv)

    if args.self_test:
        _self_test()
        return 0

    commit_records: list[tuple[str, tuple[str, ...]]] | None = None
    if args.files is not None:
        changed = [f for f in args.files.split(",") if f.strip()]
        override_text = args.override_text
    elif args.base:
        repo_cwd = Path(args.cwd).resolve() if args.cwd else ROOT
        changed, override_text, commit_records = _collect_git_diff(args.base, cwd=repo_cwd)
        if args.override_text:
            override_text = f"{override_text}\n{args.override_text}"
    else:
        parser.error("Provide --self-test, --base <ref>, or --files <paths>.")

    result = check_proof_sync(changed, override_text, commit_records=commit_records)
    if result.overridden and not result.missing:
        print(f"proof-sync: non-semantic override applied for {len(result.overridden_sources)} anchored file(s)")
        return 0
    if not result.ok:
        print("proof-sync: FAIL — anchored file(s) changed without mapped Z3 proof or Bun sync runner update:")
        for item in result.missing:
            accepted = ", ".join(item.accepted)
            print(f"  - {item.source_file} -> task={item.task_name}, runner=formal/z3/{item.runner}, accepted=[{accepted}]")
        if parse_non_semantic_overrides(override_text)[0]:
            print("Note: unscoped 'Proof-Sync: non-semantic' override was ignored (multi-file change, scoped override present, or mixed commit markers).")
        print("Update a mapped Z3 proof/runner, or use a commit-scoped 'Proof-Sync: non-semantic' trailer or 'Proof-Sync: non-semantic <repo-path>'.")
        return 1
    print(f"proof-sync: ok ({len(result.checked_sources)} anchored file(s) checked)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
