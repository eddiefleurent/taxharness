"""Diff-scoped proof-sync CI gate mapping changed src/tax/ files to Z3 proofs and Bun sync runners."""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Mapping

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))

from coverage_ratchet_map import ANCHORED_FILE_VERIFICATION  # noqa: E402

OVERRIDE_MARKER_RE = re.compile(r"proof-sync\s*:\s*non-semantic", re.IGNORECASE)

INFRA_Z3_FILES: frozenset[str] = frozenset({
    "formal/z3/anchors.py",
    "formal/z3/anchor_quality.py",
    "formal/z3/coverage_ratchet.py",
    "formal/z3/coverage_ratchet_map.py",
    "formal/z3/proof_sync_gate.py",
})

RUNNER_COMPANION_RUNNERS: dict[str, tuple[str, ...]] = {
    "bun_sync_runner_federal.js": ("bun_sync_runner.js",),
}

TASK_PROOF_MODULES: dict[str, tuple[str, ...]] = {
    "deduction_election_calculators": (
        "formal/z3/deduction_election_calculators.py",
        "formal/z3/deduction_election_models.py",
        "formal/z3/deduction_election_models_extra.py",
    ),
    "federal_worksheets": (
        "formal/z3/federal_worksheet_models.py",
        "formal/z3/bun_sync_federal_worksheets.py",
    ),
    "deduction_credit_worksheets": (
        "formal/z3/deduction_credit_worksheets.py",
        "formal/z3/qsbs_exclusion.py",
    ),
    "supplemental_income_worksheets": (
        "formal/z3/supplemental_income_worksheets.py",
    ),
    "specialty_income_calculators": (
        "formal/z3/specialty_income_calculators.py",
        "formal/z3/specialty_income_models.py",
    ),
    "business_loss_qbi_credit_calculators": (
        "formal/z3/business_loss_qbi_credit_calculators.py",
    ),
    "composed_federal": (
        "formal/z3/composed_federal.py",
    ),
    "continuity": (
        "formal/z3/continuity.py",
    ),
    "oil_gas_fixed_point": (
        "formal/z3/oil_gas_fixed_point.py",
    ),
    "federal_worksheet_gaps": (
        "formal/z3/federal_worksheet_gaps.py",
    ),
}

RUNNER_PROOF_MODULES: dict[str, tuple[str, ...]] = {
    "bun_sync_runner_loss_amendment.js": (
        "formal/z3/loss_amendment_tasks.py",
        "formal/z3/loss_amendment_cases.py",
        "formal/z3/magi_addbacks.py",
        "formal/z3/form_1040x.py",
        "formal/z3/form_5329.py",
        "formal/z3/form_5329_part1.py",
        "formal/z3/form_6781.py",
        "formal/z3/form_8615_worksheet.py",
        "formal/z3/form_982.py",
        "formal/z3/nol_carryforward.py",
        "formal/z3/se_benefits_businesses.py",
        "formal/z3/section_1244.py",
    ),
    "bun_sync_runner_reconcilers.js": (
        "formal/z3/reconciler_cases.py",
        "formal/z3/form_8863_merge.py",
    ),
}


@dataclass(frozen=True)
class MissingProofSync:
    source_file: str
    task_name: str
    runner: str


@dataclass(frozen=True)
class ProofSyncResult:
    ok: bool
    overridden: bool
    checked_sources: tuple[str, ...]
    missing: tuple[MissingProofSync, ...]


def _norm(path: str) -> str:
    p = path.strip().replace("\\", "/")
    while p.startswith("./"):
        p = p[2:]
    return p


def _is_anchor_def(path: str) -> bool:
    name = Path(path).name
    return name.startswith("anchor_definitions") or name == "state_anchor_definitions.py"


def _is_valid_z3_update(path: str) -> bool:
    if not path.startswith("formal/z3/"):
        return False
    if path in INFRA_Z3_FILES or _is_anchor_def(path):
        return False
    return path.endswith(".py") or path.endswith(".js")


def _accepted_satisfiers(source_file: str, task_name: str, runner: str) -> set[str]:
    accepted = {f"formal/z3/{runner}"}
    for companion in RUNNER_COMPANION_RUNNERS.get(runner, ()):
        accepted.add(f"formal/z3/{companion}")
    if task_name != "minimal_drop_and_bun_check":
        accepted.add(f"formal/z3/{task_name}.py")
    accepted.update(TASK_PROOF_MODULES.get(task_name, ()))
    accepted.update(RUNNER_PROOF_MODULES.get(runner, ()))
    return accepted


def _matches_source_stem(source_file: str, candidate: str) -> bool:
    if not candidate.startswith("formal/z3/") or not candidate.endswith(".py"):
        return False
    stem = Path(source_file).stem.replace("-", "_")
    cand_stem = Path(candidate).stem
    return cand_stem == stem or cand_stem.startswith(f"{stem}_")


def has_non_semantic_override(override_text: str) -> bool:
    return bool(OVERRIDE_MARKER_RE.search(override_text or ""))


