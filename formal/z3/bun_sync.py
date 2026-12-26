"""Single-AST Bun-vs-Z3 concrete synchronization harness."""

from __future__ import annotations

import concurrent.futures
import json
import os
import shutil
import subprocess
from pathlib import Path

from bun_sync_compare import compare_extra_forms, compare_rows
from bun_sync_evaluators import build_sync_jobs, reuse_sync_chunk
from bun_sync_payload import build_sync_payload
from cases import assert_federal_replay_witnesses
from common import CheckError, ROOT, env_int


def bun_check(tables: list[dict], witness: dict) -> None:
    bun = shutil.which("bun") or str(Path.home() / ".bun" / "bin" / "bun")
    payload = build_sync_payload(tables, witness)
    qdcg_cases, sch_d_ws_cases, qbi_cases, carry_cases = (payload[key] for key in ("qdcg", "scheduleDWorksheet", "qbi", "carry"))
    worksheets, extra_forms, tapers, printed_tariffs = (payload[key] for key in ("worksheets", "extraForms", "tapers", "printedTariffs"))
    script = (Path(__file__).parent / "bun_sync_runner.js").read_text()
    payload_json = json.dumps(payload)
    jobs = build_sync_jobs(qdcg_cases, sch_d_ws_cases, qbi_cases, carry_cases, worksheets, extra_forms, tapers, printed_tariffs, tables)
    sync_workers = env_int("TAXHARNESS_BUN_SYNC_WORKERS", min(8, os.cpu_count() or 4))
    chunk_results: dict[str, dict[int, list]] = {}

    def _run_engine() -> subprocess.CompletedProcess[str]:
        return subprocess.run([bun, "-e", script], input=payload_json, text=True, capture_output=True, cwd=ROOT, check=False)

    if sync_workers == 1:
        proc = _run_engine()
        for job in jobs:
            kind, chunk_index, values = reuse_sync_chunk(job)
            chunk_results.setdefault(kind, {})[chunk_index] = values
    else:
        with concurrent.futures.ProcessPoolExecutor(max_workers=sync_workers) as pool:
            futures = [pool.submit(reuse_sync_chunk, job) for job in jobs]
            proc = _run_engine()
            for future in futures:
                kind, chunk_index, values = future.result()
                chunk_results.setdefault(kind, {})[chunk_index] = values

    if proc.returncode != 0:
        raise CheckError(5, f"bun sync failed:\n{proc.stderr}")
    actual = json.loads(proc.stdout)

    def _expected_for(kind: str) -> list:
        by_chunk = chunk_results.get(kind, {})
        merged: list = []
        for idx in sorted(by_chunk):
            merged.extend(by_chunk[idx])
        return merged

    compare_rows("qdcg", qdcg_cases, actual["qdcg"], _expected_for("qdcg"))
    compare_rows("scheduleDWorksheet", sch_d_ws_cases, actual["scheduleDWorksheet"], _expected_for("scheduleDWorksheet"))
    compare_rows("qbi", qbi_cases, actual["qbi"], _expected_for("qbi"))
    compare_rows("schedule-d", carry_cases, actual["carry"], _expected_for("carry"))
    if actual["qbi"][0]["qbiDeductionCents"] != 1:
        raise CheckError(4, f"CHANGED finding qbi-floor on the engine: {actual['qbi'][0]}")
    print("finding: engine QBI cents deduction is 1 on taxable income 3 and gain 0; floor(0.20 * 3) is 0")
    witness_rows = [
        row for case, row in zip(qdcg_cases, actual["qdcg"], strict=True)
        if case["year"] == witness["year"]
        and case["status"] == witness["status"]
        and case["mode"] == "wholeDollar"
        and case["ncg"] == witness["gain"]
        and case["ti"] in (witness["taxable"], witness["taxable"] + 1)
    ]
    if [row["incomeTaxCents"] for row in witness_rows] != [witness["before"], witness["after"]]:
        raise CheckError(4, f"CHANGED finding qdcg-whole-dollar on the engine: {witness_rows}")
    dollar_step = {
        case["ti"]: row["incomeTaxCents"]
        for case, row in zip(qdcg_cases, actual["qdcg"], strict=True)
        if case["year"] == 2022
        and case["status"] == "mfs"
        and case["mode"] == "wholeDollar"
        and case["ncg"] == 400
        and case["ti"] in (25_860_000, 25_860_100)
    }
    if dollar_step != {25_860_000: 6_426_300, 25_860_100: 6_426_200}:
        raise CheckError(4, f"CHANGED finding qdcg-whole-dollar $1 step: {dollar_step}")
    print("finding: engine whole-dollar QDCG 2022 mfs gain 400 tax 6426300 -> 6426200 on the $1 step")
    print(f"sync: bun matched single Z3 AST on {len(qdcg_cases)} QDCG, {len(sch_d_ws_cases)} Sch D worksheet, {len(qbi_cases)} QBI, {len(carry_cases)} carry rows across all 20 year/status pairs and both modes")
    for module, cases in worksheets.items():
        compare_rows(module, cases, actual[module], _expected_for(module))
        print(f"sync: bun matched single Z3 AST on {len(cases)} {module} rows across all 20 year/status pairs and both modes")
    compare_extra_forms(extra_forms, actual, _expected_for)
    assert_federal_replay_witnesses(extra_forms, actual, _expected_for)
    compare_rows("taper", tapers, actual["tapers"], _expected_for("tapers"))
    print(f"sync: bun matched single Z3 AST on {len(tapers)} taper combinator rows (linear, stepped, ratio across all rounding modes & bases)")
    compare_rows("printedTariff", printed_tariffs, actual["printedTariffs"], _expected_for("printedTariffs"))
    print(f"sync: bun matched single Z3 AST on {len(printed_tariffs)} printed-tariff rows ($100 MN bands & $50/$25 two-tier bands)")
    capture = os.environ.get("TAXHARNESS_BUN_SYNC_CAPTURE")
    if capture:
        Path(capture).write_text(json.dumps({"payload": payload, "certified": actual}))
        print(f"sync: certified Z3-matched replay oracle written to {capture}")
