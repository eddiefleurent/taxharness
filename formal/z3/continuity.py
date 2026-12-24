"""Carryover two-year conservation, expiration boundaries, deferred credit mappings and engine replay."""

import json
import subprocess
from pathlib import Path

from common import ROOT
from continuity_credits import prove_deferred_credits


def prove_continuity() -> None:
    prove_deferred_credits()
    runner = Path(__file__).with_name("bun_sync_continuity.js")
    output = subprocess.check_output(
        ["bun", str(runner)],
        cwd=ROOT,
        input=json.dumps({"action": "continuity_expiry"}),
        text=True,
    )
    if json.loads(output) != [[12345, 456, 321, 654, 654], [12345, 0, 0, 0, 0]]:
        raise ValueError("Carryover Bun replay did not conserve balances at the expiry boundary")