def check_proof_sync(
    changed_files: Iterable[str],
    override_text: str = "",
    verification_map: Mapping[str, tuple[str, str]] | None = None,
) -> ProofSyncResult:
    vmap = ANCHORED_FILE_VERIFICATION if verification_map is None else verification_map
    normalized = tuple(sorted({_norm(f) for f in changed_files if _norm(f)}))
    checked = tuple(f for f in normalized if f.startswith("src/tax/") and f in vmap)
    if not checked:
        return ProofSyncResult(ok=True, overridden=False, checked_sources=(), missing=())
    if has_non_semantic_override(override_text):
        return ProofSyncResult(ok=True, overridden=True, checked_sources=checked, missing=())
    valid_z3_updates = {f for f in normalized if _is_valid_z3_update(f)}
    missing: list[MissingProofSync] = []
    for src in checked:
        task_name, runner = vmap[src]
        accepted = _accepted_satisfiers(src, task_name, runner)
        satisfied = bool(valid_z3_updates & accepted) or any(
            _matches_source_stem(src, cand) for cand in valid_z3_updates
        )
        if not satisfied:
            missing.append(MissingProofSync(source_file=src, task_name=task_name, runner=runner))
    return ProofSyncResult(
        ok=len(missing) == 0,
        overridden=False,
        checked_sources=checked,
        missing=tuple(missing),
    )


def _git_output(args: list[str]) -> str:
    proc = subprocess.run(
        ["git", *args],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {proc.stderr.strip()}")
    return proc.stdout


def _collect_git_diff(base_ref: str) -> tuple[list[str], str]:
    diff_out = _git_output(["diff", "--name-only", f"{base_ref}...HEAD"])
    files = [line.strip() for line in diff_out.splitlines() if line.strip()]
    log_out = _git_output(["log", "--format=%B", f"{base_ref}..HEAD"])
    env_text = "\n".join(
        val for key in ("PR_TITLE", "PR_BODY", "PROOF_SYNC_OVERRIDE") if (val := os.environ.get(key))
    )
    return files, f"{log_out}\n{env_text}"


def _self_test() -> None:
    r_none = check_proof_sync(["README.md", "src/ui/App.tsx"])
    assert r_none.ok and not r_none.checked_sources

    r_miss = check_proof_sync(["src/tax/form-4562.ts"])
    assert not r_miss.ok and len(r_miss.missing) == 1
    assert r_miss.missing[0].source_file == "src/tax/form-4562.ts"
    assert r_miss.missing[0].runner == "bun_sync_federal_worksheets.js"

    r_runner = check_proof_sync(["src/tax/form-4562.ts", "formal/z3/bun_sync_federal_worksheets.js"])
    assert r_runner.ok and not r_runner.missing

    r_model = check_proof_sync(["src/tax/form-4562.ts", "formal/z3/federal_worksheet_models.py"])
    assert r_model.ok and not r_model.missing

    r_stem = check_proof_sync(["src/tax/core/form-2441.ts", "formal/z3/form_2441.py"])
    assert r_stem.ok and not r_stem.missing

    r_companion = check_proof_sync(["src/tax/core/form-2441.ts", "formal/z3/bun_sync_runner.js"])
    assert r_companion.ok and not r_companion.missing

    r_infra_only = check_proof_sync(["src/tax/form-4562.ts", "formal/z3/anchor_definitions_extra.py"])
    assert not r_infra_only.ok

    r_override = check_proof_sync(["src/tax/form-4562.ts"], override_text="Refactor naming\n\nProof-Sync: non-semantic")
    assert r_override.ok and r_override.overridden

    print("proof_sync_gate self-test: ok")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Diff-scoped proof-sync gate for src/tax/ changes.")
    parser.add_argument("--self-test", action="store_true", help="Run built-in unit checks.")
    parser.add_argument("--base", help="Git base ref to diff against HEAD (e.g. origin/main).")
    parser.add_argument("--files", help="Comma-separated changed file paths (overrides --base).")
    parser.add_argument("--override-text", default="", help="Optional commit/PR text to scan for override marker.")
    args = parser.parse_args(argv)

    if args.self_test:
        _self_test()
        return 0

    if args.files is not None:
        changed = [f for f in args.files.split(",") if f.strip()]
        override_text = args.override_text
    elif args.base:
        changed, override_text = _collect_git_diff(args.base)
        if args.override_text:
            override_text = f"{override_text}\n{args.override_text}"
    else:
        parser.error("Provide --self-test, --base <ref>, or --files <paths>.")

    result = check_proof_sync(changed, override_text)
    if result.overridden:
        print(f"proof-sync: non-semantic override applied for {len(result.checked_sources)} anchored src/tax/ file(s)")
        return 0
    if not result.ok:
        print("proof-sync: FAIL — anchored src/tax/ file(s) changed without mapped Z3 proof or Bun sync runner update:")
        for item in result.missing:
            print(f"  - {item.source_file} -> task={item.task_name}, runner=formal/z3/{item.runner}")
        print("Update the mapped Z3 proof/runner or include 'Proof-Sync: non-semantic' in commit/PR text for non-semantic edits.")
        return 1
    print(f"proof-sync: ok ({len(result.checked_sources)} anchored src/tax/ file(s) checked)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
