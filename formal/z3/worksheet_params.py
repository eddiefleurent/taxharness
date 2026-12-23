"""Load deterministic tax-year and filing-status parameter manifests from TypeScript."""

from __future__ import annotations

import functools
import json
import shutil
import subprocess
from pathlib import Path

from common import CheckError, ROOT

YEARS = (2022, 2023, 2024, 2025, 2026)
FILING_STATUSES = ("single", "mfj", "hoh", "mfs")


def find_bun() -> str:
    return shutil.which("bun") or str(Path.home() / ".bun" / "bin" / "bun")


@functools.lru_cache(maxsize=1)
def load_worksheet_params() -> dict[int, dict[str, dict]]:
    script = Path(__file__).with_name("export_worksheet_params.js")
    proc = subprocess.run(
        [find_bun(), "--no-env-file", str(script)],
        cwd=ROOT,
        text=True,
        capture_output=True,
        timeout=30,
    )
    if proc.returncode:
        raise CheckError(3, f"worksheet param export failed: {proc.stderr or proc.stdout}")
    raw = json.loads(proc.stdout)
    manifest: dict[int, dict[str, dict]] = {}
    for year in YEARS:
        year_key = str(year)
        if year_key not in raw:
            raise CheckError(3, f"worksheet param export missing year {year}")
        by_status: dict[str, dict] = {}
        for status in FILING_STATUSES:
            if status not in raw[year_key]:
                raise CheckError(3, f"worksheet param export missing {year} {status}")
            by_status[status] = raw[year_key][status]
        manifest[year] = by_status
    return manifest


def params_for(year: int, status: str) -> dict:
    return load_worksheet_params()[year][status]
