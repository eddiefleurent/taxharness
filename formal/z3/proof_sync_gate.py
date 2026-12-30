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

OVERRIDE_MARKER_RE = re.compile(r"^[ \t]*proof-sync[ \t]*:[ \t]*non-semantic[ \t]*$", re.IGNORECASE)
FENCE_RE = re.compile(r"^[ \t]{0,3}(`{3,}|~{3,})(.*)$")

INFRA_Z3_FILES: frozenset[str] = frozenset({
    "formal/z3/allowlist_audit.py",
    "formal/z3/anchor_mutants.py",
    "formal/z3/anchor_quality.py",
    "formal/z3/anchors.py",
    "formal/z3/coverage_ratchet.py",
    "formal/z3/coverage_ratchet_direct.py",
    "formal/z3/coverage_ratchet_map.py",
    "formal/z3/coverage_ratchet_tasks.py",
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
    "form_collection_expansion": (
        "formal/z3/form_collection_expansion.py",
        "formal/z3/form_collection_expansion_sync.py",
    ),
    "federal_state_allocations": (
        "formal/z3/federal_state_allocations.py",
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
        "formal/z3/retirement_excise_sync.py",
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

WASH_MATCHING_PROOFS = ("formal/z3/wash_sale_chains.py", "formal/z3/wash_matching_sync.py", "formal/z3/wash_index_sync.py", "formal/z3/wash_sale_ledger_shared_ids.py")

SOURCE_PROOF_MODULES: dict[str, tuple[str, ...]] = {
    "src/tax/additional-medicare.ts": ("formal/z3/form_8959.py",),
    "src/tax/brackets.ts": ("formal/z3/qdcg.py", "formal/z3/schedule_d_worksheet.py", "formal/z3/form_1116_rate_groups.py"),
    "src/tax/capital-lot-context.ts": ("formal/z3/capital_assets_sync_common.py", "formal/z3/form_8949_allocation.py", "formal/z3/form_8949_adjustments.py", "formal/z3/wallet_basis_sync.py"),
    "src/tax/core/capital-adjustments.ts": ("formal/z3/form_8949_adjustments.py",),
    "src/tax/core/eic-params.ts": ("formal/z3/eic.py",),
    "src/tax/core/form-2441.ts": ("formal/z3/extra_form_cases.py",),
    "src/tax/core/form-8962.ts": ("formal/z3/premium_credit_months_sync.py",),
    "src/tax/core/line-math.ts": ("formal/z3/common.py", "formal/z3/z3_rounding.py"),
    "src/tax/core/money.ts": ("formal/z3/common.py", "formal/z3/z3_rounding.py"),
    "src/tax/core/params-years-builders.ts": ("formal/z3/qdcg.py", "formal/z3/cases.py"),
    "src/tax/core/params.ts": ("formal/z3/cases.py", "formal/z3/worksheet_params.py"),
    "src/tax/core/salt-limit.ts": ("formal/z3/schedule_a.py", "formal/z3/schedule_a_proofs.py", "formal/z3/federal_gaps_sweep.py"),
    "src/tax/core/schedule-h-form-2210-params.ts": ("formal/z3/form_2210.py", "formal/z3/form_2210_proofs.py", "formal/z3/federal_worksheet_models.py"),
    "src/tax/core/schemas-info-returns.ts": ("formal/z3/form_8959.py", "formal/z3/cases.py"),
    "src/tax/core/self-employment.ts": ("formal/z3/se.py", "formal/z3/self_employment_sync.py"),
    "src/tax/crypto-1099da-lots.ts": ("formal/z3/crypto_1099da_lots.py", "formal/z3/wallet_basis_sync.py"),
    "src/tax/deduction-selection.ts": ("formal/z3/itemize_or_standard_sync.py", "formal/z3/itemize_or_standard_sync_cases.py"),
    "src/tax/dependent-credits-special.ts": ("formal/z3/dependent_credits.py",),
    "src/tax/federal-household-credits.ts": ("formal/z3/credit_waterfall.py", "formal/z3/credit_waterfall_proofs.py", "formal/z3/credit_waterfall_cases.py"),
    "src/tax/federal-income-sources.ts": ("formal/z3/income_routing_sync.py",),
    "src/tax/federal-other-taxes.ts": ("formal/z3/form_8960.py",),
    "src/tax/foreign-tax-credit.ts": ("formal/z3/form_1116.py", "formal/z3/form_1116_rate_groups.py", "formal/z3/extra_form_cases.py"),
    "src/tax/form-1116-baskets.ts": ("formal/z3/extra_form_cases_baskets.py",),
    "src/tax/form-1116-extended.ts": ("formal/z3/form_1116_baskets.py", "formal/z3/extra_form_cases_baskets.py"),
    "src/tax/form-1116-warnings.ts": ("formal/z3/form_1116_baskets.py", "formal/z3/extra_form_cases_baskets.py"),
    "src/tax/form-2210-schedule-ai.ts": ("formal/z3/form_2210.py", "formal/z3/form_2210_proofs.py", "formal/z3/estimated_tax_penalty_sync.py"),
    "src/tax/form-4562.ts": ("formal/z3/macrs_section179_sync.py", "formal/z3/macrs_section179_sync_cases.py"),
    "src/tax/form-6251.ts": ("formal/z3/form_6251.py", "formal/z3/amt_worksheets_sync.py"),
    "src/tax/form-8615.ts": ("formal/z3/kiddie_tax_sync.py",),
    "src/tax/form-8801.ts": ("formal/z3/form_8801.py", "formal/z3/amt_worksheets_sync.py"),
    "src/tax/form-8863-merge.ts": ("formal/z3/student_records_sync.py",),
    "src/tax/form-8949-boxes.ts": ("formal/z3/form_8949_allocation.py",),
    "src/tax/individual-credits.ts": ("formal/z3/form_8880.py", "formal/z3/form_8839.py"),
    "src/tax/non-joint-spouse-guards.ts": ("formal/z3/non_joint_spouse.py",),
    "src/tax/obbb-deductions.ts": ("formal/z3/obbb.py",),
    "src/tax/schedule-k1-routing.ts": ("formal/z3/schedule_k1.py", "formal/z3/k1_cases.py"),
    "src/tax/schedule-r.ts": ("formal/z3/filer_facts_sync.py", "formal/z3/credit_waterfall.py"),
    "src/tax/states/ptet-out-of-state.ts": ("formal/z3/state_ptet_out_of_state.py",),
    "src/tax/trader-mtm.ts": ("formal/z3/trader_election_sync.py",),
    "src/tax/wash-sale-chains.ts": WASH_MATCHING_PROOFS,
    "src/tax/wash-sale-revisions.ts": WASH_MATCHING_PROOFS,
    "src/tax/wash-sale-holdings.ts": WASH_MATCHING_PROOFS,
    "src/tax/wash-sale-ledger.ts": WASH_MATCHING_PROOFS,
    "src/tax/wash-sale-rollover.ts": ("formal/z3/wash_rollover_sync.py",),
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
    accepted.update(SOURCE_PROOF_MODULES.get(source_file, ()))
    return accepted


def _matches_source_stem(source_file: str, candidate: str) -> bool:
    if not candidate.startswith("formal/z3/") or not candidate.endswith(".py"):
        return False
    stem = Path(source_file).stem.replace("-", "_")
    cand_stem = Path(candidate).stem
    return cand_stem == stem or cand_stem.startswith(f"{stem}_")


def has_non_semantic_override(override_text: str) -> bool:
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
            return True
    return False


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

    r_ftc_proof = check_proof_sync(["src/tax/foreign-tax-credit.ts", "formal/z3/form_1116.py"])
    assert r_ftc_proof.ok and not r_ftc_proof.missing

    for src, proof in (
        ("src/tax/core/form-8962.ts", "premium_credit_months_sync"),
        ("src/tax/deduction-selection.ts", "itemize_or_standard_sync_cases"),
        ("src/tax/federal-income-sources.ts", "income_routing_sync"),
        ("src/tax/form-4562.ts", "macrs_section179_sync"),
        ("src/tax/form-8615.ts", "kiddie_tax_sync"),
        ("src/tax/schedule-r.ts", "filer_facts_sync"),
        ("src/tax/states/ptet-out-of-state.ts", "state_ptet_out_of_state"),
        ("src/tax/states/ostc-eligibility.ts", "state_ostc_eligibility"),
    ):
        assert check_proof_sync([src, f"formal/z3/{proof}.py"]).ok and not check_proof_sync([src]).ok

    r_state_miss = check_proof_sync(["src/tax/states/muni-interest.ts"])
    assert not r_state_miss.ok and r_state_miss.missing[0].task_name == "state_muni_interest"

    r_state_ok = check_proof_sync(["src/tax/states/muni-interest.ts", "formal/z3/state_muni_interest.py"])
    assert r_state_ok.ok and not r_state_ok.missing

    for table in (TASK_PROOF_MODULES, RUNNER_PROOF_MODULES, SOURCE_PROOF_MODULES):
        for paths in table.values():
            for rel in paths:
                assert (ROOT / rel).is_file(), f"missing mapped proof module: {rel}"

    py_modules = sorted(f"formal/z3/{p.name}" for p in (ROOT / "formal" / "z3").glob("*.py") if _is_valid_z3_update(f"formal/z3/{p.name}"))
    for src, (task_name, runner) in sorted(ANCHORED_FILE_VERIFICATION.items()):
        if not src.startswith("src/tax/"):
            continue
        accepted = _accepted_satisfiers(src, task_name, runner)
        has_py = any(p in accepted or _matches_source_stem(src, p) for p in py_modules)
        assert has_py, f"anchored tax source has no mapped Z3 .py proof module: {src}"

    r_quoted_inline = check_proof_sync(
        ["src/tax/form-4562.ts"],
        override_text="Require an explicit `Proof-Sync: non-semantic` marker in PR descriptions.",
    )
    assert not r_quoted_inline.ok and not r_quoted_inline.overridden

    r_fenced_example = check_proof_sync(
        ["src/tax/form-4562.ts"],
        override_text="Example trailer:\n```\nProof-Sync: non-semantic\n```\n",
    )
    assert not r_fenced_example.ok and not r_fenced_example.overridden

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
